/** What the call would print, or the shape of the secret its line or its written text holds, as the refusal names it. */
export function describeFinding(finding) {
    switch (finding.kind) {
        case 'literal':
        case 'written':
            return finding.description;
        case 'credential':
        case 'store-write':
            return finding.via;
        case 'file':
            return `the content of ${finding.path}`;
        case 'glob':
            // T2799: a search of a folder by path passes, while the same folder as `dir/**` is refused; the reason says why.
            return (`the content of any secret file the Grep glob ${finding.glob} picks (a glob overrides ripgrep's skips, so it ` +
                'reads gitignored and hidden files such as .env too; name only the kinds searched, such as dir/**/*.ts)');
        case 'environment':
            return 'the whole environment';
        case 'variable':
            return `the value of $${finding.name}`;
        case 'kube-secret':
            return "a Kubernetes secret's data";
        case 'command':
            return `the secrets in this ${finding.program} command's output`;
    }
}
/**
 * The word or path in the call a finding hinges on, for the security reviewer's triage line: the file, glob, variable,
 * program or credential route. A shape found in the line or the written text names nothing, as its only word is the
 * secret itself; the whole environment and a Kubernetes secret hinge on no one word.
 */
export function reachedOf(finding) {
    switch (finding.kind) {
        case 'credential':
        case 'store-write':
            return finding.via;
        case 'file':
            return finding.path;
        case 'glob':
            return finding.glob;
        case 'variable':
            return `$${finding.name}`;
        case 'command':
            return finding.program;
        case 'environment':
        case 'kube-secret':
        case 'literal':
        case 'written':
            return undefined;
    }
}
/** `findings` without repeats, in order. */
export function uniqueFindings(findings) {
    const seen = new Set();
    return findings.filter((finding) => {
        const key = describeFinding(finding);
        if (seen.has(key)) {
            return false;
        }
        seen.add(key);
        return true;
    });
}
