import * as vscode from 'vscode';
import { SealedLedger } from '../types/messages';

/**
 * Local outbox queue for sealed session ledgers.
 * Stores ledgers safely in globalStorageUri during offline operation,
 * ready for dispatch to remote school servers when internet returns.
 */
export class LedgerOutbox {
  /**
   * Save a sealed ledger to the outbox queue.
   */
  static async save(
    context: vscode.ExtensionContext,
    sealed: SealedLedger
  ): Promise<vscode.Uri> {
    const outboxDir = vscode.Uri.joinPath(context.globalStorageUri, 'outbox');

    // Ensure directory exists
    await vscode.workspace.fs.createDirectory(outboxDir);

    const filePath = vscode.Uri.joinPath(outboxDir, `${sealed.sessionId}.json`);
    const content = Buffer.from(JSON.stringify(sealed, null, 2), 'utf-8');
    await vscode.workspace.fs.writeFile(filePath, content);
    return filePath;
  }

  /**
   * List all pending sealed ledgers in the outbox.
   */
  static async list(context: vscode.ExtensionContext): Promise<SealedLedger[]> {
    const outboxDir = vscode.Uri.joinPath(context.globalStorageUri, 'outbox');
    const ledgers: SealedLedger[] = [];

    try {
      const entries = await vscode.workspace.fs.readDirectory(outboxDir);
      for (const [name, type] of entries) {
        if (type === vscode.FileType.File && name.endsWith('.json')) {
          const fileUri = vscode.Uri.joinPath(outboxDir, name);
          const data = await vscode.workspace.fs.readFile(fileUri);
          const parsed = JSON.parse(Buffer.from(data).toString('utf-8')) as SealedLedger;
          ledgers.push(parsed);
        }
      }
    } catch {
      // Outbox directory might not exist yet
    }

    return ledgers;
  }

  /**
   * Mark a ledger as sent by moving it to the sent archive directory.
   */
  static async markSent(
    context: vscode.ExtensionContext,
    sessionId: string
  ): Promise<void> {
    const outboxDir = vscode.Uri.joinPath(context.globalStorageUri, 'outbox');
    const sentDir = vscode.Uri.joinPath(outboxDir, 'sent');
    await vscode.workspace.fs.createDirectory(sentDir);

    const source = vscode.Uri.joinPath(outboxDir, `${sessionId}.json`);
    const destination = vscode.Uri.joinPath(sentDir, `${sessionId}.json`);

    try {
      await vscode.workspace.fs.rename(source, destination, { overwrite: true });
    } catch (err) {
      console.error(`Failed to move ledger ${sessionId} to sent directory:`, err);
    }
  }
}
