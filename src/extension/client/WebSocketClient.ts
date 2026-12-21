import * as vscode from 'vscode';
import { WebSocket } from 'ws';
import { MessageType, SealedLedger } from '../types/messages';
import { DeviceIdentity } from './DeviceIdentity';

export interface FileUpdate {
  filePath: string;
  fileName: string;
  language: string;
  languageId?: string;
  content: string;
  cursorPosition?: {
    line: number;
    character: number;
  };
  selection?: {
    anchor: { line: number; character: number };
    active: { line: number; character: number };
  };
}

export type CursorMoveListener = (
  line: number,
  character: number,
  selection?: {
    anchor: { line: number; character: number };
    active: { line: number; character: number };
  }
) => void;

type FileUpdateListener = (update: FileUpdate) => void;
type ConnectedListener = (sessionId: string) => void;
/**
 * @param willRetry True if the client will try to reconnect by itself.
 */
type DisconnectedListener = (willRetry: boolean) => void;
type SessionEndedListener = (message: string) => void;
type AttendanceConfirmedListener = (
  studentName: string,
  status: 'accepted' | 'rejected',
  reason?: string
) => void;
type LedgerSealedListener = (ledger: SealedLedger) => void;

/**
 * WebSocket client for student VSCode mode.
 * Connects to the teacher's server and fires events when code is received.
 */
export class WebSocketClient {
  private ws?: WebSocket;
  private reconnectTimer?: NodeJS.Timeout;
  private pingTimer?: NodeJS.Timeout;
  private reconnectAttempts = 0;
  private disposed = false;
  private sessionEnded = false;

  private readonly MAX_RECONNECT = 20;
  private readonly BASE_DELAY = 1000;
  private readonly MAX_DELAY = 30000;

  private fileUpdateListeners: FileUpdateListener[] = [];
  private cursorMoveListeners: CursorMoveListener[] = [];
  private connectedListeners: ConnectedListener[] = [];
  private disconnectedListeners: DisconnectedListener[] = [];
  private attendanceConfirmedListeners: AttendanceConfirmedListener[] = [];
  private ledgerSealedListeners: LedgerSealedListener[] = [];
  private sessionEndedListeners: SessionEndedListener[] = [];

  /**
   * @param identity This device's signing key. Without one the client still
   *   receives code but cannot answer attendance challenges.
   */
  constructor(private readonly url: string, private readonly identity?: DeviceIdentity) {}

