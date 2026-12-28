import { isDeepStrictEqual } from 'node:util';
import { planBudgetSetup } from "../../budget/setup.js";
import { policyReleaseOf } from "../../budget/release.js";
import { readSnapshots, snapshotDirOf } from "../../budget/snapshot.js";
import { DEFAULT_BUDGET } from "../../config/defaults.js";
import { ESCALATIONS, isEscalation, isOverAction, OVER_ACTIONS } from "../../config/types.js";
import { isRecord } from "../../core/guards.js";
import { KIT_NAME } from "../../core/home.js";
import { refuseUnlessPerson } from "../agent-run.js";
import { noPositionals, UsageError } from "../args.js";
import { callerOf } from "../inputs.js";
import { checkedNextConfig, configFileJson, configLockOf, leadOnly, openTeamKit, requireConfig, rosterOf } from "../kit.js";
import { proveOwnerAct, proveRefusalText, recordOwnerAct, teamProofState } from "../owner-proof-act.js";
import { wakeReleased } from "../release-wake.js";
import { EXIT, RefusedError } from "../runtime.js";
/**
 * `budget setup`: the team's budget policy written into the team config. Without --yes it only shows what would
 * change; with it, the old file is kept in the backups folder first. Flags left out keep the config's values, so a
 * second run changes one thing at a time. The budget is an owner gate: with no owner key enrolled the lead writes it;
 * once one is, the owner does, in their own run with that key's proof, as config set of a budget key.
 */
/** The backup name of a config before `budget setup` changed it. */
export const BUDGET_BACKUP_NAME = 'config.budget';
const QUIET_WINDOW = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/;
function overActionFlag(flags, name) {
    const text = flags.get(name);
    if (text !== undefined && !isOverAction(text)) {
        throw new UsageError(`--${name} "${text}" is not one of ${OVER_ACTIONS.join(', ')}`);
    }
    return text;
}
function escalateFlag(flags) {
    const text = flags.get('escalate');
    if (text !== undefined && !isEscalation(text)) {
        throw new UsageError(`--escalate "${text}" is not one of ${ESCALATIONS.join(', ')}`);
    }
    return text;
}
/** `--quiet HH:MM-HH:MM` (UTC) or `--quiet off`; the config parser checks the times. */
function quietFlag(flags) {
    const text = flags.get('quiet')?.trim();
    if (text === undefined || text === 'off') {
        return text;
    }
    const window = QUIET_WINDOW.exec(text);
    if (window === null) {
        throw new UsageError(`--quiet "${text}" is not HH:MM-HH:MM (UTC) or off`);
    }
    return { startUtc: window[1] ?? '', endUtc: window[2] ?? '' };
}
function choicesOf(args) {
    return {
        enabled: !args.switches.has('off'),
        overAction: overActionFlag(args.flags, 'over'),
        escalate: escalateFlag(args.flags),
        quiet: quietFlag(args.flags),
        quietAction: overActionFlag(args.flags, 'quiet-action'),
    };
}
/** A policy value in words; an unset key names what applies instead. */
function valueText(key, value) {
    if (value === undefined) {
        switch (key) {
            case 'enabled':
                return 'off (not set)';
            case 'quietHours':
                return 'none (not set)';
            case 'overAction':
                return `${DEFAULT_BUDGET.overAction} (not set)`;
            case 'escalate':
                return `${DEFAULT_BUDGET.escalate} (not set)`;
        }
    }
    if (typeof value === 'boolean') {
        return value ? 'on' : 'off';
    }
    if (isRecord(value)) {
        return `${String(value['startUtc'])}-${String(value['endUtc'])} UTC, ${String(value['action'])}`;
    }
    return String(value);
}
function keyLine(key) {
    const from = valueText(key.key, key.from);
    return key.changed ? `  CHANGE budget.${key.key}: ${from} -> ${valueText(key.key, key.to)}` : `  KEEP budget.${key.key}: ${from}`;
}
/** The words of `budget setup` the owner's key signs: each flag given, in one fixed order, --yes left out. */
export function budgetSetupAct(choices) {
    const { quiet } = choices;
    return [
        'budget',
        'setup',
        ...(choices.enabled ? [] : ['--off']),
        ...(choices.overAction === undefined ? [] : ['--over', choices.overAction]),
        ...(choices.escalate === undefined ? [] : ['--escalate', choices.escalate]),
        ...(quiet === undefined ? [] : ['--quiet', quiet === 'off' ? 'off' : `${quiet.startUtc}-${quiet.endUtc}`]),
        ...(choices.quietAction === undefined ? [] : ['--quiet-action', choices.quietAction]),
    ];
}
function plannedOf(file, choices, userHome) {
    const plan = planBudgetSetup(file, choices);
    if (!plan.ok) {
        throw new UsageError(plan.problem);
    }
    const next = checkedNextConfig(plan.value.config, userHome);
    const { keys } = plan.value;
    const changed = keys.filter((key) => key.changed).length;
    return { file: plan.value.config, next, keys, changed, counts: `${changed} to change, ${keys.length - changed} unchanged` };
}
/** `budget setup [--over ...] [--escalate ...] [--quiet ...] [--quiet-action ...] [--off] [--yes]`. */
export async function setup(args, runtime) {
    noPositionals(args);
    const choices = choicesOf(args);
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'write');
    const roster = await rosterOf(runtime, kit, config);
    // budget.* is an owner gate (config set holds it at the owner's proof): once a key is enrolled, the lead's say no
    // longer writes it here either.
    const proof = await teamProofState(runtime, kit.paths, config);
    const yes = args.switches.has('yes');
    const { next, by } = proof.kind === 'off'
        ? await leadSetup(runtime, kit, config, { by: leadOnly(roster, callerOf(args.flags, runtime.env), "sets the team's budget"), choices, yes })
        : await ownerSetup(runtime, kit, config, { proof, choices, yes });
    const budget = next.budget;
    const release = by === undefined ? undefined : policyReleaseOf(config.budget, budget);
    if (by !== undefined && release !== undefined) {
        const how = release === 'off' ? 'turned the team budget off' : 'set the team budget to warn only';
        await wakeReleased(runtime, { kit, config: next, from: by, how, ids: roster.ids }, (id) => roster.nameOf(id) ?? id);
    }
    if (budget.enabled && budget.weeklyLimitW === undefined && (await readSnapshots(runtime.files, snapshotDirOf(budget, kit.paths))).length === 0) {
        runtime.out.stdout("NOTE no status line reading yet, so the budget stays silent: run `teamrig statusline install`, or set budget.weeklyLimitW");
    }
    return EXIT.ok;
}
/** With no owner key enrolled, the lead writes the budget by its session name, and a write says so. */
async function leadSetup(runtime, kit, config, run) {
    const { load } = kit;
    return configLockOf(runtime, kit, config).run(async (writer) => {
        // Planned on the file as it reads under the lock, so a hire or retire written meanwhile is kept.
        const plan = plannedOf(await configFileJson(runtime, load.path), run.choices, runtime.userHome);
        let by;
        if (!run.yes) {
            runtime.out.stdout(`PREVIEW ${load.path}: ${plan.counts}; nothing written (add --yes to write)`);
        }
        else if (plan.changed === 0) {
            runtime.out.stdout(`UNCHANGED ${load.path}: the budget already reads this way`);
        }
        else {
            const backup = await writer.write(plan.file, BUDGET_BACKUP_NAME);
            runtime.out.stdout(`WROTE ${load.path}: ${plan.counts}; the old file is at ${backup}`);
            by = run.by;
        }
        plan.keys.forEach((key) => runtime.out.stdout(keyLine(key)));
        if (by !== undefined) {
            runtime.out.stdout(OFF_NOTE);
        }
        return { next: plan.next, by };
    });
}
/** What a lead's write prints while the owner proof is off, so the team knows the budget had no owner's key. */
export const OFF_NOTE = "NOTE no owner key is enrolled (owner.proof), so the lead's session wrote the budget; once the owner enrols one, budget setup --yes takes that key's proof in the owner's own run";
/**
 * With the owner proof on, as config set of an owner-gated key: a preview in any run; with --yes only in the person's
 * own run, after the owner's key signed the act. The gesture runs outside the config lock, as the owner may take long;
 * the file is read again under it, and a budget changed meanwhile refuses the write, since the owner signed against the
 * change they were shown.
 */
