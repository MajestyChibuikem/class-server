import * as crypto from 'crypto';
import { LedgerEntry, SealedLedger } from '../types/messages';
import {
  LEDGER_VERSION,
  computeEntryHash,
  computeSealHash,
  deviceFingerprint,
  verifyCheckInClaim,
} from '../shared/attendanceCrypto';

/**
 * The fields of a verified check-in that the ledger records.
 */
export type LedgerEntryInput = Omit<LedgerEntry, 'index' | 'timestamp' | 'prevHash' | 'hash'>;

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
  append(input: LedgerEntryInput): LedgerEntry {
    const unhashed: Omit<LedgerEntry, 'hash'> = {
      ...input,
      index: this.entries.length,
      timestamp: Date.now(),
      prevHash: this.getLatestHash(),
    };
    const entry: LedgerEntry = { ...unhashed, hash: computeEntryHash(unhashed) };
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
    const unsealed: Omit<SealedLedger, 'sealHash'> = {
      version: LEDGER_VERSION,
      sessionId,
      date: new Date().toISOString().split('T')[0],
      teacherHash: crypto.createHash('sha256').update(teacherMachineId).digest('hex'),
      entries: [...this.entries],
      sealedAt: Date.now(),
    };
    return { ...unsealed, sealHash: computeSealHash(unsealed) };
  }

  /**
   * Verify the integrity of a sealed ledger:
   * - the seal hash covers the metadata and every entry hash,
   * - each entry links to the previous one and its hash covers all its fields,
   * - each entry carries a valid signature from the device that checked in.
   */
  static verify(sealed: SealedLedger): boolean {
    if (!sealed || sealed.version !== LEDGER_VERSION || !Array.isArray(sealed.entries)) {
      return false;
    }

    const { sealHash, ...unsealed } = sealed;
    if (computeSealHash(unsealed) !== sealHash) {
      return false;
    }

    for (let i = 0; i < sealed.entries.length; i++) {
      const entry = sealed.entries[i];
      if (!entry || entry.index !== i || entry.sessionId !== sealed.sessionId) {
        return false;
      }

      const expectedPrev = i === 0 ? AttendanceLedger.GENESIS_HASH : sealed.entries[i - 1].hash;
      if (entry.prevHash !== expectedPrev) {
        return false;
      }

      const { hash, ...unhashed } = entry;
      if (computeEntryHash(unhashed) !== hash) {
        return false;
      }

      if (typeof entry.publicKey !== 'string' || deviceFingerprint(entry.publicKey) !== entry.deviceId) {
        return false;
      }

      const signed = verifyCheckInClaim(
        {
          nonce: entry.nonce,
          sessionId: entry.sessionId,
          studentName: entry.studentName,
          studentId: entry.studentId,
          machineId: entry.machineId,
          publicKey: entry.publicKey,
        },
        entry.signature
      );
      if (!signed) {
        return false;
      }
    }

    return true;
  }
}
