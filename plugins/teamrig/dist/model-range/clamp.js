import { EFFORT_LEVELS } from "../config/types.js";
function sideOf(low, high) {
    if (low && high) {
        return 'across';
    }
    if (low) {
        return 'below';
    }
    return high ? 'above' : 'inside';
}
function rankOf(ladder, family) {
    return ladder.families.find(({ name }) => name === family)?.rank;
}
function launchNameOf(ladder, family) {
    return ladder.families.find(({ name }) => name === family)?.launchName ?? family;
}
function clampModel(band, ladder, wanted, origin) {
    const usual = band.model.pin ?? launchNameOf(ladder, band.model.usual);
    if (wanted === undefined) {
        return { ok: true, model: usual };
    }
    const place = ladder.placeOf(wanted);
    const floor = place === undefined ? undefined : rankOf(ladder, place.floor);
    const ceiling = place === undefined ? undefined : rankOf(ladder, place.ceiling);
    const lowest = rankOf(ladder, band.model.lowest);
    const highest = rankOf(ladder, band.model.highest);
    if (floor === undefined || ceiling === undefined || lowest === undefined || highest === undefined) {
        return { ok: false, problem: `${wanted} is of no model family teamrig knows, so no model range holds it` };
    }
    const side = sideOf(floor < lowest, ceiling > highest);
    if (side === 'inside') {
        return { ok: true, model: wanted };
    }
    const range = `${band.model.lowest} to ${band.model.highest}`;
    if (origin === 'explicit') {
        return { ok: false, problem: `${wanted} is outside the model range ${range}` };
    }
    const model = side === 'below' ? launchNameOf(ladder, band.model.lowest) : side === 'above' ? launchNameOf(ladder, band.model.highest) : usual;
    return { ok: true, model, moved: `model ${wanted} moved to ${model}, inside ${range}` };
}
function effortRank(level) {
    return EFFORT_LEVELS.indexOf(level);
}
/**
 * The effort inside the band, then the level the model really runs at: a model that lacks a level runs at the
 * highest it has below it, which must not fall under the band's lowest.
 */
function clampEffort(band, levels, model, wanted, origin) {
    const { lowest, highest, usual } = band.effort;
    const range = `${lowest} to ${highest}`;
    let asked = wanted ?? usual;
    const moved = [];
    const side = sideOf(effortRank(asked) < effortRank(lowest), effortRank(asked) > effortRank(highest));
    if (side !== 'inside') {
        if (origin === 'explicit') {
            return { ok: false, problem: `effort ${asked} is outside the effort range ${range}` };
        }
        const to = side === 'below' ? lowest : highest;
        moved.push(`effort ${asked} moved to ${to}, inside ${range}`);
        asked = to;
    }
    if (levels === undefined) {
        return { ok: true, effort: asked, moved };
    }
    const runs = levels.filter((level) => effortRank(level) <= effortRank(asked)).at(-1);
    if (runs !== undefined && effortRank(runs) >= effortRank(lowest)) {
        if (runs !== asked) {
            moved.push(`${model ?? 'the model'} has no effort ${asked}, so it runs at ${runs}`);
        }
        return { ok: true, effort: runs, moved };
    }
    const higher = levels.find((level) => effortRank(level) > effortRank(asked) && effortRank(level) <= effortRank(highest));
    if (origin === 'automatic' && higher !== undefined) {
        const lacks = lowest === asked ? asked : `from ${lowest} to ${asked}`;
        moved.push(`${model ?? 'the model'} has no effort ${lacks}, so it runs at ${higher}`);
        return { ok: true, effort: higher, moved };
    }
    return { ok: false, problem: `${model ?? 'the model'} runs effort ${asked} at ${runs ?? 'no level it has'}, below the effort range ${range}` };
}
/** The levels the model has, lowest first, in teamrig's scale; undefined when the host cannot tell. */
function levelsOf(ladder, model) {
    const named = ladder === undefined || model === undefined ? undefined : ladder.effortsOf(model);
    return named === undefined ? undefined : EFFORT_LEVELS.filter((level) => named.includes(level));
}
/**
 * The model and effort a launch runs on inside the band. An ask inside is kept; a part left out takes the band's
 * usual (its pin first). Outside, an automatic launch moves to the nearest end (or to the usual when the model spans
 * past both) and an explicit one is refused, naming the band. A model of no family on the ladder is always refused.
 * With no ladder the model passes through and only the effort is bounded.
 */
export function clampLaunch(band, ladder, wanted, origin) {
    const model = ladder === undefined ? { ok: true, model: wanted.model } : clampModel(band, ladder, wanted.model, origin);
    if (!model.ok) {
        return model;
    }
    const effort = clampEffort(band, levelsOf(ladder, model.model), model.model, wanted.effort, origin);
    if (!effort.ok) {
        return effort;
    }
    return { ok: true, model: model.model, effort: effort.effort, moved: [...(model.moved === undefined ? [] : [model.moved]), ...effort.moved] };
}
