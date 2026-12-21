/**
 * Message types for WebSocket communication between teacher and students
 */

export enum MessageType {
  // Teacher → Students
  CONNECTED = 'connected',
  FILE_UPDATE = 'file_update',
  FILE_SWITCH = 'file_switch',
  CURSOR_MOVE = 'cursor_move',
  STATS = 'stats',
  SERVER_CLOSING = 'server_closing',
  ATTENDANCE_CHALLENGE = 'attendance_challenge',
  ATTENDANCE_CONFIRMED = 'attendance_confirmed',
  LEDGER_SEALED = 'ledger_sealed',

  // Students → Teacher
  AUTH = 'auth',
  PING = 'ping',
  PONG = 'pong',
  ATTENDANCE_RESPONSE = 'attendance_response',
}

/**
 * Base message interface
 */
export interface BaseMessage {
  type: MessageType;
  timestamp: number;
}

/**
 * Initial connection success message (Teacher → Student)
 */
export interface ConnectedMessage extends BaseMessage {
  type: MessageType.CONNECTED;
  sessionId: string;
  teacherName?: string;
}

/**
 * File content update message (Teacher → Student)
 */
export interface FileUpdateMessage extends BaseMessage {
  type: MessageType.FILE_UPDATE;
  filePath: string;
  fileName: string;
  /** Language name for the browser page's highlighter (e.g. "typescript"). */
  language: string;
  /** VS Code language ID (e.g. "typescriptreact"), for VS Code students. */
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

/**
 * File selection change message (Teacher → Student)
 */
export interface FileSwitchMessage extends BaseMessage {
  type: MessageType.FILE_SWITCH;
  filePath: string;
  fileName: string;
  /** Language name for the browser page's highlighter (e.g. "typescript"). */
  language: string;
  /** VS Code language ID (e.g. "typescriptreact"), for VS Code students. */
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

/**
 * Cursor and selection movement message (Teacher → Students)
 */
export interface CursorMoveMessage extends BaseMessage {
  type: MessageType.CURSOR_MOVE;
  line: number;
  character: number;
  selection?: {
    anchor: { line: number; character: number };
    active: { line: number; character: number };
  };
}

/**
 * Connection statistics message (Teacher → Students)
 */
export interface StatsMessage extends BaseMessage {
  type: MessageType.STATS;
  connectedStudents: number;
}

/**
 * Server shutdown notification (Teacher → Students)
 */
export interface ServerClosingMessage extends BaseMessage {
  type: MessageType.SERVER_CLOSING;
  message: string;
}

/**
 * Authentication message (Student → Teacher)
 */
export interface AuthMessage extends BaseMessage {
  type: MessageType.AUTH;
  token?: string;
  studentName?: string;
}

/**
 * Heartbeat ping message (Student → Teacher)
 */
export interface PingMessage extends BaseMessage {
  type: MessageType.PING;
}

/**
 * Heartbeat pong message (Teacher → Student)
 */
export interface PongMessage extends BaseMessage {
  type: MessageType.PONG;
}

/**
 * Challenge message sent to students to initiate check-in
 */
export interface AttendanceChallengeMessage extends BaseMessage {
  type: MessageType.ATTENDANCE_CHALLENGE;
  nonce: string;
  sessionId: string;
}

/**
 * Attendance challenge response from a student
 */
export interface AttendanceResponseMessage extends BaseMessage {
  type: MessageType.ATTENDANCE_RESPONSE;
  nonce: string;
  sessionId: string;
  studentName: string;
  studentId: string;
  machineId: string;
  /** Device's Ed25519 public key, base64-encoded SPKI DER. */
  publicKey: string;
  /** Base64 Ed25519 signature over the check-in claim (see attendanceCrypto). */
  signature: string;
}

/**
 * Confirmation message sent back to the student
 */
export interface AttendanceConfirmedMessage extends BaseMessage {
  type: MessageType.ATTENDANCE_CONFIRMED;
  studentName: string;
  status: 'accepted' | 'rejected';
  reason?: string;
}

/**
 * Cryptographic ledger entry
 */
export interface LedgerEntry {
  index: number;
  timestamp: number;
  studentName: string;
  studentId: string;
  machineId: string;
  /** SHA-256 fingerprint of the device's public key. */
  deviceId: string;
  /** Device's Ed25519 public key, base64-encoded SPKI DER. */
  publicKey: string;
  /** Challenge nonce the device signed. */
  nonce: string;
  /** Device's signature over the check-in claim, so anyone can re-verify it. */
  signature: string;
  sessionId: string;
  prevHash: string;
  hash: string;
}

/**
 * Cryptographically sealed session ledger
 */
export interface SealedLedger {
  /** Ledger format version; see LEDGER_VERSION. */
  version: number;
  sessionId: string;
  date: string;
  teacherHash: string;
  entries: LedgerEntry[];
  sealHash: string;
  sealedAt: number;
}

/**
 * Final sealed ledger broadcast to all students
 */
export interface LedgerSealedMessage extends BaseMessage {
  type: MessageType.LEDGER_SEALED;
  ledger: SealedLedger;
}

/**
 * Union type of all possible teacher → student messages
 */
export type TeacherMessage =
  | ConnectedMessage
  | FileUpdateMessage
  | FileSwitchMessage
  | CursorMoveMessage
  | StatsMessage
  | ServerClosingMessage
  | PongMessage
  | AttendanceChallengeMessage
  | AttendanceConfirmedMessage
  | LedgerSealedMessage;

/**
 * Union type of all possible student → teacher messages
 */
export type StudentMessage =
  | AuthMessage
  | PingMessage
  | AttendanceResponseMessage;

/**
 * Union type of all possible messages
 */
export type Message = TeacherMessage | StudentMessage;
