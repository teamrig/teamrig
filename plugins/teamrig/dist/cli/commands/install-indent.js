/** Runs `step` with its lines indented under its `teamrig install` step's line. */
export function indentedRun(runtime, step) {
    const { out } = runtime;
    return step({ ...runtime, out: { stdout: (line) => out.stdout(`  ${line}`), stderr: (line) => out.stderr(line) } });
}
