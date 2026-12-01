import * as crypto from 'crypto';
import { LedgerEntry, SealedLedger } from '../types/messages';

/**
 * Append-only SHA-256 cryptographic hash chain for attendance.
 * Guarantees tamper-evidence and allows verification by all distributed participants.
 */
export class AttendanceLedger {
  public static readonly GENESIS_HASH = '0'.repeat(64);
  private entries: LedgerEntry[] = [];

  /**
   * Append a new verified check-in to the hash chain.
   */
  append(
    studentName: string,
    studentId: string,
    machineId: string,
    sessionId: string
  ): LedgerEntry {
    const prevHash =
      this.entries.length > 0
        ? this.entries[this.entries.length - 1].hash
        : AttendanceLedger.GENESIS_HASH;

    const index = this.entries.length;
    const timestamp = Date.now();
    const dataToHash = `${prevHash}:${index}:${studentId}:${machineId}:${timestamp}:${sessionId}`;
    const hash = crypto.createHash('sha256').update(dataToHash).digest('hex');

    const entry: LedgerEntry = {
      index,
      timestamp,
      studentName,
      studentId,
      machineId,
      sessionId,
      prevHash,
      hash,
    };

    this.entries.push(entry);
    return entry;
  }

  /**
   * Get all entries currently in the ledger.
   */
  getEntries(): LedgerEntry[] {
    return [...this.entries];
  }

  /**
   * Get the number of recorded attendance entries.
   */
  getCount(): number {
    return this.entries.length;
  }

  /**
   * Get the latest hash tip of the chain.
   */
  getLatestHash(): string {
    return this.entries.length > 0
      ? this.entries[this.entries.length - 1].hash
      : AttendanceLedger.GENESIS_HASH;
  }

  /**
   * Seal the ledger upon session completion.
   */
  seal(sessionId: string, teacherMachineId: string): SealedLedger {
    const teacherHash = crypto.createHash('sha256').update(teacherMachineId).digest('hex');
    const sealHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(this.entries))
      .digest('hex');

    return {
      sessionId,
      date: new Date().toISOString().split('T')[0],
      teacherHash,
      entries: [...this.entries],
      sealHash,
      sealedAt: Date.now(),
    };
  }

  /**
   * Verify the integrity of a sealed ledger.
   * Checks both the root sealHash and every intermediate block link in the hash chain.
   */
  static verify(sealed: SealedLedger): boolean {
    if (!sealed || !Array.isArray(sealed.entries)) {
      return false;
    }

    // 1. Verify root sealHash
    const expectedSeal = crypto
      .createHash('sha256')
      .update(JSON.stringify(sealed.entries))
      .digest('hex');
    if (expectedSeal !== sealed.sealHash) {
      return false;
    }

    // 2. Verify genesis and sequential hash link of each block
    for (let i = 0; i < sealed.entries.length; i++) {
      const entry = sealed.entries[i];
      if (entry.index !== i) {
        return false;
      }

      const expectedPrev =
        i === 0 ? AttendanceLedger.GENESIS_HASH : sealed.entries[i - 1].hash;
      if (entry.prevHash !== expectedPrev) {
        return false;
      }

      const dataToHash = `${entry.prevHash}:${entry.index}:${entry.studentId}:${entry.machineId}:${entry.timestamp}:${entry.sessionId}`;
      const expectedHash = crypto.createHash('sha256').update(dataToHash).digest('hex');
      if (entry.hash !== expectedHash) {
        return false;
      }
    }

    return true;
  }
}
