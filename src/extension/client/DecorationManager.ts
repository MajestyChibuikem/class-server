import * as vscode from 'vscode';

/**
 * Manages decorations and auto-scrolling for the Live Focus editor pane.
 * Highlights the instructor's active cursor line and text selection in real time.
 */
export class DecorationManager {
  private activeLineDecoration: vscode.TextEditorDecorationType;
  private selectionDecoration: vscode.TextEditorDecorationType;

  constructor() {
    // Deliberately not the editor's own current-line colour: the student's
    // cursor line must not look like the teacher's.
    this.activeLineDecoration = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      backgroundColor: new vscode.ThemeColor('editor.rangeHighlightBackground'),
      borderColor: new vscode.ThemeColor('focusBorder'),
      borderWidth: '0 0 0 3px',
      borderStyle: 'solid',
      overviewRulerColor: new vscode.ThemeColor('focusBorder'),
      overviewRulerLane: vscode.OverviewRulerLane.Full,
      after: {
        contentText: '  ◀ teacher',
        color: new vscode.ThemeColor('editorCodeLens.foreground'),
        fontStyle: 'italic',
      },
    });

    this.selectionDecoration = vscode.window.createTextEditorDecorationType({
      backgroundColor: new vscode.ThemeColor('editor.findMatchHighlightBackground'),
      borderRadius: '2px',
    });
  }

  /**
   * Apply cursor line decoration and selection highlight.
   * @param reveal Also scroll the editor so the teacher's line is in view.
   */
  apply(
    editor: vscode.TextEditor,
    line: number,
    character: number,
    selection?: {
      anchor: { line: number; character: number };
      active: { line: number; character: number };
    },
    reveal = true
  ): void {
    const doc = editor.document;
    const maxLine = Math.max(0, doc.lineCount - 1);
    const safeLine = Math.min(Math.max(0, line), maxLine);

    // 1. Highlight the active cursor line
    // Whole line, so the "◀ teacher" label lands after the code, not before it.
    const lineRange = doc.lineAt(safeLine).range;
    editor.setDecorations(this.activeLineDecoration, [lineRange]);

    // 2. Highlight text selection if present
    if (selection) {
      const isAnchorFirst =
        selection.anchor.line < selection.active.line ||
        (selection.anchor.line === selection.active.line &&
          selection.anchor.character <= selection.active.character);

      const start = isAnchorFirst ? selection.anchor : selection.active;
      const end = isAnchorFirst ? selection.active : selection.anchor;

      const hasSelection = start.line !== end.line || start.character !== end.character;

      if (hasSelection) {
        const startPos = new vscode.Position(
          Math.min(Math.max(0, start.line), maxLine),
          Math.max(0, start.character)
        );
        const endPos = new vscode.Position(
          Math.min(Math.max(0, end.line), maxLine),
          Math.max(0, end.character)
        );
        editor.setDecorations(this.selectionDecoration, [new vscode.Range(startPos, endPos)]);
      } else {
        editor.setDecorations(this.selectionDecoration, []);
      }
    } else {
      editor.setDecorations(this.selectionDecoration, []);
    }

    // 3. Auto-scroll to keep teacher's explanation in view
    if (!reveal) {
      return;
    }
    const safeChar = Math.max(0, character);
    const cursorPosition = new vscode.Position(safeLine, safeChar);
    editor.revealRange(
      new vscode.Range(cursorPosition, cursorPosition),
      vscode.TextEditorRevealType.InCenterIfOutsideViewport
    );
  }

  /**
   * Clear decorations on the editor
   */
  clear(editor?: vscode.TextEditor): void {
    if (editor) {
      editor.setDecorations(this.activeLineDecoration, []);
      editor.setDecorations(this.selectionDecoration, []);
    }
  }

  /**
   * Dispose decoration types
   */
  dispose(): void {
    this.activeLineDecoration.dispose();
    this.selectionDecoration.dispose();
  }
}
