import * as vscode from 'vscode';
import {
  CheckInClaim,
  DeviceKeyPair,
  deviceFingerprint,
  generateDeviceKeyPair,
  parsePublicKey,
  signCheckInClaim,
} from '../shared/attendanceCrypto';

/**
 * The student device's long-lived Ed25519 key pair, kept in VS Code's
 * SecretStorage (the OS keychain). The private key never leaves this machine;
 * the teacher only ever sees the public key and signatures made with it.
 */
export class DeviceIdentity {
  private static readonly SECRET_KEY = 'classroomSync.deviceKey.v1';

  private constructor(private readonly keys: DeviceKeyPair) {}

  /**
   * Load this device's key pair, creating and storing one on first use.
   * Throws if a new key cannot be saved: an unsaved key would change on every
   * restart, and the teacher would then see a different device each time.
   */
  static async load(secrets: vscode.SecretStorage): Promise<DeviceIdentity> {
    const stored = await secrets.get(DeviceIdentity.SECRET_KEY);
    if (stored) {
      try {
        const parsed = JSON.parse(stored) as DeviceKeyPair;
        if (parsePublicKey(parsed.publicKey) && typeof parsed.privateKeyPem === 'string') {
          return new DeviceIdentity(parsed);
        }
      } catch {
        // Fall through and replace the unreadable key.
      }
    }

    const keys = generateDeviceKeyPair();
    await secrets.store(DeviceIdentity.SECRET_KEY, JSON.stringify(keys));
    return new DeviceIdentity(keys);
  }

  get publicKey(): string {
    return this.keys.publicKey;
  }

  get deviceId(): string {
    return deviceFingerprint(this.keys.publicKey);
  }

  /**
   * Sign a check-in claim with this device's private key.
   */
  sign(claim: Omit<CheckInClaim, 'publicKey'>): { publicKey: string; signature: string } {
    const full: CheckInClaim = { ...claim, publicKey: this.keys.publicKey };
    return { publicKey: this.keys.publicKey, signature: signCheckInClaim(full, this.keys.privateKeyPem) };
  }
}
