import { posix, win32 } from 'node:path';
/** A path as places are compared: one slash, `.` and `..` resolved, any case (Windows paths are case-blind). */
export function writePlaceOf(path) {
    return posix.normalize(path.replaceAll('\\', '/')).replace(/\/+$/, '').toLowerCase();
}
/** Whether `path`, absolute, is one of `places`. */
export function isWritePlace(path, places) {
    const place = writePlaceOf(path);
    return (places.folders.some((folder) => place.startsWith(`${folder}/`)) ||
        places.files.includes(place) ||
        places.stems.some((stem) => place === stem || place.startsWith(`${stem}.`)));
}
/** A written path made absolute: a relative one from the call's folder. */
export function absoluteWriteOf(path, cwd) {
    return win32.isAbsolute(path) || posix.isAbsolute(path) || cwd === undefined ? path : `${cwd}/${path}`;
}
