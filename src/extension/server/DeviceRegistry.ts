import * as vscode from 'vscode';
import { DeviceBindingStore } from './AttendanceEngine';

/**
 * Teacher-side record of which device each student checks in from,
 * persisted in the extension's global state so it lasts across sessions.
 */
export class DeviceRegistry implements DeviceBindingStore {
  private static readonly STATE_KEY = 'classroomSync.deviceBindings.v1';
  private byStudent: Map<string, string>;

  constructor(private readonly memento: vscode.Memento) {
    const stored = memento.get<[string, string][]>(DeviceRegistry.STATE_KEY, []);
    this.byStudent = new Map(Array.isArray(stored) ? stored : []);
  }

  getDeviceForStudent(studentKey: string): string | undefined {
    return this.byStudent.get(studentKey);
  }

  getStudentForDevice(deviceId: string): string | undefined {
    for (const [student, device] of this.byStudent) {
      if (device === deviceId) return student;
    }
    return undefined;
  }

  bind(studentKey: string, deviceId: string): void {
    this.byStudent.set(studentKey, deviceId);
    this.persist();
  }

  unbind(studentKey: string): boolean {
    const removed = this.byStudent.delete(studentKey);
    if (removed) this.persist();
    return removed;
  }

  listStudents(): string[] {
    return Array.from(this.byStudent.keys()).sort();
  }

  private persist(): void {
    Promise.resolve(
      this.memento.update(DeviceRegistry.STATE_KEY, Array.from(this.byStudent.entries()))
    ).catch((err) => console.error('Failed to persist device bindings:', err));
  }
}
