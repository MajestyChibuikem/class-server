import * as crypto from 'crypto';
import { AttendanceResponseMessage, SealedLedger } from '../types/messages';
import { AttendanceLedger } from './AttendanceLedger';
import { deviceFingerprint, verifyCheckInClaim } from '../shared/attendanceCrypto';

export interface VerifiedStudent {
  studentName: string;
  studentId: string;
  machineId: string;
  deviceId: string;
  timestamp: number;
}

export type AttendanceRejectReason =
  | 'malformed'
  | 'expired_or_invalid_nonce'
  | 'wrong_session'
  | 'invalid_signature'
  | 'duplicate_device'
  | 'duplicate_connection'
  | 'student_already_checked_in'
  | 'device_mismatch'
  | 'device_bound_to_other_student';

export type AttendanceResult =
  | { status: 'accepted'; reason?: 'already_checked_in' }
  | { status: 'rejected'; reason: AttendanceRejectReason };

/**
 * Remembers which device each student checked in from, across sessions.
 * The first device a student checks in from is trusted ("trust on first use");
 * after that the student can only check in from that device, and that device
 * can only check in that student, until the teacher resets the binding.
 */
export interface DeviceBindingStore {
  getDeviceForStudent(studentKey: string): string | undefined;
  getStudentForDevice(deviceId: string): string | undefined;
  bind(studentKey: string, deviceId: string): void;
}

/** In-memory binding store (used when nothing persistent is supplied). */
export class MemoryDeviceBindingStore implements DeviceBindingStore {
  private byStudent = new Map<string, string>();

  getDeviceForStudent(studentKey: string): string | undefined {
    return this.byStudent.get(studentKey);
  }

  getStudentForDevice(deviceId: string): string | undefined {
    for (const [student, device] of this.byStudent) {
      if (device === deviceId) return student;
    }
    return undefined;
  }

  bind(studentKey: string, deviceId: string): void {
    this.byStudent.set(studentKey, deviceId);
  }
}

/**
 * Normalize a student ID for identity comparisons, so "csc/2022/0142 " and
 * "CSC/2022/0142" are treated as the same student.
 */
export function normalizeStudentId(studentId: string): string {
  return studentId.trim().toUpperCase();
}

const MAX_FIELD_LENGTHS: Record<string, number> = {
  nonce: 64,
  sessionId: 64,
  studentName: 200,
  studentId: 100,
  machineId: 200,
  publicKey: 200,
  signature: 200,
};

function isWellFormed(response: AttendanceResponseMessage): boolean {
  if (!response || typeof response !== 'object') return false;
  const record = response as unknown as Record<string, unknown>;
  return Object.entries(MAX_FIELD_LENGTHS).every(([field, max]) => {
    const value = record[field];
    return typeof value === 'string' && value.trim().length > 0 && value.length <= max;
  });
}

/**
 * Attendance Engine managing challenge-response verification,
 * duplicate device detection, and the cryptographic ledger.
 */
export class AttendanceEngine {
  private ledger: AttendanceLedger;
  private checkedIn = new Map<string, VerifiedStudent>(); // Key: deviceId
  private checkedInMachines = new Set<string>();
  private checkedInStudents = new Set<string>(); // Normalized student IDs
  private acceptedConnections = new Set<string>();
  private activeNonce: string | null = null;
  private nonceExpiresAt = 0;
  private randomTimer?: NodeJS.Timeout;
  private onAttendanceChange?: (count: number, latestHash: string) => void;

  constructor(
    private sessionId: string,
    private bindings: DeviceBindingStore = new MemoryDeviceBindingStore()
  ) {
    this.ledger = new AttendanceLedger();
  }

  /**
   * Set callback for attendance count changes.
   */
  setAttendanceChangeCallback(callback: (count: number, latestHash: string) => void): void {
    this.onAttendanceChange = callback;
  }

  /**
   * Trigger a new attendance challenge with a 60-second validity window.
   */
  triggerChallenge(): string {
    const nonce = crypto.randomBytes(16).toString('hex');
    this.activeNonce = nonce;
    this.nonceExpiresAt = Date.now() + 60000; // 60 seconds
    return nonce;
  }

  /**
   * Start randomized silent check-in timer during lecture.
   */
  startRandomSchedule(
    minMinutes: number,
    maxMinutes: number,
    onTrigger: (nonce: string) => void
  ): void {
    if (this.randomTimer) {
      clearTimeout(this.randomTimer);
    }

    const safeMin = Math.max(1, minMinutes);
    const safeMax = Math.max(safeMin, maxMinutes);
    const delayMinutes = safeMin + Math.random() * (safeMax - safeMin);
    const delayMs = Math.round(delayMinutes * 60 * 1000);

    console.log(
      `[AttendanceEngine] Scheduled silent challenge in ${(delayMs / 60000).toFixed(1)} minutes`
    );

    this.randomTimer = setTimeout(() => {
      const nonce = this.triggerChallenge();
      onTrigger(nonce);
    }, delayMs);
  }

