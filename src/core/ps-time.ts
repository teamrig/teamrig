/**
 * `ps`'s `time` (CPU time) in ms: `[dd-]hh:mm:ss` on Linux, `[h:]m:ss.cc` on macOS, whose minutes may pass 59; and
 * its `etime` (time since the start), `[[dd-]hh:]mm:ss` on both; undefined when it is neither.
 */
export function psTimeMs(text: string): number | undefined {
  const match = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)(?:\.(\d+))?$/.exec(text);
  if (match === null) {
    return undefined;
  }
  const [, days, hours, minutes, seconds, fraction] = match;
  const wholeSeconds = Number(days ?? 0) * 86_400 + Number(hours ?? 0) * 3_600 + Number(minutes) * 60 + Number(seconds);
  return wholeSeconds * 1000 + (fraction === undefined ? 0 : Math.round(Number(`0.${fraction}`) * 1000));
}
