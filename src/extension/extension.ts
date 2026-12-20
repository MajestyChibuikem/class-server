import * as vscode from 'vscode';
import { StatusBarManager, Mode } from './ui/StatusBar';
import { ConnectionPanel } from './ui/ConnectionPanel';
import { WebSocketServer } from './server/WebSocketServer';
import { AttendanceLedger } from './server/AttendanceLedger';
import { LedgerOutbox } from './server/LedgerOutbox';
import { DeviceRegistry } from './server/DeviceRegistry';
import { getLocalNetworkIP, formatConnectionUrls } from './server/NetworkUtils';
import { FileSyncManager } from './sync/FileSyncManager';
import { WebSocketClient } from './client/WebSocketClient';
import { VirtualDocumentProvider } from './client/VirtualDocumentProvider';
import { DecorationManager } from './client/DecorationManager';
import { DeviceIdentity } from './client/DeviceIdentity';

let statusBar: StatusBarManager;
let serverInstance: WebSocketServer | null = null;
let fileSyncManager: FileSyncManager | null = null;
let connectionPanel: ConnectionPanel | null = null;
let ledgerOutputChannel: vscode.OutputChannel | null = null;
let deviceRegistry: DeviceRegistry | null = null;

let studentClient: WebSocketClient | null = null;
let virtualDocProvider: VirtualDocumentProvider | null = null;
let decorationManager: DecorationManager | null = null;
let lastFileUpdate: { content: string; language: string; fileName: string } | null = null;

export function activate(context: vscode.ExtensionContext) {
  console.log('Classroom Code Sync extension is now active');

  statusBar = new StatusBarManager();
  context.subscriptions.push(statusBar);

  deviceRegistry = new DeviceRegistry(context.globalState);

  // Register virtual document providers for student mode (dual-pane)
  virtualDocProvider = new VirtualDocumentProvider();
  decorationManager = new DecorationManager();

  context.subscriptions.push(
    vscode.workspace.registerTextDocumentContentProvider(
      VirtualDocumentProvider.schemeTotal,
      virtualDocProvider
    ),
    vscode.workspace.registerTextDocumentContentProvider(
      VirtualDocumentProvider.schemeFocus,
      virtualDocProvider
    ),
    vscode.workspace.registerTextDocumentContentProvider(
      VirtualDocumentProvider.scheme,
      virtualDocProvider
    ),
    { dispose: () => decorationManager?.dispose() }
  );

  // Teacher commands
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.teacher.startServer', () => startTeacherServer(context))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.teacher.stopServer', () => stopTeacherServer(context))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.teacher.configureFiles', () => configureFiles())
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.teacher.showConnection', () => showConnectionInfo(context))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.teacher.triggerAttendance', () => triggerAttendanceCheckIn())
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.teacher.resetDeviceBinding', () => resetDeviceBinding())
  );

  // Student commands
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.student.connect', () => connectAsStudent(context))
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.student.disconnect', () => disconnectStudent())
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.student.copyToWorkspace', () => copyToWorkspace())
  );
  context.subscriptions.push(
    vscode.commands.registerCommand('classroomSync.student.updateProfile', () => promptStudentProfile(true))
  );
}

// ---------------------------------------------------------------------------
// Teacher: Start
// ---------------------------------------------------------------------------
async function startTeacherServer(context: vscode.ExtensionContext): Promise<void> {
  if (studentClient) {
    vscode.window.showWarningMessage('Disconnect from student mode first.');
    return;
  }
  if (serverInstance) {
    vscode.window.showInformationMessage('Teaching session already running.');
    return;
  }

  try {
    statusBar.showLoading('Starting...');

    const config = vscode.workspace.getConfiguration('classroomSync');
    const port = config.get<number>('server.port', 8765);
    const requireAuth = config.get<boolean>('server.requireAuth', false);

    serverInstance = new WebSocketServer(port, requireAuth, context, deviceRegistry ?? undefined);
    serverInstance.setConnectionCountCallback((count) => {
      statusBar.setConnectionCount(count);
    });

    const messageBroker = serverInstance.getMessageBroker();
    fileSyncManager = new FileSyncManager(messageBroker);
    fileSyncManager.start();

    await serverInstance.start();

    const localIP = getLocalNetworkIP();
    const urls = formatConnectionUrls(port, localIP);

    statusBar.setMode(Mode.TEACHER);
    statusBar.setConnectionCount(0);

    // Open the connection panel immediately
    await openConnectionPanel(urls, context);

  } catch (error: any) {
    statusBar.showError('Failed to start');
    vscode.window.showErrorMessage(`Failed to start session: ${error.message}`);
    serverInstance = null;
  }
}

