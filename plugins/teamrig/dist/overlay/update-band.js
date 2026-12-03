// The overlay's version band (docs/design/overlay.md, T6118): one line at the top of the task view telling of a newer
// teamrig or teamrig-pane than the one installed, with Update and Dismiss. Where the notices come from is the AI CLI's
// business (a host's plugin store, the kit's release channel), so the band reads them through OverlayUpdates and
// knows nothing of either; it only turns two keys into a dismissal or an update and says how that went.
/** The key that runs the update and the one that dismisses the notice, either case, read only while the view shows. */
export const UPDATE_KEYS = { update: 'u', dismiss: 'd' };
const NONE = { kind: 'none' };
/** The band's text for `notice`, `more` other notices after it. */
export function noticeLine(notice, more) {
    const channel = notice.channel === undefined ? '' : ` (${notice.channel})`;
    const others = more === 0 ? '' : ` · +${more} more`;
    return `${notice.name} ${notice.newest}${channel} is out, you run ${notice.installed} · U update · D dismiss${others}`;
}
/** The text an update's end leaves in the band. */
export function resultLine(notice, result) {
    return result.ok
        ? `${notice.name} ${notice.newest} installed; start the session again to run it`
        : `${notice.name} ${notice.newest} not installed: ${result.why}`;
}
function errorText(error) {
    return error instanceof Error ? error.message : String(error);
}
/**
 * The band's state: read again at each open of the view, changed by the two keys. `changed` is told each time the
 * line changes outside a read, so the overlay can draw it again; a read's change shows with the view it opens.
 */
export class UpdateBand {
    updates;
    changed;
    state = NONE;
    constructor(updates, changed) {
        this.updates = updates;
        this.changed = changed;
    }
    /** The line to draw; undefined when there is nothing to tell. */
    line() {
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
    async refresh() {
        if (this.isBusy()) {
            return;
        }
        const notices = await this.updates.notices().catch(() => []);
        // An Update pressed while the notices were read runs on: its line stays.
        if (this.isBusy()) {
            return;
        }
        const [first, ...rest] = notices;
        if (first !== undefined) {
            this.state = { kind: 'notice', notice: first, more: rest.length };
        }
        else if (this.state.kind === 'notice') {
            this.state = NONE;
        }
    }
    /** Takes `data` when it is one of the band's keys and the band has a notice to act on; false leaves it to the caller. */
    press(data) {
        const key = data.toLowerCase();
        if (this.state.kind !== 'notice' || (key !== UPDATE_KEYS.update && key !== UPDATE_KEYS.dismiss)) {
            return false;
        }
        const { notice } = this.state;
        void (key === UPDATE_KEYS.update ? this.update(notice) : this.dismiss(notice));
        return true;
    }
    /** Read through a call, so a check after an await sees the state as it is then, not as it was before. */
    isBusy() {
        return this.state.kind === 'busy';
    }
    async update(notice) {
        this.state = { kind: 'busy', notice };
        this.changed();
        const result = await this.updates.update(notice).catch((error) => ({ ok: false, why: errorText(error) }));
        this.state = { kind: 'said', text: resultLine(notice, result) };
        this.changed();
    }
    async dismiss(notice) {
        this.state = NONE;
        this.changed();
        const failed = await this.updates.dismiss(notice).then(() => undefined, (error) => errorText(error));
        if (failed !== undefined) {
            this.state = { kind: 'said', text: `${notice.name} ${notice.newest} not dismissed: ${failed}` };
            this.changed();
            return;
        }
        await this.refresh();
        this.changed();
    }
}