  /**
   * Process a student's attendance response.
   * @param clientId The WebSocket connection the response arrived on.
   */
  processResponse(clientId: string, response: AttendanceResponseMessage): AttendanceResult {
    // 1. Reject anything that isn't a complete, reasonably sized response
    if (!isWellFormed(response)) {
      return { status: 'rejected', reason: 'malformed' };
    }

    // 2. Check nonce validity and expiration, and that it is for this session
    if (!this.activeNonce || Date.now() > this.nonceExpiresAt || response.nonce !== this.activeNonce) {
      return { status: 'rejected', reason: 'expired_or_invalid_nonce' };
    }
    if (response.sessionId !== this.sessionId) {
      return { status: 'rejected', reason: 'wrong_session' };
    }

    // 3. The device must prove it holds the private key for the public key it presents
    const signed = verifyCheckInClaim(
      {
        nonce: response.nonce,
        sessionId: response.sessionId,
        studentName: response.studentName,
        studentId: response.studentId,
        machineId: response.machineId,
        publicKey: response.publicKey,
      },
      response.signature
    );
    if (!signed) {
      return { status: 'rejected', reason: 'invalid_signature' };
    }

    const deviceId = deviceFingerprint(response.publicKey);
    const studentKey = normalizeStudentId(response.studentId);

    // 4. One device, one attendance (a repeat from the same device and student is fine)
    const existing = this.checkedIn.get(deviceId);
    if (existing) {
      return normalizeStudentId(existing.studentId) === studentKey
        ? { status: 'accepted', reason: 'already_checked_in' }
        : { status: 'rejected', reason: 'duplicate_device' };
    }
    if (this.checkedInMachines.has(response.machineId)) {
      return { status: 'rejected', reason: 'duplicate_device' };
    }
    if (this.acceptedConnections.has(clientId)) {
      return { status: 'rejected', reason: 'duplicate_connection' };
    }
    if (this.checkedInStudents.has(studentKey)) {
      return { status: 'rejected', reason: 'student_already_checked_in' };
    }

    // 5. Device binding carried over from earlier sessions
    const boundDevice = this.bindings.getDeviceForStudent(studentKey);
    if (boundDevice && boundDevice !== deviceId) {
      return { status: 'rejected', reason: 'device_mismatch' };
    }
    const boundStudent = this.bindings.getStudentForDevice(deviceId);
    if (boundStudent && boundStudent !== studentKey) {
      return { status: 'rejected', reason: 'device_bound_to_other_student' };
    }
    if (!boundDevice) {
      this.bindings.bind(studentKey, deviceId);
    }

    // 6. Record attendance and append to cryptographic ledger
    const verified: VerifiedStudent = {
      studentName: response.studentName,
      studentId: response.studentId,
      machineId: response.machineId,
      deviceId,
      timestamp: Date.now(),
    };

    this.checkedIn.set(deviceId, verified);
    this.checkedInMachines.add(response.machineId);
    this.checkedInStudents.add(studentKey);
    this.acceptedConnections.add(clientId);
    this.ledger.append({
      studentName: response.studentName,
      studentId: response.studentId,
      machineId: response.machineId,
      deviceId,
      publicKey: response.publicKey,
      nonce: response.nonce,
      signature: response.signature,
      sessionId: this.sessionId,
    });

    this.onAttendanceChange?.(this.getAttendanceCount(), this.ledger.getLatestHash());

    return { status: 'accepted' };
  }

  /**
   * Get total verified student count.
   */
  getAttendanceCount(): number {
    return this.checkedIn.size;
  }

  /**
   * Get all verified student records.
   */
  getVerifiedStudents(): VerifiedStudent[] {
    return Array.from(this.checkedIn.values());
  }

  /**
   * Get the underlying cryptographic ledger.
   */
  getLedger(): AttendanceLedger {
    return this.ledger;
  }

  /**
   * Seal the ledger upon session end.
   */
  seal(teacherMachineId: string): SealedLedger {
    return this.ledger.seal(this.sessionId, teacherMachineId);
  }

  /**
   * Clean up timers.
   */
  dispose(): void {
    if (this.randomTimer) {
      clearTimeout(this.randomTimer);
      this.randomTimer = undefined;
    }
  }
}
