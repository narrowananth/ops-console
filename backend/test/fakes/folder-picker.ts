import type { FolderPicker, PickOptions } from '../../src/repos/folder-picker';

/** Answers the folder dialog with `next`: the chosen paths, or none for a closed dialog. `asked` holds what each call asked for. */
export class FakeFolderPicker implements FolderPicker {
  next: string[] = [];
  asked: (PickOptions | undefined)[] = [];
  async pick(options?: PickOptions): Promise<string[]> {
    this.asked.push(options);
    return this.next;
  }
}
