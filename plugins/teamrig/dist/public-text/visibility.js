/**
 * Whether a repository is public, for the public-text check (#3599 slice 1). It never fails open: only a "private"
 * answer from the host counts as private, and it is kept an hour at most; no key, an error, a timeout or being offline
 * counts as public. The host's lookup (composition/repo-visibility.ts) uses the key the team saved, never a prompt,
 * and waits well under the hook's own limit.
 */
/** How long a "private" answer is kept: a repository made public within the hour is seen within the hour. */
export const PRIVATE_KEEP_MS = 3_600_000;
/** How long the lookup waits for the host: the guard's hook runs within 15 s, with other guards beside it. */
export const LOOKUP_TIMEOUT_MS = 2_000;
/**
 * How long one line's lookups may take together: they run at once, so this is one lookup's wait plus the cache read,
 * however many writes the line holds.
 */
export const LINE_LOOKUP_MS = 2_500;
/**
 * Whether `repo` is public: a kept "private" answer still in its hour, else the host's answer. A kept time more than
 * an hour ahead is no answer the check wrote, so it is not trusted.
 */
export async function repoVisibility(repo, deps) {
    const key = repo.toLowerCase();
    const now = deps.now();
    let kept = {};
    try {
        kept = await deps.cache.read();
    }
    catch {
        kept = {};
    }
    const until = kept[key];
    if (typeof until === 'number' && until > now && until - now <= PRIVATE_KEEP_MS) {
        return 'private';
    }
    let answer;
    try {
        answer = await deps.lookup(key);
    }
    catch {
        answer = 'unknown';
    }
    if (answer !== 'private') {
        return 'public';
    }
    const fresh = Object.fromEntries(Object.entries(kept).filter(([, time]) => typeof time === 'number' && time > now));
    try {
        await deps.cache.write({ ...fresh, [key]: now + PRIVATE_KEEP_MS });
    }
    catch {
        // A cache that cannot be written only means the next call asks the host again.
    }
    return 'private';
}
