import * as crypto from 'crypto';
import { LedgerEntry, SealedLedger } from '../types/messages';

/**
 * Cryptographic primitives shared by the teacher (verifier) and the
 * students (signers). Kept free of `vscode` imports so it can run anywhere.
 *
 * Every hashed or signed value is encoded as a JSON array with a leading
 * domain tag. JSON escaping makes the encoding unambiguous (a ':' or ','
 * inside a student name cannot shift field boundaries), and the tag stops a
 * signature or hash made for one purpose being replayed as another.
 */

export const LEDGER_VERSION = 2;

const CHECK_IN_TAG = 'classroom-sync/check-in/v2';
const ENTRY_TAG = 'classroom-sync/ledger-entry/v2';
const SEAL_TAG = 'classroom-sync/ledger-seal/v2';

/**
 * The fields a student device signs when answering an attendance challenge.
 */
export interface CheckInClaim {
  nonce: string;
  sessionId: string;
  studentName: string;
  studentId: string;
  machineId: string;
  /** Ed25519 public key, base64-encoded SPKI DER. */
  publicKey: string;
}

export interface DeviceKeyPair {
  /** Ed25519 public key, base64-encoded SPKI DER. */
  publicKey: string;
  /** Ed25519 private key, PKCS#8 PEM. Never leaves the student's machine. */
  privateKeyPem: string;
}

function sha256Hex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function generateDeviceKeyPair(): DeviceKeyPair {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

/**
 * Parse a base64 SPKI public key, accepting only Ed25519 keys.
 */
export function parsePublicKey(publicKeyB64: string): crypto.KeyObject | null {
  try {
    const key = crypto.createPublicKey({
      key: Buffer.from(publicKeyB64, 'base64'),
      format: 'der',
      type: 'spki',
    });
    return key.asymmetricKeyType === 'ed25519' ? key : null;
  } catch {
    return null;
  }
}

/**
 * Stable device identifier: SHA-256 of the public key bytes.
 */
export function deviceFingerprint(publicKeyB64: string): string {
  return sha256Hex(Buffer.from(publicKeyB64, 'base64'));
}

export function encodeCheckInClaim(claim: CheckInClaim): Buffer {
  return Buffer.from(
    JSON.stringify([
      CHECK_IN_TAG,
      claim.nonce,
      claim.sessionId,
      claim.studentName,
      claim.studentId,
      claim.machineId,
      claim.publicKey,
    ]),
    'utf-8'
  );
}

export function signCheckInClaim(claim: CheckInClaim, privateKeyPem: string): string {
  return crypto.sign(null, encodeCheckInClaim(claim), privateKeyPem).toString('base64');
}

export function verifyCheckInClaim(claim: CheckInClaim, signatureB64: string): boolean {
  const key = parsePublicKey(claim.publicKey);
  if (!key) {
    return false;
  }
  try {
    return crypto.verify(null, encodeCheckInClaim(claim), key, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

/**
 * Hash of one ledger entry. Covers every field of the entry, including the
 * student name and the device's signature, plus the previous entry's hash.
 */
export function computeEntryHash(entry: Omit<LedgerEntry, 'hash'>): string {
  return sha256Hex(
    JSON.stringify([
      ENTRY_TAG,
      entry.prevHash,
      entry.index,
      entry.timestamp,
      entry.sessionId,
      entry.studentName,
      entry.studentId,
      entry.machineId,
      entry.deviceId,
      entry.publicKey,
      entry.nonce,
      entry.signature,
    ])
  );
}

/**
 * Hash that seals the ledger. Covers the ledger's metadata and the hash of
 * every entry (each of which already covers all of that entry's fields).
 */
export function computeSealHash(sealed: Omit<SealedLedger, 'sealHash'>): string {
  return sha256Hex(
    JSON.stringify([
      SEAL_TAG,
      sealed.version,
      sealed.sessionId,
      sealed.date,
      sealed.teacherHash,
      sealed.sealedAt,
      sealed.entries.map((e) => e.hash),
    ])
  );
}
