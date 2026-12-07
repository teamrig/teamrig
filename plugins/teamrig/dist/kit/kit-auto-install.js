import { join } from 'node:path';
import { isRecord, stringField } from "../core/guards.js";
import { parseObject, recordVersion, VERSION_FIELD } from "../core/jsonl.js";
import { parseVersion } from "../core/release-version.js";
import { MS_PER_HOUR } from "../core/time.js";
/**
 * What a session start's own install of a channel's release left (T6180): when it last checked the channel, and the
 * release it last installed with the version current named before, until a later start told the person, and the team
 * suggestions it showed. One record in
 * the kit home's `updates/`, beside the plugin update check, unmarked: a session start writes it, never the person.
 */
/** `kit-auto-update.json`'s format; a field added to it raises this. */
export const KIT_AUTO_INSTALL_FORMAT = 1;
/** How long a check of the channel holds before a session start checks again: a release lands at most a few times a day. */
export const KIT_AUTO_INSTALL_EVERY_MS = 6 * MS_PER_HOUR;
/** The record: `<kit home>/updates/kit-auto-update.json`. */
export function kitAutoInstallPath(kitHome) {
    return join(kitHome, 'updates', 'kit-auto-update.json');
}
const NONE = { reported: true };
function hintedOf(value) {
    if (!isRecord(value))
        return undefined;
    const entries = Object.entries(value).filter((entry) => typeof entry[1] === 'string');
    return entries.length === 0 ? undefined : Object.fromEntries(entries);
}
/**
 * A release version the record names, only when it is one: the record is unmarked, so any file writer can put text in
 * it, and a session start prints these fields to the person (security T6571 N1).
 */
function versionField(value, key) {
    const text = stringField(value, key);
    return text !== undefined && parseVersion(text) !== undefined ? text : undefined;
}
function installedOf(value) {
    if (!isRecord(value))
        return undefined;
    const version = versionField(value, 'version');
    if (version === undefined)
        return undefined;
    const previous = versionField(value, 'previous');
    return previous === undefined ? { version } : { version, previous };
}
/** The record; none, or one this format cannot read, is never checked with nothing to tell. */
export async function readKitAutoInstall(files, kitHome) {
    const text = await files.read(kitAutoInstallPath(kitHome));
    const record = text === undefined ? undefined : parseObject(text.trim());
    if (record === undefined || recordVersion(record) !== KIT_AUTO_INSTALL_FORMAT)
        return NONE;
    const checkedAt = record['checkedAt'];
    const installed = installedOf(record['installed']);
    const hinted = hintedOf(record['hinted']);
    return {
        ...(typeof checkedAt === 'number' && Number.isFinite(checkedAt) ? { checkedAt } : {}),
        ...(installed === undefined ? {} : { installed }),
        reported: installed === undefined || record['reported'] !== false,
        ...(hinted === undefined ? {} : { hinted }),
    };
}
async function writeRecord(files, kitHome, record) {
    await files.write(kitAutoInstallPath(kitHome), `${JSON.stringify({ [VERSION_FIELD]: KIT_AUTO_INSTALL_FORMAT, ...record }, null, 2)}\n`);
}
/**
 * Claims this start's check of the channel: false while the last one is under 6 hours old, else the check time is
 * written first, so the starts of several tabs at once usually start one check, not one each. The read and write take
 * no lock: two starts in the same moment may both check, which costs one more clone and nothing else (each clone has
 * its own folder, the install runs under the install lock, and the later one finds the release current). A check time
 * ahead of `now` (a clock set back) never holds a check off.
 */
export async function claimKitAutoInstall(files, kitHome, now) {
    const held = await readKitAutoInstall(files, kitHome);
    if (held.checkedAt !== undefined && held.checkedAt <= now && now - held.checkedAt < KIT_AUTO_INSTALL_EVERY_MS)
        return false;
    await writeRecord(files, kitHome, { ...held, checkedAt: now });
    return true;
}
/** Records the release a check installed, for the next session start to tell the person. */
export async function recordKitAutoInstalled(files, kitHome, installed) {
    const held = await readKitAutoInstall(files, kitHome);
    await writeRecord(files, kitHome, { ...held, installed, reported: false });
}
/** The line a session start shows once for a release installed by itself, with the command that goes back. */
export function kitAutoInstalledNote(installed) {
    const back = installed.previous === undefined ? '' : `; to go back: teamrig kit use ${installed.previous}`;
    return `INSTALLED teamrig ${installed.version} automatically (teamrig kit auto-update is on)${back}`;
}
/** The note of a release installed by itself that no start told yet, marking it told; undefined when there is none. */
export async function takeKitAutoInstalledNote(files, kitHome) {
    const held = await readKitAutoInstall(files, kitHome);
    if (held.reported || held.installed === undefined)
        return undefined;
    await writeRecord(files, kitHome, { ...held, reported: true });
    return kitAutoInstalledNote(held.installed);
}
/** The hint a session start shows for a team's suggested channel: what it does, and the line the person types. */
export function kitAutoUpdateHint(suggestion) {
    return (`NOTE team ${suggestion.team} suggests teamrig kit auto-update on the ${suggestion.channel} channel: a session start then ` +
        `installs each verified release by itself; to turn it on, type: teamrig kit auto-update on --channel ${suggestion.channel} --yes`);
}
/**
 * The hint for a team's suggested channel, once per team and channel: recorded as shown, so the next start of that
 * team shows nothing until the team suggests another channel. Undefined once shown.
 */
export async function takeKitAutoUpdateHint(files, kitHome, suggestion) {
    const held = await readKitAutoInstall(files, kitHome);
    if (held.hinted?.[suggestion.team] === suggestion.channel)
        return undefined;
    await writeRecord(files, kitHome, { ...held, hinted: { ...held.hinted, [suggestion.team]: suggestion.channel } });
    return kitAutoUpdateHint(suggestion);
}