  /**
   * Connect to the teacher's WebSocket server.
   */
  connect(): void {
    if (this.disposed) return;
    this.clearTimers();

    try {
      this.ws = new WebSocket(this.url);
    } catch (e: any) {
      vscode.window.showErrorMessage(`Invalid WebSocket URL: ${e.message}`);
      return;
    }

    this.ws.on('open', () => {
      this.reconnectAttempts = 0;
      this.startPing();
    });

    this.ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === MessageType.CONNECTED) {
          this.connectedListeners.forEach(l => l(msg.sessionId || ''));
        } else if (msg.type === MessageType.FILE_UPDATE || msg.type === MessageType.FILE_SWITCH) {
          const update: FileUpdate = {
            filePath: msg.filePath || '',
            fileName: msg.fileName || 'untitled',
            language: msg.language || 'plaintext',
            languageId: typeof msg.languageId === 'string' ? msg.languageId : undefined,
            content: msg.content ?? '',
            cursorPosition: msg.cursorPosition,
            selection: msg.selection,
          };
          this.fileUpdateListeners.forEach(l => l(update));
        } else if (msg.type === MessageType.CURSOR_MOVE) {
          this.cursorMoveListeners.forEach(l =>
            l(msg.line, msg.character, msg.selection)
          );
        } else if (msg.type === MessageType.ATTENDANCE_CHALLENGE) {
          this.handleAttendanceChallenge(msg.nonce, msg.sessionId);
        } else if (msg.type === MessageType.ATTENDANCE_CONFIRMED) {
          this.attendanceConfirmedListeners.forEach(l =>
            l(msg.studentName || '', msg.status, msg.reason)
          );
        } else if (msg.type === MessageType.LEDGER_SEALED && msg.ledger) {
          this.ledgerSealedListeners.forEach(l => l(msg.ledger as SealedLedger));
        } else if (msg.type === MessageType.SERVER_CLOSING) {
          // The teacher ended the session on purpose: don't keep reconnecting.
          this.sessionEnded = true;
          this.sessionEndedListeners.forEach(l => l(msg.message || 'The teacher ended the session.'));
        }
      } catch (e) {
        console.error('WebSocketClient message error:', e);
      }
    });

    this.ws.on('close', () => {
      this.clearPing();
      if (this.disposed) {
        return;
      }
      const willRetry = !this.sessionEnded && this.scheduleReconnect();
      this.disconnectedListeners.forEach(l => l(willRetry));
    });

    this.ws.on('error', (err) => {
      console.error('WebSocketClient error:', err.message);
    });
  }

  /**
   * Disconnect and stop reconnecting.
   */
  disconnect(): void {
    this.disposed = true;
    this.clearTimers();
    if (this.ws) {
      this.ws.close();
      this.ws = undefined;
    }
  }

  onFileUpdate(listener: FileUpdateListener): void {
    this.fileUpdateListeners.push(listener);
  }

  onCursorMove(listener: CursorMoveListener): void {
    this.cursorMoveListeners.push(listener);
  }

  onConnected(listener: ConnectedListener): void {
    this.connectedListeners.push(listener);
  }

  onDisconnected(listener: DisconnectedListener): void {
    this.disconnectedListeners.push(listener);
  }

  onAttendanceConfirmed(listener: AttendanceConfirmedListener): void {
    this.attendanceConfirmedListeners.push(listener);
  }

  onLedgerSealed(listener: LedgerSealedListener): void {
    this.ledgerSealedListeners.push(listener);
  }

  onSessionEnded(listener: SessionEndedListener): void {
    this.sessionEndedListeners.push(listener);
  }

  isConnected(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  /**
   * True while connected, connecting or waiting to reconnect; false once the
   * session ended, reconnecting gave up, or disconnect() was called.
   */
  isActive(): boolean {
    if (this.disposed || this.sessionEnded) {
      return false;
    }
    const state = this.ws?.readyState;
    return state === WebSocket.OPEN || state === WebSocket.CONNECTING || this.reconnectTimer !== undefined;
  }

  private handleAttendanceChallenge(nonce: string, sessionId: string): void {
    if (
      typeof nonce !== 'string' || !nonce ||
      typeof sessionId !== 'string' || !sessionId ||
      !this.identity || !this.ws || this.ws.readyState !== WebSocket.OPEN
    ) {
      return;
    }

    const cfg = vscode.workspace.getConfiguration('classroomSync.student');
    const studentName = cfg.get<string>('name', '').trim();
    const studentId = cfg.get<string>('id', '').trim();
    if (!studentName || !studentId) {
      return;
    }

    const machineId = vscode.env.machineId;
    const { publicKey, signature } = this.identity.sign({
      nonce,
      sessionId,
      studentName,
      studentId,
      machineId,
    });

    this.ws.send(
      JSON.stringify({
        type: MessageType.ATTENDANCE_RESPONSE,
        nonce,
        sessionId,
        studentName,
        studentId,
        machineId,
        publicKey,
        signature,
        timestamp: Date.now(),
      })
    );
  }

  /**
   * @returns false if the client has given up reconnecting.
   */
  private scheduleReconnect(): boolean {
    if (this.reconnectAttempts >= this.MAX_RECONNECT) return false;
    const delay = Math.min(this.BASE_DELAY * Math.pow(1.5, this.reconnectAttempts), this.MAX_DELAY);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      if (!this.disposed) this.connect();
    }, delay);
    return true;
  }

  private startPing(): void {
    this.pingTimer = setInterval(() => {
      if (this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
      }
    }, 25000);
  }

  private clearPing(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
  }

  private clearTimers(): void {
    this.clearPing();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
  }
}
