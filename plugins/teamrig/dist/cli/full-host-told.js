import { roleHolderOf } from "../config/roster.js";
import { numberField } from "../core/guards.js";
import { KIT_NAME } from "../core/home.js";
import { parseObject, VERSION_FIELD } from "../core/jsonl.js";
import { MS_PER_MINUTE } from "../core/time.js";
import { hostLockOf as hostLockPathOf } from "../delivery/places.js";
import { heldWakesOf, hostLockOf } from "./delivery-ports.js";
import { postToHolder } from "./holder-team.js";
import { teamZone } from "./kit.js";
import { lineAdmissionOf } from "./line-admission.js";
import { sendOwnerPage } from "./login-page.js";
import { postUrgentLine } from "./urgent-line.js";
/**
 * How long a queued step or a held wake waits for the host's CPU before someone is told. The wait has no end of its own (T8427), and
 * a host full for an hour is more than a busy spell: a program left running, or more work than the host can carry.
 */
export const FULL_HOST_TOLD_AFTER_MS = 60 * MS_PER_MINUTE;
const FORMAT = 1;
async function cpuWaitsOf(runtime, kit, config, lockPath) {
    const line = await hostLockOf(runtime, lockPath, config.delivery.queue, config, lineAdmissionOf(runtime, kit, config), teamZone(config, runtime)).line();
    const steps = line.flatMap(({ waitingOn }) => (waitingOn?.reason === 'cpu' ? [Date.parse(waitingOn.since)] : []));
    const wakes = (await heldWakesOf(runtime, lockPath, config).places()).map(({ since }) => since);
    return steps.length + wakes.length === 0 ? undefined : { steps: steps.length, wakes: wakes.length, since: Math.min(...steps, ...wakes) };
}
function countText(count, what) {
    return count === 0 ? [] : [`${count} ${what}${count === 1 ? '' : 's'}`];
}
function fullHostText({ steps, wakes, since }, zone, now) {
    const waiting = [...countText(steps, 'queued step'), ...countText(wakes, 'session wake')].join(' and ');
    return `${waiting} ${steps + wakes === 1 ? 'waits' : 'wait'} for the host's CPU, the longest since ${zone.clock(new Date(since))} (${Math.floor((now - since) / MS_PER_MINUTE)} min)`;
}
/**
 * Tells of queued steps and session wakes the host's CPU has held for `FULL_HOST_TOLD_AFTER_MS`: an urgent line to the delivery owner (the
 * lead with none), and a page to the owner where the team's alerts name a webhook, since no session may be able to free
 * the host. Once per stretch, by `<lock>.full-told` beside the host lock: one that began to wait before the last
 * telling is of that stretch. Run by the idle pass; why a line or a page did not go out is returned for it to warn of.
 */
export async function tellFullHost(runtime, kit, config, now) {
    const lockPath = hostLockPathOf(config.delivery.queue, kit.paths);
    const waits = await cpuWaitsOf(runtime, kit, config, lockPath);
    if (waits === undefined || now - waits.since < FULL_HOST_TOLD_AFTER_MS) {
        return [];
    }
    const toldPath = `${lockPath}.full-told`;
    const told = await runtime.files.read(toldPath);
    const record = told === undefined ? undefined : parseObject(told);
    const toldAt = record === undefined ? undefined : numberField(record, 'at');
    // A time ahead of now (a clock set back, a damaged file) is no telling: taken as one, it would keep everyone untold until then.
    if (toldAt !== undefined && toldAt <= now && toldAt >= waits.since) {
        return [];
    }
    // First, so a line or a page that cannot go out is not tried again every minute.
    await runtime.files.write(toldPath, JSON.stringify({ [VERSION_FIELD]: FORMAT, at: now }));
    const { team } = kit.paths;
    const to = roleHolderOf(config.roles, 'deliveryOwner', team) ?? { team, id: config.roles.lead };
    const text = `${fullHostText(waits, teamZone(config, runtime), now)}. Nothing new starts until the CPU has room: see what fills it with ${KIT_NAME} pipeline and ${KIT_NAME} cleanup runaway, and end what should not run.`;
    const refused = await postToHolder(runtime, { kit, config }, to, { from: KIT_NAME, text }, postUrgentLine);
    const page = await sendOwnerPage(runtime, team, (zone) => `${team}: ${fullHostText(waits, zone, now)}; nothing new starts on a full host`);
    return [
        ...(refused === undefined ? [] : [`the line on the full host was not posted: ${refused}`]),
        ...(page.status === 'problem' ? [`the page on the full host failed (${page.problem})`] : []),
    ];
}
