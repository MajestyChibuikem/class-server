import * as vscode from 'vscode';

export const SCHEME = 'classroom-sync';
export const SCHEME_TOTAL = 'classroom-sync-total';
export const SCHEME_FOCUS = 'classroom-sync-focus';

/**
 * Provides read-only virtual documents that display the teacher's current file.
 * Supports dual-pane layout:
 * - classroom-sync-total://<fileName> (Total Code: free scrolling)
 * - classroom-sync-focus://<fileName> (Live Focus: auto-following teacher)
 */
export class VirtualDocumentProvider implements vscode.TextDocumentContentProvider {
  private content = '';
  private language = 'plaintext';
  private fileName = 'teacher-code';

  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this._onDidChange.event;

  static readonly scheme = SCHEME;
  static readonly schemeTotal = SCHEME_TOTAL;
  static readonly schemeFocus = SCHEME_FOCUS;

  /**
   * URI for the Total Code pane (left).
   */
  get totalUri(): vscode.Uri {
    return vscode.Uri.parse(`${SCHEME_TOTAL}://${this.fileName}`);
  }

  /**
   * URI for the Live Focus pane (right).
   */
  get focusUri(): vscode.Uri {
    return vscode.Uri.parse(`${SCHEME_FOCUS}://${this.fileName}`);
  }

  /**
   * Backward-compatible URI getter.
   */
  get uri(): vscode.Uri {
    return this.totalUri;
  }

  /**
   * Update content and fire change events for both URIs so VS Code reloads both documents.
   */
  update(content: string, language: string, fileName: string): void {
    this.content = content;
    this.language = language;
    this.fileName = fileName.replace(/[/\\]/g, '_'); // sanitize for URI
    this._onDidChange.fire(this.totalUri);
    this._onDidChange.fire(this.focusUri);
  }

  provideTextDocumentContent(_uri: vscode.Uri): string {
    return this.content;
  }

  getLanguage(): string {
    return this.language;
  }

  getFileName(): string {
    return this.fileName;
  }

  getCurrentContent(): string {
    return this.content;
  }

  dispose(): void {
    this._onDidChange.dispose();
  }
}
