import { ServedText, type Cut, type SecretShapes } from './text.ts';

/**
 * How long a `doctor` answer holds: its checks are live probes of the machine, which no file stamp follows, so a
 * reader asks again once `validUntil` passes rather than holding an `unchanged` revision for good.
 */
export const DOCTOR_VALID_MS = 60_000;

/** What one check found, as `doctor` prints it: a pass, a fault with its fix, or a probe that could not tell. */
export type ServedCheckState =
  | { readonly kind: 'ok'; readonly detail: string }
  | { readonly kind: 'missing'; readonly detail: string; readonly fix: string }
  | { readonly kind: 'unknown'; readonly why: string };

/** One install or setup check: its id (such as `git`), its title and what its probe found. */
export interface ServedCheck {
  readonly id: string;
  readonly title: string;
  readonly state: ServedCheckState;
}

/** One of the team's health findings, as `doctor` prints it: its kind and a line that says the fix. */
export interface ServedFinding {
  /** Such as `inbox-unread` or `context-size`: what a reader groups or styles by. */
  readonly kind: string;
  readonly detail: string;
}

/** The `doctor` document's own fields. */
export interface DoctorBody {
  /** The team checked; null where there is none, which serves the install checks only. */
  readonly team: string | null;
  /** When the checks ran, and when a reader asks again ({@link DOCTOR_VALID_MS}), ISO in UTC. */
  readonly at: string;
  readonly validUntil: string;
  /** Each install step every host shares, in the order `doctor` prints them. */
  readonly install: readonly ServedCheck[];
  /** The team setup flow's checks; none with no team, or a config that does not load (an install check says so). */
  readonly setup: readonly ServedCheck[];
  /** The team's health findings, in `doctor`'s order; none with no team. */
  readonly findings: readonly ServedFinding[];
  readonly cuts: readonly Cut[];
}

/**
 * A check as the command probed it: a `StepResult` (src/install/steps.ts) fits it as it is. It is declared here and
 * not imported, since that folder reaches the machine and nothing in this one may.
 */
export type CheckInput = ServedCheck;

/** A finding as `doctorFindings` (src/doctor/doctor.ts) returns it, which fits as it is. */
export type FindingInput = ServedFinding;

/** What the `doctor` document is built from. */
export interface DoctorInput {
  readonly team: string | null;
  /** Epoch milliseconds the checks ran at. */
  readonly now: number;
  readonly install: readonly CheckInput[];
  readonly setup: readonly CheckInput[];
  readonly findings: readonly FindingInput[];
  /** The user's home folder, shown as `~` wherever a text names it. */
  readonly userHome: string;
  readonly shapes: SecretShapes;
}

/**
 * The `doctor` document's body. Unlike every other document, its texts name places on the disk: a fix says which
 * file to open or which folder to add, and is no fix without it. The user's home is the one part of such a place
 * that tells who the person is, so it is shown as `~`. Every text is looked at for a secret's shape by itself; a cut
 * names its check by id, or its finding by kind and place, `<kind>#<n>`.
 */
export function doctorBody(input: DoctorInput): DoctorBody {
  const served = new ServedText(input.shapes);
  const home = homeShown(input.userHome);
  const text = (id: string, field: string, value: string): string => served.plain(id, field, home(value));
  const check = (result: CheckInput): ServedCheck => ({ id: result.id, title: text(result.id, 'title', result.title), state: stateOf(result, text) });
  const install = input.install.map(check);
  const setup = input.setup.map(check);
  const findings = input.findings.map((finding, index): ServedFinding => ({ kind: finding.kind, detail: text(`${finding.kind}#${index + 1}`, 'detail', finding.detail) }));
  return {
    team: input.team,
    at: new Date(input.now).toISOString(),
    validUntil: new Date(input.now + DOCTOR_VALID_MS).toISOString(),
    install,
    setup,
    findings,
    cuts: served.cuts,
  };
}

function stateOf({ id, state }: CheckInput, text: (id: string, field: string, value: string) => string): ServedCheckState {
  switch (state.kind) {
    case 'ok':
      return { kind: 'ok', detail: text(id, 'detail', state.detail) };
    case 'missing':
      return { kind: 'missing', detail: text(id, 'detail', state.detail), fix: text(id, 'fix', state.fix) };
    case 'unknown':
      return { kind: 'unknown', why: text(id, 'why', state.why) };
  }
}

/**
 * What shows `userHome` as `~` in a text: as written and with `/` for `\`, any case, since a Windows path may come
 * either way. A longer folder beside it (`/srv/ann` in `/srv/anna`) is no home and is left as it is.
 */
export function homeShown(userHome: string): (text: string) => string {
  const trimmed = userHome.replace(/[\\/]+$/, '');
  if (trimmed === '') {
    return (text) => text;
  }
  const forms = [...new Set([trimmed, trimmed.replaceAll('\\', '/')])].map((form) => form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = new RegExp(`(?:${forms.join('|')})(?![\\w.-])`, 'gi');
  return (text) => text.replace(pattern, '~');
}
