/**
 * The writes that make `change` true on each of `advisories` (T7373). A host's edit replaces each list whole, so
 * every write carries every other user and every team as read; the login is matched case aside, as the host's logins
 * are, and an advisory that already has the change is left out, so a rerun writes nothing twice.
 */
export function planCollaborators(advisories, change) {
    const writes = [];
    const unchanged = [];
    const wanted = change.login.toLowerCase();
    for (const advisory of advisories) {
        const { users, teams } = advisory.collaborators;
        const listed = users.some((user) => user.toLowerCase() === wanted);
        if (listed === (change.kind === 'add')) {
            unchanged.push(advisory);
            continue;
        }
        const next = change.kind === 'add' ? [...users, change.login] : users.filter((user) => user.toLowerCase() !== wanted);
        writes.push({ advisory, collaborators: { users: next, teams: [...teams] } });
    }
    return { writes, unchanged };
}
