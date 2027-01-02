/**
 * What a resident teamrig (`teamrig serve`) and one of its hook threads (hook-worker.ts) say to each other (T7567).
 * Both sides import this module, so it imports nothing at run time: a thread that fails to load it ends before it
 * says loaded, and the pool starts another.
 */
function isFields(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isTextRecord(value) {
    return isFields(value) && Object.values(value).every((entry) => typeof entry === 'string');
}
export function isHookThreadMessage(value) {
    if (!isFields(value)) {
        return false;
    }
    switch (value['kind']) {
        case 'loaded':
        case 'handed-back':
            return true;
        case 'load-failed':
        case 'crashed':
            return typeof value['message'] === 'string';
        case 'answered':
            return typeof value['stdout'] === 'string' && typeof value['stderr'] === 'string' && typeof value['exitCode'] === 'number';
        default:
            return false;
    }
}
export function isHookThreadRun(value) {
    if (!isFields(value)) {
        return false;
    }
    const argv = value['argv'];
    return (Array.isArray(argv) &&
        argv.every((arg) => typeof arg === 'string') &&
        typeof value['stdin'] === 'string' &&
        typeof value['cwd'] === 'string' &&
        isTextRecord(value['env']) &&
        typeof value['callerPid'] === 'number' &&
        typeof value['parentPid'] === 'number' &&
        typeof value['script'] === 'string');
}
