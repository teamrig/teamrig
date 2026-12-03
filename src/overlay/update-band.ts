// The overlay's version band (docs/design/overlay.md, T6118): one line at the top of the task view telling of a newer
// teamrig or teamrig-pane than the one installed, with Update and Dismiss. Where the notices come from is the AI CLI's
// business (Claude Code's plugin store, the kit's release channel), so the band reads them through OverlayUpdates and
// knows nothing of either; it only turns two keys into a dismissal or an update and says how that went.

/** A newer version than the one installed, as the band tells of it. */
export interface VersionNotice {
  /** What is out of date, as the person knows it: `teamrig`, `teamrig-pane`. */
  readonly name: string;
  readonly installed: string;
  readonly newest: string;
  /** The release channel the newest version was read on (`stable`, `preview`), if any. */
  readonly channel?: string;
}

/** How an update ended: done, or why not. */
export type UpdateResult = { readonly ok: true } | { readonly ok: false; readonly why: string };

/**
 * Where the band's notices come from and where its two keys go. notices() never throws: a source that cannot be read
 * answers none, so a failed check stays quiet. dismiss() hides `notice` until a newer version than its newest is out.
 */
export interface OverlayUpdates {
  notices(): Promise<readonly VersionNotice[]>;
  dismiss(notice: VersionNotice): Promise<void>;
  update(notice: VersionNotice): Promise<UpdateResult>;
}

/** The key that runs the update and the one that dismisses the notice, either case, read only while the view shows. */
export const UPDATE_KEYS = { update: 'u', dismiss: 'd' } as const;

type BandState =
  | { readonly kind: 'none' }
  | { readonly kind: 'notice'; readonly notice: VersionNotice; readonly more: number }
  | { readonly kind: 'busy'; readonly notice: VersionNotice }
  | { readonly kind: 'said'; readonly text: string };

const NONE: BandState = { kind: 'none' };

/** The band's text for `notice`, `more` other notices after it. */
export function noticeLine(notice: VersionNotice, more: number): string {
  const channel = notice.channel === undefined ? '' : ` (${notice.channel})`;
  const others = more === 0 ? '' : ` · +${more} more`;
  return `${notice.name} ${notice.newest}${channel} is out, you run ${notice.installed} · U update · D dismiss${others}`;
}

/** The text an update's end leaves in the band. */
export function resultLine(notice: VersionNotice, result: UpdateResult): string {
  return result.ok
    ? `${notice.name} ${notice.newest} installed; start the session again to run it`
    : `${notice.name} ${notice.newest} not installed: ${result.why}`;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The band's state: read again at each open of the view, changed by the two keys. `changed` is told each time the
 * line changes outside a read, so the overlay can draw it again; a read's change shows with the view it opens.
 */
export class UpdateBand {
  private readonly updates: OverlayUpdates;
  private readonly changed: () => void;
  private state: BandState = NONE;

  constructor(updates: OverlayUpdates, changed: () => void) {
    this.updates = updates;
    this.changed = changed;
  }

  /** The line to draw; undefined when there is nothing to tell. */
  line(): string | undefined {
    switch (this.state.kind) {
      case 'none':
        return undefined;
      case 'notice':
        return noticeLine(this.state.notice, this.state.more);
      case 'busy':
        return `installing ${this.state.notice.name} ${this.state.notice.newest}…`;
      case 'said':
        return this.state.text;
    }
  }

  /** Reads the notices again, keeping a running update's line and the last outcome's until a notice replaces it. */
  async refresh(): Promise<void> {
    if (this.isBusy()) {
      return;
    }
    const notices = await this.updates.notices().catch((): readonly VersionNotice[] => []);
    // An Update pressed while the notices were read runs on: its line stays.
    if (this.isBusy()) {
      return;
    }
    const [first, ...rest] = notices;
    if (first !== undefined) {
      this.state = { kind: 'notice', notice: first, more: rest.length };
    } else if (this.state.kind === 'notice') {
      this.state = NONE;
    }
  }

  /** Takes `data` when it is one of the band's keys and the band has a notice to act on; false leaves it to the caller. */
  press(data: string): boolean {
    const key = data.toLowerCase();
    if (this.state.kind !== 'notice' || (key !== UPDATE_KEYS.update && key !== UPDATE_KEYS.dismiss)) {
      return false;
    }
    const { notice } = this.state;
    void (key === UPDATE_KEYS.update ? this.update(notice) : this.dismiss(notice));
    return true;
  }

  /** Read through a call, so a check after an await sees the state as it is then, not as it was before. */
  private isBusy(): boolean {
    return this.state.kind === 'busy';
  }

  private async update(notice: VersionNotice): Promise<void> {
    this.state = { kind: 'busy', notice };
    this.changed();
    const result = await this.updates.update(notice).catch((error: unknown): UpdateResult => ({ ok: false, why: errorText(error) }));
    this.state = { kind: 'said', text: resultLine(notice, result) };
    this.changed();
  }

  private async dismiss(notice: VersionNotice): Promise<void> {
    this.state = NONE;
    this.changed();
    const failed = await this.updates.dismiss(notice).then(
      () => undefined,
      (error: unknown) => errorText(error),
    );
    if (failed !== undefined) {
      this.state = { kind: 'said', text: `${notice.name} ${notice.newest} not dismissed: ${failed}` };
      this.changed();
      return;
    }
    await this.refresh();
    this.changed();
  }
}
