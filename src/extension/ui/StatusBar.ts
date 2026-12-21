import * as vscode from 'vscode';

export enum Mode {
  TEACHER = 'teacher',
  STUDENT = 'student',
  INACTIVE = 'inactive',
}

export type StudentState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'ended';

export class StatusBarManager {
  private statusBarItem: vscode.StatusBarItem;
  private currentMode: Mode = Mode.INACTIVE;
  private connectionCount: number = 0;
  private studentState: StudentState = 'connecting';
  private studentFile = '';
  private errorTimer?: NodeJS.Timeout;

  constructor() {
    this.statusBarItem = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      100
    );
    this.updateStatusBar();
    this.statusBarItem.show();
  }

  /**
   * Set the current mode (teacher/student/inactive)
   */
  setMode(mode: Mode): void {
    this.currentMode = mode;
    this.updateStatusBar();
  }

  /**
   * Update connection count (teacher mode)
   */
  setConnectionCount(count: number): void {
    this.connectionCount = count;
    if (this.currentMode === Mode.TEACHER) {
      this.updateStatusBar();
    }
  }

  /**
   * Update connection status (student mode)
   */
  setStudentState(state: StudentState): void {
    this.studentState = state;
    if (state !== 'connected') {
      this.studentFile = '';
    }
    if (this.currentMode === Mode.STUDENT) {
      this.updateStatusBar();
    }
  }

  /**
   * Show the name of the file the teacher is on (student mode)
   */
  setStudentFile(fileName: string): void {
    this.studentFile = fileName;
    if (this.currentMode === Mode.STUDENT) {
      this.updateStatusBar();
    }
  }

  /**
   * Show error state for a few seconds, then return to the normal display
   */
  showError(message: string): void {
    this.statusBarItem.text = `$(error) Classroom: ${message}`;
    this.statusBarItem.backgroundColor = new vscode.ThemeColor(
      'statusBarItem.errorBackground'
    );
    this.statusBarItem.command = undefined;
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.errorTimer = setTimeout(() => {
      this.errorTimer = undefined;
      this.updateStatusBar();
    }, 5000);
  }

  /**
   * Show loading state
   */
  showLoading(message: string): void {
    this.statusBarItem.text = `$(loading~spin) ${message}`;
    this.statusBarItem.backgroundColor = undefined;
    this.statusBarItem.command = undefined;
  }

  /**
   * Update status bar based on current state
   */
  private updateStatusBar(): void {
    if (this.errorTimer) {
      clearTimeout(this.errorTimer);
      this.errorTimer = undefined;
    }
    this.statusBarItem.backgroundColor = undefined;

    switch (this.currentMode) {
      case Mode.TEACHER:
        if (this.connectionCount === 0) {
          this.statusBarItem.text = '$(broadcast) Classroom: No Students';
        } else {
          const plural = this.connectionCount === 1 ? 'Student' : 'Students';
          this.statusBarItem.text = `$(broadcast) Classroom: ${this.connectionCount} ${plural}`;
        }
        this.statusBarItem.tooltip = 'Click to show connection info';
        this.statusBarItem.command = 'classroomSync.teacher.showConnection';
        break;

      case Mode.STUDENT:
        this.statusBarItem.command = 'classroomSync.student.menu';
        switch (this.studentState) {
          case 'connected':
            this.statusBarItem.text = this.studentFile
              ? `$(vm-connect) Classroom: ${this.studentFile}`
              : '$(vm-connect) Classroom: Waiting for teacher';
            this.statusBarItem.tooltip = this.studentFile
              ? `Following the teacher's ${this.studentFile}. Click for options.`
              : 'Connected. The code appears when the teacher opens a file. Click for options.';
            break;
          case 'connecting':
            this.statusBarItem.text = '$(loading~spin) Classroom: Connecting...';
            this.statusBarItem.tooltip = 'Connecting to the teacher. Click for options.';
            break;
          case 'reconnecting':
            this.statusBarItem.text = '$(loading~spin) Classroom: Reconnecting...';
            this.statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
            this.statusBarItem.tooltip = 'Lost the connection to the teacher. Trying again. Click for options.';
            break;
          case 'ended':
            this.statusBarItem.text = '$(vm-outline) Classroom: Session ended';
            this.statusBarItem.tooltip = 'The teacher ended the session. Click to join another.';
            break;
          case 'disconnected':
          default:
            this.statusBarItem.text = '$(vm-outline) Classroom: Disconnected';
            this.statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
            this.statusBarItem.tooltip = 'Could not reach the teacher. Click to reconnect.';
            break;
        }
        break;

      case Mode.INACTIVE:
      default:
        this.statusBarItem.text = '$(broadcast) Classroom Sync';
        this.statusBarItem.tooltip = 'Click to start teaching or join a class';
        this.statusBarItem.command = 'classroomSync.menu';
        break;
    }
  }

  /**
   * Dispose of the status bar item
   */
  dispose(): void {
    if (this.errorTimer) clearTimeout(this.errorTimer);
    this.statusBarItem.dispose();
  }
}
