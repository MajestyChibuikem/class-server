import * as crypto from 'crypto';
import { AttendanceResponseMessage, SealedLedger } from '../types/messages';
import { AttendanceLedger } from './AttendanceLedger';

export interface VerifiedStudent {
  studentName: string;
  studentId: string;
  machineId: string;
  timestamp: number;
}

/**
 * Attendance Engine managing challenge-response verification,
 * duplicate machine detection, and the cryptographic ledger.
 */
export class AttendanceEngine {
  private ledger: AttendanceLedger;
  private checkedIn = new Map<string, VerifiedStudent>(); // Key: machineId
  private activeNonce: string | null = null;
  private nonceExpiresAt = 0;
  private randomTimer?: NodeJS.Timeout;
  private onAttendanceChange?: (count: number, latestHash: string) => void;

  constructor(private sessionId: string) {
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
   */
  processResponse(
    response: AttendanceResponseMessage
  ): { status: 'accepted' | 'rejected'; reason?: string } {
    // 1. Check nonce validity and expiration
    if (!this.activeNonce || Date.now() > this.nonceExpiresAt || response.nonce !== this.activeNonce) {
      return { status: 'rejected', reason: 'expired_or_invalid_nonce' };
    }

    // 2. Validate HMAC
    const expectedHmac = crypto
      .createHmac('sha256', response.nonce)
      .update(response.nonce + response.machineId + response.studentId)
      .digest('hex');

    if (response.hmac !== expectedHmac) {
      return { status: 'rejected', reason: 'invalid_hmac' };
    }

    // 3. Strict "One Device, One Attendance" check
    if (this.checkedIn.has(response.machineId)) {
      return { status: 'rejected', reason: 'duplicate_machine' };
    }

    // 4. Record attendance and append to cryptographic ledger
    const verified: VerifiedStudent = {
      studentName: response.studentName,
      studentId: response.studentId,
      machineId: response.machineId,
      timestamp: Date.now(),
    };

    this.checkedIn.set(response.machineId, verified);
    this.ledger.append(
      response.studentName,
      response.studentId,
      response.machineId,
      this.sessionId
    );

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
