/** Windows' own switch: while a process has it, whatever its value, a bare program name is looked up on PATH only. */
const PATH_ONLY_VAR = 'NoDefaultCurrentDirectoryInExePath';

/**
 * Makes every program this process starts by a bare name (`git`, `powershell.exe`) come from PATH, never from the
 * folder it is started in (T5233). Windows looks in that folder first, and teamrig's is often a repository. Node.js's
 * libuv asks Windows about the process's own environment, not the child's, so each entry script calls this on its main
 * thread before it starts anything; a worker's `process.env` is a copy Windows never sees. Children inherit it, as they
 * do from `teamrig.cmd`, which sets it too. Other systems never look in the current folder, so nothing changes there.
 */
export function lookUpProgramsOnPathOnly(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): void {
  if (platform === 'win32') {
    env[PATH_ONLY_VAR] ??= '1';
  }
}
