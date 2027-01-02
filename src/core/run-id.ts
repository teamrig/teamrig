/** The shape of a detached queue run's id, `<yyyymmdd>-<hhmmss>-<pid>` (UTC), for the patterns that read one. */
export const RUN_ID_SHAPE = String.raw`\d{8}-\d{6}-\d+`;

const RUN_IDS = new RegExp(String.raw`\b${RUN_ID_SHAPE}\b`, 'g');

/** `text` with each whole run id blanked: its date part alone would read as an abbreviated commit id (T8108). */
export function withoutRunIds(text: string): string {
  return text.replace(RUN_IDS, ' ');
}