async function ownerSetup(runtime, kit, config, run) {
    const { load } = kit;
    if (run.yes) {
        refuseUnlessPerson(runtime, `${KIT_NAME} budget setup`, (mark) => `the budget is an owner gate, so ${KIT_NAME} budget setup --yes is refused where an agent runs it (${mark} is set: an agent's tool call, a script it runs or a hook); the owner types it in their own terminal`);
    }
    const shown = await configFileJson(runtime, load.path);
    const plan = plannedOf(shown, run.choices, runtime.userHome);
    if (!run.yes || plan.changed === 0) {
        runtime.out.stdout(run.yes
            ? `UNCHANGED ${load.path}: the budget already reads this way`
            : `PREVIEW ${load.path}: ${plan.counts}; nothing written (add --yes: the owner's key signs it)`);
        plan.keys.forEach((key) => runtime.out.stdout(keyLine(key)));
        return { next: plan.next, by: undefined };
    }
    const act = { team: kit.paths.team, act: budgetSetupAct(run.choices), commit: null, cardDigest: null };
    const at = runtime.clock.now();
    const outcome = await proveOwnerAct(runtime, kit.paths, config, run.proof, act);
    if (outcome.kind === 'refused') {
        throw new RefusedError(`${proveRefusalText(outcome.refusal)}; the budget is unchanged`);
    }
    return configLockOf(runtime, kit, config).run(async (writer) => {
        const file = await configFileJson(runtime, load.path);
        if (!isDeepStrictEqual(file['budget'], shown['budget'])) {
            throw new RefusedError("the budget changed while the owner's key was asked; nothing written, run budget setup again");
        }
        // Planned again on the file under the lock, so a hire or retire written meanwhile is kept.
        const locked = plannedOf(file, run.choices, runtime.userHome);
        const backup = await writer.write(locked.file, BUDGET_BACKUP_NAME);
        await recordOwnerAct(runtime, kit.paths, config, { at, act: act.act, outcome });
        runtime.out.stdout(`WROTE ${load.path}: ${locked.counts}, signed by the owner's key; the old file is at ${backup}`);
        locked.keys.forEach((key) => runtime.out.stdout(keyLine(key)));
        return { next: locked.next, by: OWNER_SENDER };
    });
}
/** How a release line names the owner, who set the budget with their key rather than a session. */
const OWNER_SENDER = 'owner';
