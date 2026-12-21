import { EFFORT_LEVELS } from "../config/types.js";
function labelOf(rule) {
    const where = rule.scope === 'user' ? 'your general rule' : `${rule.scope} ${rule.target}`;
    return rule.kind === undefined ? where : `${where}, ${rule.kind} work`;
}
/** The rules that hold at the place, narrowest first: area and kind, area, project and kind, project, user and kind, user. */
function sourcesAt(rules, place) {
    const scopes = [
        (rule) => rule.scope === 'area' && rule.target === place.area,
        (rule) => rule.scope === 'project' && rule.target === place.project,
        (rule) => rule.scope === 'user',
    ];
    return scopes.flatMap((inScope) => [place.kind, undefined].flatMap((kind) => rules.filter((rule) => inScope(rule) && rule.kind === kind).map((rule) => ({ rule, label: labelOf(rule) }))));
}
const FALLBACK_LABEL = "teamrig's default";
function pick(sources, read, fallback) {
    for (const { rule, label } of sources) {
        const value = read(rule);
        if (value !== undefined) {
            return { value, from: label };
        }
    }
    return { value: fallback, from: FALLBACK_LABEL };
}
function effortRank(level) {
    return EFFORT_LEVELS.indexOf(level);
}
function rankIn(ladder, family) {
    return ladder.families.find(({ name }) => name === family)?.rank;
}
function orderProblem(what, ends) {
    for (let index = 1; index < ends.length; index += 1) {
        const lower = ends[index - 1];
        const upper = ends[index];
        if (lower !== undefined && upper !== undefined && lower.rank > upper.rank) {
            return `the ${what} range is empty: its ${lower.end} ${lower.value} (from ${lower.from}) is above its ${upper.end} ${upper.value} (from ${upper.from})`;
        }
    }
    return undefined;
}
function modelProblem(ladder, ends, pin) {
    const ranked = [];
    for (const end of ends) {
        const rank = rankIn(ladder, end.value);
        if (rank === undefined) {
            return `the model range's ${end.end} ${end.value} (from ${end.from}) is no model family teamrig knows: ${ladder.families.map(({ name }) => name).join(', ')}`;
        }
        ranked.push({ ...end, rank });
    }
    const order = orderProblem('model', ranked);
    if (order !== undefined || pin === undefined) {
        return order;
    }
    const place = ladder.placeOf(pin.value);
    const lowest = ranked[0];
    const highest = ranked[2];
    const floor = place === undefined ? undefined : rankIn(ladder, place.floor);
    const ceiling = place === undefined ? undefined : rankIn(ladder, place.ceiling);
    if (floor === undefined || ceiling === undefined) {
        return `the pinned model ${pin.value} (from ${pin.from}) is of no model family teamrig knows`;
    }
    if (lowest !== undefined && highest !== undefined && (floor < lowest.rank || ceiling > highest.rank)) {
        return `the pinned model ${pin.value} (from ${pin.from}) is outside the model range ${lowest.value} to ${highest.value}`;
    }
    return undefined;
}
/**
 * The band at a place: each end of the model and effort ranges from the narrowest rule that sets it, else from the
 * fallback. Refused, naming the clash, when a model end is no family on the ladder, an end order breaks (lowest ≤
 * usual ≤ highest) or the pin sits outside the band. With no ladder, the model ends are not checked: there the
 * range bounds the effort only.
 */
export function resolveBand(rules, place, fallback, ladder) {
    const sources = sourcesAt(rules, place);
    const model = {
        lowest: pick(sources, (rule) => rule.model?.lowest, fallback.model.lowest),
        usual: pick(sources, (rule) => rule.model?.usual, fallback.model.usual),
        highest: pick(sources, (rule) => rule.model?.highest, fallback.model.highest),
    };
    const pin = pickPin(sources) ?? (fallback.model.pin === undefined ? undefined : { value: fallback.model.pin, from: FALLBACK_LABEL });
    const effort = {
        lowest: pick(sources, (rule) => rule.effort?.lowest, fallback.effort.lowest),
        usual: pick(sources, (rule) => rule.effort?.usual, fallback.effort.usual),
        highest: pick(sources, (rule) => rule.effort?.highest, fallback.effort.highest),
    };
    const modelEnds = [
        { ...model.lowest, end: 'lowest' },
        { ...model.usual, end: 'usual' },
        { ...model.highest, end: 'highest' },
    ];
    const problem = (ladder === undefined ? undefined : modelProblem(ladder, modelEnds, pin)) ??
        orderProblem('effort', [
            { ...effort.lowest, rank: effortRank(effort.lowest.value), end: 'lowest' },
            { ...effort.usual, rank: effortRank(effort.usual.value), end: 'usual' },
            { ...effort.highest, rank: effortRank(effort.highest.value), end: 'highest' },
        ]);
    if (problem !== undefined) {
        return { ok: false, problem };
    }
    return {
        ok: true,
        band: {
            model: { lowest: model.lowest.value, usual: model.usual.value, highest: model.highest.value, ...(pin === undefined ? {} : { pin: pin.value }) },
            effort: { lowest: effort.lowest.value, usual: effort.usual.value, highest: effort.highest.value },
        },
        from: {
            model: { lowest: model.lowest.from, usual: model.usual.from, highest: model.highest.from, ...(pin === undefined ? {} : { pin: pin.from }) },
            effort: { lowest: effort.lowest.from, usual: effort.usual.from, highest: effort.highest.from },
        },
    };
}
function pickPin(sources) {
    for (const { rule, label } of sources) {
        if (rule.model?.pin !== undefined) {
            return { value: rule.model.pin, from: label };
        }
    }
    return undefined;
}
