import type { FolderPrivacy, FolderPrivacyVerdict } from '../core/folder-privacy.ts';

/** Who can read folders, for specs: every folder is the user's alone unless a spec sets its verdict; each judged path is written down. */
export class FakeFolderPrivacy implements FolderPrivacy {
  /** The verdict of a folder by its path; a path with none is private. */
  readonly verdicts = new Map<string, FolderPrivacyVerdict>();
  /** Every path judged, in order. */
  readonly judged: string[] = [];

  judge(path: string): Promise<FolderPrivacyVerdict> {
    this.judged.push(path);
    return Promise.resolve(this.verdicts.get(path) ?? { kind: 'private', path });
  }
}
