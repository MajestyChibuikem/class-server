import * as vscode from 'vscode';

export const SCHEME = 'classroom-sync';
export const SCHEME_TOTAL = 'classroom-sync-total';
export const SCHEME_FOCUS = 'classroom-sync-focus';

/**
 * Provides the read-only documents that show the teacher's current file.
 *
 * The two URIs never change, whichever file the teacher is on: when the
 * teacher switches files the content is swapped in place, so the student's
 * tabs stay where they put them instead of new tabs opening on every switch.
 * - classroom-sync-total:/Total Code  (free scrolling)
 * - classroom-sync-focus:/Live Focus  (follows the teacher's cursor)
 */
export class VirtualDocumentProvider implements vscode.TextDocumentContentProvider {
  private content = '';
  private language = 'plaintext';
  private fileName = '';

  private readonly _onDidChange = new vscode.EventEmitter<vscode.Uri>();
  readonly onDidChange = this._onDidChange.event;

  static readonly scheme = SCHEME;
  static readonly schemeTotal = SCHEME_TOTAL;
  static readonly schemeFocus = SCHEME_FOCUS;

  readonly totalUri = vscode.Uri.from({ scheme: SCHEME_TOTAL, path: '/Total Code' });
  readonly focusUri = vscode.Uri.from({ scheme: SCHEME_FOCUS, path: '/Live Focus' });

  /**
   * Backward-compatible URI getter.
   */
  get uri(): vscode.Uri {
    return this.totalUri;
  }

  /**
   * True if the URI is one of the student panes.
   */
  isStudentPane(uri: vscode.Uri): boolean {
    return uri.toString() === this.totalUri.toString() || uri.toString() === this.focusUri.toString();
  }

  /**
   * Update content and fire change events for both URIs so VS Code reloads both documents.
   */
  update(content: string, language: string, fileName: string): void {
    const changed = content !== this.content;
    this.content = content;
    this.language = language;
    this.fileName = fileName;
    if (changed) {
      this._onDidChange.fire(this.totalUri);
      this._onDidChange.fire(this.focusUri);
    }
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