// ---------------------------------------------------------------------------
// Teacher: Stop
// ---------------------------------------------------------------------------
async function stopTeacherServer(context: vscode.ExtensionContext): Promise<void> {
  if (!serverInstance) {
    vscode.window.showInformationMessage('No session running.');
    return;
  }

  try {
    if (fileSyncManager) {
      fileSyncManager.stop();
      fileSyncManager.dispose();
      fileSyncManager = null;
    }

    if (connectionPanel) {
      connectionPanel.dispose();
      connectionPanel = null;
    }

    // Seal and distribute the attendance ledger before closing connections
    const engine = serverInstance.getAttendanceEngine();
    if (engine) {
      const sealed = engine.seal(vscode.env.machineId);
      if (serverInstance.getConnectionCount() > 0) {
        serverInstance.getMessageBroker().broadcastLedgerSealed(sealed);
        await new Promise((resolve) => setTimeout(resolve, 800));
      }
      await LedgerOutbox.save(context, sealed);
    }

    await serverInstance.stop();
    serverInstance.dispose();
    serverInstance = null;
    statusBar.setMode(Mode.INACTIVE);
    vscode.window.showInformationMessage('Teaching session stopped and attendance ledger sealed.');
  } catch (error: any) {
    vscode.window.showErrorMessage(`Failed to stop session: ${error.message}`);
    if (fileSyncManager) { fileSyncManager.dispose(); fileSyncManager = null; }
    serverInstance = null;
  }
}

