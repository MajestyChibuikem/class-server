import * as vscode from 'vscode';
import { MessageBroker } from '../server/MessageBroker';
import { FileFilter } from './FileFilter';
import { ContentProvider } from './ContentProvider';

/**
 * Manages file synchronization between teacher and students
 * Listens to file changes and broadcasts updates via MessageBroker
 */
export class FileSyncManager {
  private fileFilter: FileFilter;
  private contentProvider: ContentProvider;
  private activeEditor?: vscode.TextEditor;
  private currentDocument?: vscode.TextDocument;
  private debounceTimer?: NodeJS.Timeout;
  private cursorThrottleTimer?: NodeJS.Timeout;
  private lastCursorBroadcast = 0;
  private subscriptions: vscode.Disposable[] = [];

  constructor(private messageBroker: MessageBroker) {
    this.fileFilter = new FileFilter();
    this.contentProvider = new ContentProvider();
  }

  /**
   * Start listening to file changes
   */
  start(): void {
    // Listen to active editor changes (file switches)
    const editorChangeSubscription = vscode.window.onDidChangeActiveTextEditor(
      (editor) => this.handleEditorChange(editor)
    );
    this.subscriptions.push(editorChangeSubscription);

    // Listen to document changes (file edits)
    const documentChangeSubscription = vscode.workspace.onDidChangeTextDocument(
      (event) => this.handleDocumentChange(event)
    );
    this.subscriptions.push(documentChangeSubscription);

    // Listen to cursor and selection changes
    const selectionChangeSubscription = vscode.window.onDidChangeTextEditorSelection(
      (event) => this.handleSelectionChange(event)
    );
    this.subscriptions.push(selectionChangeSubscription);

    // Handle initial editor if one is already open
    if (vscode.window.activeTextEditor) {
      this.handleEditorChange(vscode.window.activeTextEditor);
    }

    // Listen to configuration changes to reload filters
    const configChangeSubscription = vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('classroomSync.sync')) {
        this.fileFilter.loadConfiguration();
        // Re-sync current file if it's still open
        if (this.currentDocument) {
          this.syncFileSwitch(this.currentDocument);
        }
      }
    });
    this.subscriptions.push(configChangeSubscription);
  }

  /**
   * Stop listening to file changes
   */
  stop(): void {
    // Clear debounce timer
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }

    // Clear cursor throttle timer
    if (this.cursorThrottleTimer) {
      clearTimeout(this.cursorThrottleTimer);
      this.cursorThrottleTimer = undefined;
    }

    // Dispose of all subscriptions
    this.subscriptions.forEach((sub) => sub.dispose());
    this.subscriptions = [];

    this.activeEditor = undefined;
    this.currentDocument = undefined;
  }

  /**
   * Handle active editor change (file switch)
   */
  private async handleEditorChange(editor: vscode.TextEditor | undefined): Promise<void> {
    this.activeEditor = editor;

    if (!editor || !editor.document) {
      return;
    }

    const document = editor.document;

    // Clear any pending debounce timer
    if (this.debounceTimer) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }

    // Check if this is a different document
    if (this.currentDocument?.uri.toString() !== document.uri.toString()) {
      this.currentDocument = document;
      await this.syncFileSwitch(document);
    }
  }

  /**
   * Handle document content changes (edits)
   */
  private async handleDocumentChange(event: vscode.TextDocumentChangeEvent): Promise<void> {
    // Only handle changes to the current active document
    if (!this.currentDocument || event.document.uri.toString() !== this.currentDocument.uri.toString()) {
      return;
    }

    // Ignore changes that don't affect document content (like cursor movements)
    if (event.contentChanges.length === 0) {
      return;
    }

    // Throttle, don't debounce: while the teacher keeps typing, students still
    // get the file every `debounceMs`, instead of only once typing pauses.
    // A pending timer already covers this change.
    if (this.debounceTimer) {
      return;
    }

    const config = vscode.workspace.getConfiguration('classroomSync.sync');
    const debounceMs = config.get<number>('debounceMs', 500);

    // A cursor move queued before this edit would now be out of date.
    if (this.cursorThrottleTimer) {
      clearTimeout(this.cursorThrottleTimer);
      this.cursorThrottleTimer = undefined;
    }

    this.debounceTimer = setTimeout(async () => {
      this.debounceTimer = undefined;
      if (this.currentDocument) {
        await this.syncFileUpdate(this.currentDocument);
      }
    }, debounceMs);
  }

  /**
   * Handle active editor selection changes (cursor movement & text selection)
   */
  private handleSelectionChange(event: vscode.TextEditorSelectionChangeEvent): void {
    if (!this.activeEditor || event.textEditor !== this.activeEditor) {
      return;
    }

    if (!this.currentDocument || event.textEditor.document.uri.toString() !== this.currentDocument.uri.toString()) {
      return;
    }

    if (!this.shouldSyncFile(event.textEditor.document)) {
      return;
    }

    // Students don't have the latest edits yet. A cursor position now would
    // point into text they can't see; the pending file update carries it.
    if (this.debounceTimer) {
      return;
    }

    const sel = event.selections[0];
    if (!sel) return;

    const line = sel.active.line;
    const character = sel.active.character;
    const selection = {
      anchor: { line: sel.anchor.line, character: sel.anchor.character },
      active: { line: sel.active.line, character: sel.active.character },
    };

    const now = Date.now();
    const timeSinceLast = now - this.lastCursorBroadcast;

    const broadcast = () => {
      this.lastCursorBroadcast = Date.now();
      this.cursorThrottleTimer = undefined;
      this.messageBroker.broadcastCursorMove(line, character, selection);
    };

    if (timeSinceLast >= 50) {
      if (this.cursorThrottleTimer) {
        clearTimeout(this.cursorThrottleTimer);
        this.cursorThrottleTimer = undefined;
      }
      broadcast();
    } else if (!this.cursorThrottleTimer) {
      this.cursorThrottleTimer = setTimeout(broadcast, 50 - timeSinceLast);
    }
  }

  /**
   * Sync file switch (immediate, no debounce)
   */
  private async syncFileSwitch(document: vscode.TextDocument): Promise<void> {
    // Check if file should be synced
    if (!this.shouldSyncFile(document)) {
      return;
    }

    try {
      // Get file content
      const fileInfo = await this.contentProvider.getFileContent(document);
      if (!fileInfo) {
        return;
      }

      // Get cursor position and selection if available
      let cursorPosition: { line: number; character: number } | undefined;
      let selection: {
        anchor: { line: number; character: number };
        active: { line: number; character: number };
      } | undefined;

      if (this.activeEditor) {
        const sel = this.activeEditor.selection;
        cursorPosition = {
          line: sel.active.line,
          character: sel.active.character,
        };
        selection = {
          anchor: { line: sel.anchor.line, character: sel.anchor.character },
          active: { line: sel.active.line, character: sel.active.character },
        };
      }

      // Broadcast file switch message
      this.messageBroker.broadcastFileSwitch(
        fileInfo.filePath,
        fileInfo.fileName,
        fileInfo.language,
        fileInfo.content,
        cursorPosition,
        selection,
        fileInfo.languageId
      );
    } catch (error) {
      console.error('Error syncing file switch:', error);
    }
  }

  /**
   * Sync file update (debounced)
   */
  private async syncFileUpdate(document: vscode.TextDocument): Promise<void> {
    // Check if file should be synced
    if (!this.shouldSyncFile(document)) {
      return;
    }

    try {
      // Get file content
      const fileInfo = await this.contentProvider.getFileContent(document);
      if (!fileInfo) {
        return;
      }

      // Get cursor position and selection if available
      let cursorPosition: { line: number; character: number } | undefined;
      let selection: {
        anchor: { line: number; character: number };
        active: { line: number; character: number };
      } | undefined;

      if (this.activeEditor) {
        const sel = this.activeEditor.selection;
        cursorPosition = {
          line: sel.active.line,
          character: sel.active.character,
        };
        selection = {
          anchor: { line: sel.anchor.line, character: sel.anchor.character },
          active: { line: sel.active.line, character: sel.active.character },
        };
      }

      // Broadcast file update message
      this.messageBroker.broadcastFileUpdate(
        fileInfo.filePath,
        fileInfo.fileName,
        fileInfo.language,
        fileInfo.content,
        cursorPosition,
        selection,
        fileInfo.languageId
      );
    } catch (error) {
      console.error('Error syncing file update:', error);
    }
  }

  /**
   * Check if file should be synced based on filter rules
   */
  private shouldSyncFile(document: vscode.TextDocument): boolean {
    // Skip untitled documents
    if (document.isUntitled) {
      return false;
    }

    // Skip closed documents
    if (document.isClosed) {
      return false;
    }

    // Get workspace folder
    const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);

    // Check file filter
    if (!this.fileFilter.shouldSyncFile(document.uri.fsPath, workspaceFolder || undefined)) {
      return false;
    }

    // Check file size
    const fileSize = document.getText().length; // Character count (approximation)
    if (!this.fileFilter.isFileSizeValid(fileSize)) {
      return false;
    }

    return true;
  }

  /**
   * Manually trigger sync of current file
   */
  async syncCurrentFile(): Promise<void> {
    if (this.currentDocument) {
      await this.syncFileSwitch(this.currentDocument);
    }
  }

  /**
   * Dispose of the file sync manager
   */
  dispose(): void {
    this.stop();
  }
}

