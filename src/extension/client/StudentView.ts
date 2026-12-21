import * as vscode from 'vscode';
import { VirtualDocumentProvider } from './VirtualDocumentProvider';
import { DecorationManager } from './DecorationManager';
import { FileUpdate } from './WebSocketClient';

type Selection = {
  anchor: { line: number; character: number };
  active: { line: number; character: number };
};

interface CursorState {
  line: number;
  character: number;
  selection?: Selection;
}

/**
 * The student's view of the teacher's code: two read-only panes,
 * "Total Code" (free scrolling) and "Live Focus" (follows the teacher).
 *
 * - Panes are opened once per connection, on the first file received, and
 *   later only when the student asks. Content updates never open, move or
 *   focus a tab, so the student can work in their own files undisturbed.
 * - The teacher's language is applied to both panes for syntax colouring.
 * - The teacher's cursor is re-applied whenever a pane's text changes or
 *   becomes visible, so the highlight lands on the content it belongs to.
 */
export class StudentView implements vscode.Disposable {
  private current?: FileUpdate;
  private cursor?: CursorState;
  private autoOpened = false;
  private queue: Promise<void> = Promise.resolve();
  private knownLanguages?: Promise<Set<string>>;
  private readonly subscriptions: vscode.Disposable[] = [];

  constructor(
    private readonly docs: VirtualDocumentProvider,
    private readonly decorations: DecorationManager
  ) {
    this.subscriptions.push(
      vscode.workspace.onDidChangeTextDocument((event) => {
        if (this.docs.isStudentPane(event.document.uri)) {
          this.applyCursor();
        }
      }),
      vscode.workspace.onDidOpenTextDocument((doc) => {
        if (this.docs.isStudentPane(doc.uri)) {
          void this.applyLanguage(doc);
        }
      }),
      vscode.window.onDidChangeVisibleTextEditors(() => this.applyCursor())
    );
  }

  /** The file most recently received from the teacher. */
  getCurrentFile(): FileUpdate | undefined {
    return this.current;
  }

  /** Start a new connection: the panes open again on the next file received. */
  reset(): void {
    this.autoOpened = false;
    this.cursor = undefined;
    this.clearDecorations();
  }

  /** Show the teacher's file (the "file_update" and "file_switch" messages). */
  showFile(update: FileUpdate): Promise<void> {
    this.queue = this.queue
      .then(() => this.applyFile(update))
      .catch((err) => console.error('Error showing teacher file:', err));
    return this.queue;
  }

  /** Move the teacher's cursor and selection (the "cursor_move" message). */
  moveCursor(line: number, character: number, selection?: Selection): void {
    this.cursor = { line, character, selection };
    this.applyCursor();
  }

  /**
   * Open (or bring back) both panes. Panes the student has moved stay in
   * their group; missing ones open in the left and right groups.
   */
  async open(): Promise<void> {
    await this.openPane(this.docs.totalUri, vscode.ViewColumn.One);
    await this.openPane(this.docs.focusUri, vscode.ViewColumn.Two);
    this.applyCursor();
  }

  clearDecorations(): void {
    for (const editor of vscode.window.visibleTextEditors) {
      if (this.docs.isStudentPane(editor.document.uri)) {
        this.decorations.clear(editor);
      }
    }
  }

  dispose(): void {
    this.subscriptions.forEach((s) => s.dispose());
  }

  private async applyFile(update: FileUpdate): Promise<void> {
    this.current = update;
    if (update.cursorPosition) {
      this.cursor = {
        line: update.cursorPosition.line,
        character: update.cursorPosition.character,
        selection: update.selection,
      };
    }

    this.docs.update(update.content, update.language, update.fileName);

    for (const doc of vscode.workspace.textDocuments) {
      if (this.docs.isStudentPane(doc.uri)) {
        await this.applyLanguage(doc);
      }
    }

    if (!this.autoOpened) {
      this.autoOpened = true;
      await this.open();
    }

    this.applyCursor();
  }

  private async openPane(uri: vscode.Uri, defaultColumn: vscode.ViewColumn): Promise<void> {
    const doc = await vscode.workspace.openTextDocument(uri);
    await vscode.window.showTextDocument(doc, {
      viewColumn: this.findOpenColumn(uri) ?? defaultColumn,
      preserveFocus: true,
      preview: false,
    });
    await this.applyLanguage(doc);
  }

  private findOpenColumn(uri: vscode.Uri): vscode.ViewColumn | undefined {
    const target = uri.toString();
    for (const group of vscode.window.tabGroups.all) {
      for (const tab of group.tabs) {
        if (tab.input instanceof vscode.TabInputText && tab.input.uri.toString() === target) {
          return group.viewColumn;
        }
      }
    }
    return undefined;
  }

  private async applyLanguage(doc: vscode.TextDocument): Promise<void> {
    const languageId = await this.resolveLanguageId();
    if (doc.isClosed || doc.languageId === languageId) {
      return;
    }
    try {
      await vscode.languages.setTextDocumentLanguage(doc, languageId);
      this.applyCursor();
    } catch (err) {
      console.error('Could not set language of student pane:', err);
    }
  }

  /**
   * The VS Code language of the teacher's file, or plain text if this
   * student's VS Code doesn't have that language installed.
   */
  private async resolveLanguageId(): Promise<string> {
    if (!this.current) {
      return 'plaintext';
    }
    if (!this.knownLanguages) {
      this.knownLanguages = Promise.resolve(vscode.languages.getLanguages()).then((ids) => new Set(ids));
    }
    const known = await this.knownLanguages;
    for (const candidate of [this.current.languageId, this.current.language]) {
      if (candidate && known.has(candidate)) {
        return candidate;
      }
    }
    return 'plaintext';
  }

  private applyCursor(): void {
    if (!this.cursor) {
      return;
    }
    const { line, character, selection } = this.cursor;
    const focus = this.docs.focusUri.toString();
    const total = this.docs.totalUri.toString();
    for (const editor of vscode.window.visibleTextEditors) {
      const uri = editor.document.uri.toString();
      if (uri === focus) {
        this.decorations.apply(editor, line, character, selection, true);
      } else if (uri === total) {
        // Mark where the teacher is without scrolling the free-scrolling pane.
        this.decorations.apply(editor, line, character, selection, false);
      }
    }
  }
}