// ---------------------------------------------------------------------------
// Teacher: Configure files
// ---------------------------------------------------------------------------
async function configureFiles(): Promise<void> {
  const config = vscode.workspace.getConfiguration('classroomSync.sync');
  const excludePatterns: string[] = config.get<string[]>('excludePatterns', []);

  const items: vscode.QuickPickItem[] = excludePatterns.map(p => ({
    label: p,
    description: 'excluded',
    picked: true,
  }));

  const ADD_NEW = '$(add) Add new pattern...';
  const REMOVE_SELECTED = '$(trash) Remove selected patterns';

  const action = await vscode.window.showQuickPick(
    [
      { label: ADD_NEW, description: 'Add a new glob exclusion pattern' },
      { label: REMOVE_SELECTED, description: 'Remove one or more patterns from the exclusion list' },
      ...items,
    ],
    {
      placeHolder: 'Current exclude patterns (click to manage)',
      title: 'Configure Synced Files',
    }
  );

  if (!action) return;

  if (action.label === ADD_NEW) {
    const pattern = await vscode.window.showInputBox({
      prompt: 'Enter glob pattern to exclude (e.g. **/*.secret)',
      placeHolder: '**/.env',
    });
    if (pattern) {
      const updated = [...excludePatterns, pattern];
      await config.update('excludePatterns', updated, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage(`Added exclusion: ${pattern}`);
    }
  } else if (action.label === REMOVE_SELECTED) {
    const toRemove = await vscode.window.showQuickPick(
      excludePatterns.map(p => ({ label: p })),
      { canPickMany: true, placeHolder: 'Select patterns to remove' }
    );
    if (toRemove && toRemove.length > 0) {
      const removeSet = new Set(toRemove.map(i => i.label));
      const updated = excludePatterns.filter(p => !removeSet.has(p));
      await config.update('excludePatterns', updated, vscode.ConfigurationTarget.Workspace);
      vscode.window.showInformationMessage(`Removed ${toRemove.length} pattern(s).`);
    }
  }
}

// ---------------------------------------------------------------------------
// Teacher: Show connection info
// ---------------------------------------------------------------------------
async function showConnectionInfo(context: vscode.ExtensionContext): Promise<void> {
  if (!serverInstance) {
    vscode.window.showWarningMessage('No session running.');
    return;
  }

  const sessionConfig = serverInstance.getSessionConfig();
  if (!sessionConfig) return;

  const localIP = getLocalNetworkIP();
  const urls = formatConnectionUrls(sessionConfig.port, localIP);
  await openConnectionPanel(urls, context);
}

async function openConnectionPanel(
  urls: { httpUrl: string; wsUrl: string; httpLocalUrl: string; wsLocalUrl: string },
  context: vscode.ExtensionContext
): Promise<void> {
  if (!serverInstance) return;

  const httpUrl = urls.httpUrl;
  const wsUrl = urls.wsUrl;
  const httpLocalUrl = urls.httpLocalUrl;

  connectionPanel = await ConnectionPanel.show(
    httpUrl,
    wsUrl,
    httpLocalUrl,
    () => serverInstance?.getConnectionCount() ?? 0,
    () => {
      const engine = serverInstance?.getAttendanceEngine();
      return {
        count: engine?.getAttendanceCount() ?? 0,
        latestHash: engine?.getLedger().getLatestHash() ?? AttendanceLedger.GENESIS_HASH,
      };
    },
    () => triggerAttendanceCheckIn(),
    () => showLedgerOutput(),
    () => stopTeacherServer(context),
    context
  );
}

// ---------------------------------------------------------------------------
// Teacher: Trigger attendance & View ledger
// ---------------------------------------------------------------------------
async function triggerAttendanceCheckIn(): Promise<void> {
  if (!serverInstance) {
    vscode.window.showWarningMessage('Start a teaching session first.');
    return;
  }

  const sessionConfig = serverInstance.getSessionConfig();
  const engine = serverInstance.getAttendanceEngine();
  if (!sessionConfig || !engine) {
    vscode.window.showWarningMessage('Attendance engine is not initialized.');
    return;
  }

  const nonce = engine.triggerChallenge();
  serverInstance.getMessageBroker().broadcastAttendanceChallenge(nonce, sessionConfig.sessionId);
  vscode.window.showInformationMessage(
    'Attendance check-in challenge triggered! Collecting student responses (60s window).'
  );
}

function showLedgerOutput(): void {
  if (!serverInstance) {
    vscode.window.showWarningMessage('No teaching session running.');
    return;
  }

  const sessionConfig = serverInstance.getSessionConfig();
  const engine = serverInstance.getAttendanceEngine();
  if (!sessionConfig || !engine) {
    return;
  }

  if (!ledgerOutputChannel) {
    ledgerOutputChannel = vscode.window.createOutputChannel('Classroom Attendance Ledger');
  }

  const entries = engine.getLedger().getEntries();
  ledgerOutputChannel.clear();
  ledgerOutputChannel.appendLine('=== Classroom Attendance Cryptographic Ledger ===');
  ledgerOutputChannel.appendLine(`Session ID : ${sessionConfig.sessionId}`);
  ledgerOutputChannel.appendLine(`Verified   : ${entries.length} student(s)`);
  ledgerOutputChannel.appendLine(`Chain Tip  : ${engine.getLedger().getLatestHash()}`);
  ledgerOutputChannel.appendLine('');

  if (entries.length === 0) {
    ledgerOutputChannel.appendLine('No verified check-ins recorded yet.');
  } else {
    for (const entry of entries) {
      const timeStr = new Date(entry.timestamp).toLocaleTimeString();
      ledgerOutputChannel.appendLine(
        `#${entry.index} | ${entry.studentId} | ${entry.studentName} | ${timeStr} | hash=${entry.hash.slice(0, 16)}...`
      );
    }
  }

  ledgerOutputChannel.show(true);
}

// ---------------------------------------------------------------------------
// Teacher: Reset a student's device binding
// ---------------------------------------------------------------------------
async function resetDeviceBinding(): Promise<void> {
  if (!deviceRegistry) return;

  const students = deviceRegistry.listStudents();
  if (students.length === 0) {
    vscode.window.showInformationMessage('No student devices have been registered yet.');
    return;
  }

  const picked = await vscode.window.showQuickPick(students, {
    canPickMany: true,
    placeHolder: 'Select students whose registered device should be forgotten',
    title: 'Reset Student Device Binding',
  });
  if (!picked || picked.length === 0) return;

  picked.forEach((studentKey) => deviceRegistry?.unbind(studentKey));
  vscode.window.showInformationMessage(
    `Reset device binding for ${picked.length} student(s). Their next check-in registers the device they use.`
  );
}

// ---------------------------------------------------------------------------
// Student: Profile & Connect
// ---------------------------------------------------------------------------
async function promptStudentProfile(forcePrompt: boolean): Promise<boolean> {
  const cfg = vscode.workspace.getConfiguration('classroomSync.student');
  const currentName = cfg.get<string>('name', '').trim();
  const currentId = cfg.get<string>('id', '').trim();

  if (!forcePrompt && currentName && currentId) {
    return true;
  }

  const name = await vscode.window.showInputBox({
    title: 'Classroom Student Profile (1/2)',
    prompt: 'Enter your full name for attendance check-in',
    placeHolder: 'Jane Doe',
    value: currentName,
    ignoreFocusOut: true,
    validateInput: (v) => (!v || !v.trim() ? 'Full name is required' : null),
  });
  if (name === undefined) {
    return false;
  }

  const studentId = await vscode.window.showInputBox({
    title: 'Classroom Student Profile (2/2)',
    prompt: 'Enter your Student / Matriculation ID for attendance check-in',
    placeHolder: 'CSC/2022/0142',
    value: currentId,
    ignoreFocusOut: true,
    validateInput: (v) => (!v || !v.trim() ? 'Student ID is required' : null),
  });
  if (studentId === undefined) {
    return false;
  }

  await cfg.update('name', name.trim(), vscode.ConfigurationTarget.Global);
  await cfg.update('id', studentId.trim(), vscode.ConfigurationTarget.Global);

  if (forcePrompt) {
    vscode.window.showInformationMessage(
      `Student profile saved: ${name.trim()} (${studentId.trim()})`
    );
  }
  return true;
}

async function connectAsStudent(context: vscode.ExtensionContext): Promise<void> {
  if (serverInstance) {
    vscode.window.showWarningMessage('Stop the teaching session first.');
    return;
  }
  if (studentClient) {
    vscode.window.showInformationMessage('Already connected to a session.');
    return;
  }

  const profileReady = await promptStudentProfile(false);
  if (!profileReady) {
    return;
  }

  const url = await vscode.window.showInputBox({
    prompt: 'Enter teacher WebSocket URL',
    placeHolder: 'ws://192.168.1.x:8765',
    validateInput: (v) => {
      if (!v) return 'URL is required';
      if (!v.startsWith('ws://') && !v.startsWith('wss://')) return 'Must start with ws:// or wss://';
      return null;
    },
  });

  if (!url) return;

  let identity: DeviceIdentity | undefined;
  try {
    identity = await DeviceIdentity.load(context.secrets);
  } catch (err: any) {
    vscode.window.showWarningMessage(
      `Attendance check-in is unavailable on this device: could not store its signing key (${err?.message ?? err}). ` +
        'You can still follow the teacher\'s code.'
    );
  }

  statusBar.showLoading('Connecting...');

  studentClient = new WebSocketClient(url, identity);

  studentClient.onConnected((sessionId) => {
    statusBar.setMode(Mode.STUDENT);
    statusBar.setConnected(true);
    vscode.window.showInformationMessage(`Connected to teaching session${sessionId ? ` (${sessionId})` : ''}.`);
  });

  studentClient.onDisconnected(() => {
    statusBar.setConnected(false);
  });

  studentClient.onFileUpdate(async (update) => {
    lastFileUpdate = { content: update.content, language: update.language, fileName: update.fileName };

    if (virtualDocProvider) {
      virtualDocProvider.update(update.content, update.language, update.fileName);

      try {
        const totalUriStr = virtualDocProvider.totalUri.toString();
        const focusUriStr = virtualDocProvider.focusUri.toString();

        const existingTotal = vscode.window.visibleTextEditors.find(
          (e) => e.document.uri.toString() === totalUriStr
        );
        if (!existingTotal) {
          const totalDoc = await vscode.workspace.openTextDocument(virtualDocProvider.totalUri);
          await vscode.window.showTextDocument(totalDoc, {
            viewColumn: vscode.ViewColumn.One,
            preserveFocus: true,
            preview: false,
          });
        }

        let focusEditor = vscode.window.visibleTextEditors.find(
          (e) => e.document.uri.toString() === focusUriStr
        );
        if (!focusEditor) {
          const focusDoc = await vscode.workspace.openTextDocument(virtualDocProvider.focusUri);
          focusEditor = await vscode.window.showTextDocument(focusDoc, {
            viewColumn: vscode.ViewColumn.Two,
            preserveFocus: true,
            preview: false,
          });
        }

        // Apply cursor line & selection if provided
        if (focusEditor && update.cursorPosition && decorationManager) {
          decorationManager.apply(
            focusEditor,
            update.cursorPosition.line,
            update.cursorPosition.character,
            update.selection
          );
        }
      } catch (err) {
        console.error('Error opening dual-pane student documents:', err);
      }
    }
  });

  studentClient.onCursorMove((line, character, selection) => {
    if (!virtualDocProvider || !decorationManager) return;
    const focusUriStr = virtualDocProvider.focusUri.toString();
    const focusEditor = vscode.window.visibleTextEditors.find(
      (e) => e.document.uri.toString() === focusUriStr
    );
    if (focusEditor) {
      decorationManager.apply(focusEditor, line, character, selection);
    }
  });

  studentClient.onAttendanceConfirmed((_studentName, status, reason) => {
    if (status === 'accepted') {
      vscode.window.setStatusBarMessage('$(check) Classroom: Attendance verified', 5000);
      return;
    }
    const explanations: Record<string, string> = {
      duplicate_device: 'this device has already checked in another student for this session.',
      duplicate_connection: 'this connection has already checked in another student for this session.',
      student_already_checked_in: 'your student ID has already been checked in from another device.',
      device_mismatch:
        'your student ID is registered to a different device. Ask your teacher to reset your device binding.',
      device_bound_to_other_student: 'this device is registered to a different student ID.',
      expired_or_invalid_nonce: 'the check-in window had closed.',
    };
    vscode.window.showWarningMessage(
      `Attendance rejected: ${explanations[reason ?? ''] ?? `check-in failed (${reason || 'unknown'}).`}`
    );
  });

  studentClient.onLedgerSealed(async (ledger) => {
    if (!AttendanceLedger.verify(ledger)) {
      vscode.window.showWarningMessage('Received attendance ledger failed cryptographic verification!');
      return;
    }

    try {
      const attendanceDir = vscode.Uri.joinPath(context.globalStorageUri, 'attendance');
      await vscode.workspace.fs.createDirectory(attendanceDir);
      // date and sessionId come from the network: keep them from escaping attendanceDir
      const safe = (value: string) => String(value).replace(/[^A-Za-z0-9_-]/g, '_');
      const ledgerFile = vscode.Uri.joinPath(
        attendanceDir,
        `${safe(ledger.date)}_${safe(ledger.sessionId)}.json`
      );
      const data = Buffer.from(JSON.stringify(ledger, null, 2), 'utf-8');
      await vscode.workspace.fs.writeFile(ledgerFile, data);
      vscode.window.showInformationMessage(
        `Attendance ledger saved locally (${ledger.entries.length} student(s) recorded).`
      );
    } catch (err: any) {
      console.error('Error saving sealed ledger:', err);
      vscode.window.showErrorMessage(`Failed to save attendance ledger: ${err.message}`);
    }
  });

  studentClient.connect();
}

// ---------------------------------------------------------------------------
// Student: Disconnect
// ---------------------------------------------------------------------------
async function disconnectStudent(): Promise<void> {
  if (!studentClient) {
    vscode.window.showInformationMessage('Not connected to any session.');
    return;
  }

  if (decorationManager) {
    const focusUriStr = virtualDocProvider?.focusUri.toString();
    const focusEditor = vscode.window.visibleTextEditors.find(
      (e) => e.document.uri.toString() === focusUriStr
    );
    decorationManager.clear(focusEditor);
  }

  studentClient.disconnect();
  studentClient = null;
  lastFileUpdate = null;
  statusBar.setMode(Mode.INACTIVE);
  vscode.window.showInformationMessage('Disconnected from teaching session.');
}

// ---------------------------------------------------------------------------
// Student: Copy to workspace
// ---------------------------------------------------------------------------
async function copyToWorkspace(): Promise<void> {
  if (!lastFileUpdate) {
    vscode.window.showWarningMessage('No code received yet. Connect and wait for the teacher to share a file.');
    return;
  }

  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length === 0) {
    vscode.window.showErrorMessage('Open a workspace folder first.');
    return;
  }

  const targetFolder = workspaceFolders[0].uri;
  const suggestedName = lastFileUpdate.fileName.replace(/[/\\]/g, '_');

  const fileName = await vscode.window.showInputBox({
    prompt: 'Save as filename',
    value: suggestedName,
  });

  if (!fileName) return;

  const targetUri = vscode.Uri.joinPath(targetFolder, fileName);
  const encoder = new TextEncoder();
  await vscode.workspace.fs.writeFile(targetUri, encoder.encode(lastFileUpdate.content));

  const doc = await vscode.workspace.openTextDocument(targetUri);
  await vscode.window.showTextDocument(doc);
  vscode.window.showInformationMessage(`Saved to ${fileName}`);
}

// ---------------------------------------------------------------------------
// Deactivate
// ---------------------------------------------------------------------------
export function deactivate() {
  if (fileSyncManager) { fileSyncManager.dispose(); fileSyncManager = null; }
  if (connectionPanel) { connectionPanel.dispose(); connectionPanel = null; }
  if (serverInstance) {
    serverInstance.stop().catch(console.error);
    serverInstance.dispose();
    serverInstance = null;
  }
  if (studentClient) { studentClient.disconnect(); studentClient = null; }
  if (virtualDocProvider) { virtualDocProvider.dispose(); virtualDocProvider = null; }
  if (decorationManager) { decorationManager.dispose(); decorationManager = null; }
  if (ledgerOutputChannel) { ledgerOutputChannel.dispose(); ledgerOutputChannel = null; }
}
