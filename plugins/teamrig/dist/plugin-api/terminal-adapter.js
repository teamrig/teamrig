import { isRecord, isStringArray } from "../core/guards.js";
import { adapterEntry, declarationProblems } from "./declaration.js";
/** How a terminal shows a pane beside the run's own: a split of that very pane, a tab of its window, or neither. */
export const BESIDE_KINDS = ['split', 'tab', 'none'];
/** The platforms node names, which a terminal declares where it runs by. */
export const PLATFORMS = ['aix', 'android', 'cygwin', 'darwin', 'freebsd', 'haiku', 'linux', 'netbsd', 'openbsd', 'sunos', 'win32'];
/** Every platform but Windows and macOS: those whose own terminal is one of the Unix desktop terminals. */
export const UNIX_DESKTOPS = PLATFORMS.filter((platform) => platform !== 'win32' && platform !== 'darwin');
/** The default export of a terminal adapter's entry. */
export function defineTerminal(adapter) {
    return adapter;
}
/** A name every shell teamrig reads takes for an environment variable. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
function isPlatforms(value) {
    return isStringArray(value) && new Set(value).size === value.length && value.every((name) => PLATFORMS.some((platform) => platform === name));
}
function isBeside(value) {
    return BESIDE_KINDS.some((kind) => kind === value);
}
/** The longest window class name Windows registers, in characters. */
const MAX_WINDOW_CLASS = 256;
/** Whether `value` may be a place's window class: left out, or a class name Windows could register. */
function isWindowClass(value) {
    return value === undefined || (typeof value === 'string' && value.trim() !== '' && value.length <= MAX_WINDOW_CLASS && !/[\r\n]/.test(value));
}
/** What is wrong with the place a terminal declares; a declaration that is no object is told so elsewhere. */
function placeProblems(value) {
    if (!isRecord(value)) {
        return [];
    }
    const place = value['place'];
    if (place === undefined) {
        return [];
    }
    if (!isRecord(place)) {
        return ['its place must say its label, defaultOn and beside'];
    }
    const label = place['label'];
    const inside = place['inside'];
    const platforms = place['platforms'];
    const defaultOn = place['defaultOn'];
    const runsEverywhere = platforms === undefined;
    return [
        ...(typeof label === 'string' && label.trim() !== '' && !label.includes('\n') ? [] : ['its place.label must be one line a person reads']),
        ...(inside === undefined || (typeof inside === 'string' && VARIABLE_NAME.test(inside)) ? [] : ['its place.inside must be the name of an environment variable']),
        ...(runsEverywhere || isPlatforms(platforms) ? [] : [`its place.platforms must name platforms of ${PLATFORMS.join(', ')}, each once`]),
        ...(isPlatforms(defaultOn) ? [] : [`its place.defaultOn must name platforms of ${PLATFORMS.join(', ')}, each once, an empty list when it is no platform's own`]),
        ...(isPlatforms(defaultOn) && isPlatforms(platforms) && !defaultOn.every((platform) => platforms.includes(platform)) ? ['its place.defaultOn must name only platforms of its place.platforms'] : []),
        ...(isBeside(place['beside']) ? [] : [`its place.beside must be one of ${BESIDE_KINDS.join(', ')}`]),
        ...(isWindowClass(place['windowClass']) ? [] : [`its place.windowClass must be a Windows window class name of 1 to ${MAX_WINDOW_CLASS} characters on one line`]),
    ];
}
export function terminalDeclarationProblems(value) {
    return [...declarationProblems('terminal', value), ...placeProblems(value)];
}
export function isTerminalDeclaration(value) {
    return terminalDeclarationProblems(value).length === 0;
}
/** What stops `value` from being a terminal adapter's entry; empty when it is one. */
export function terminalAdapterProblems(value) {
    const entry = adapterEntry(value, 'create');
    return entry === undefined ? ['its entry is not made by defineTerminal: it needs a declaration and a create function'] : terminalDeclarationProblems(entry.declaration);
}
export function isTerminalAdapter(value) {
    return terminalAdapterProblems(value).length === 0;
}
