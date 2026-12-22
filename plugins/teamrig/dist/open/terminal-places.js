/**
 * What core asks of the terminals, answered from their declarations alone (T6335): which `auto` tries and in what
 * order, which one a run works inside and how it shows a pane beside it, and the words a person reads for a pane one
 * opens. No terminal is named here, so a new one is its adapter and a row of the adapter table.
 */
/** Whether a run works inside `declaration`'s terminal: the variable it sets in its panes is set and not empty. */
function isInside(declaration, env) {
    const variable = declaration.place?.inside;
    return variable !== undefined && (env[variable] ?? '') !== '';
}
function runsOn(declaration, platform) {
    const platforms = declaration.place?.platforms;
    return platforms === undefined || platforms.includes(platform);
}
/**
 * The terminals `auto` tries, by id, in order: first each the run works inside that runs on this platform, then each
 * that is this platform's own, every one once, both in the table's order.
 */
export function autoOrder(declarations, env, platform) {
    const inside = declarations.filter((declaration) => isInside(declaration, env) && runsOn(declaration, platform));
    const own = declarations.filter((declaration) => (declaration.place?.defaultOn.includes(platform) ?? false) && !inside.includes(declaration));
    return [...inside, ...own].map((declaration) => declaration.id);
}
/**
 * The terminal a run works inside that shows a pane beside the run's own: one that splits the run's own pane before
 * one that opens a tab in its window, as a split shows the pane where the run is; else the first in table order.
 * Undefined when the run is inside none that does either.
 */
export function besideTerminal(declarations, env) {
    const inside = declarations.filter((declaration) => isInside(declaration, env));
    for (const way of ['split', 'tab']) {
        const found = inside.find((declaration) => declaration.place?.beside === way);
        if (found !== undefined) {
            return { id: found.id, beside: way };
        }
    }
    return undefined;
}
/** The words a person reads for a pane `declaration`'s terminal opens, after "a new": its place's label, else its name. */
export function paneLabel(declaration) {
    return declaration.place?.label ?? declaration.name;
}
/**
 * The class of the windows of the first terminal among `ids`, in their order, whose declaration names one: what a tool
 * that finds a terminal's window by its class (the meeting spotlight) looks for. Undefined when none does.
 */
export function windowClassAmong(declarations, ids) {
    for (const id of ids) {
        const windowClass = declarations.find((declaration) => declaration.id === id)?.place?.windowClass;
        if (windowClass !== undefined) {
            return windowClass;
        }
    }
    return undefined;
}
/** The variables the terminals set in their panes to tell a run it works inside them, each once, in table order. */
export function insideVariables(declarations) {
    return [...new Set(declarations.flatMap((declaration) => (declaration.place?.inside === undefined ? [] : [declaration.place.inside])))];
}
