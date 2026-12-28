/** Node's own SQLite module, as {@link loadSqlite} gives it. */
export type Sqlite = typeof import('node:sqlite');

/** How the one warning dropped here starts: Node says it when `node:sqlite` first loads. */
const SQLITE_WARNING = 'SQLite is an experimental feature';

/**
 * Loads `node:sqlite` when asked, never as a file is imported: only recall needs it, and every other command would pay
 * for it at its start. Node 22 writes an experimental warning as the module loads, which would end up in a command's
 * or a hook's output, so that one warning is dropped while it loads; every other warning goes on as before.
 *
 * The load is one synchronous call, unlike `import()`, so no other code runs while the warning is held back, two
 * callers cannot restore each other's version, and the process is as it was once this returns or throws.
 */
export function loadSqlite(): Sqlite {
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning: string | Error, ...rest: unknown[]): void => {
    if (typeof warning === 'string' && warning.startsWith(SQLITE_WARNING) && rest[0] === 'ExperimentalWarning') {
      return;
    }
    Reflect.apply(emitWarning, process, [warning, ...rest]);
  };
  try {
    return process.getBuiltinModule('node:sqlite');
  } finally {
    process.emitWarning = emitWarning;
  }
}
