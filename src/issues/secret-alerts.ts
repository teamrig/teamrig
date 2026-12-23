/**
 * One open secret-scanning alert of a repository (T7083): its number and the page that shows it. Never the secret the
 * host found, nor its type: a task or inbox line that held either would spread the leak it reports.
 */
export interface OpenSecretAlert {
  readonly number: number;
  readonly url: string;
}

/**
 * The open secret-scanning alerts of a repository, lowest number first; blind when the host would not show them to
 * the caller (the token lacks the right, or scanning is off), with one plain line saying which and the fix; or the
 * read failed for another reason.
 */
export type HostSecretAlerts =
  | { readonly kind: 'read'; readonly alerts: readonly OpenSecretAlert[] }
  | { readonly kind: 'blind'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** A repository's secret-scanning alerts, read only: a port of its own, as few trackers keep them (T7083). */
export interface SecretAlerts {
  /** The open secret-scanning alerts of `repo`. */
  openSecretAlerts(repo: string): Promise<HostSecretAlerts>;
}
