/**
 * The environment a hook run in a resident teamrig reads (T7567): the variables its client sent, as a copy of its
 * own. On Windows a name is read case-blind, as `process.env` reads it there: the client sent `Path` and a run reads
 * `PATH`. A run that sets or deletes a variable changes its own copy alone, the name matched the same way.
 */
export function callerEnv(sent: Readonly<Record<string, string>>, platform: NodeJS.Platform): NodeJS.ProcessEnv {
  const own: NodeJS.ProcessEnv = { ...sent };
  if (platform !== 'win32') {
    return own;
  }
  const keyOf = (target: NodeJS.ProcessEnv, name: string): string => {
    const upper = name.toUpperCase();
    return Object.keys(target).find((key) => key.toUpperCase() === upper) ?? name;
  };
  return new Proxy(own, {
    get: (target, name) => (typeof name === 'string' ? target[keyOf(target, name)] : undefined),
    has: (target, name) => typeof name === 'string' && Object.hasOwn(target, keyOf(target, name)),
    set: (target, name, value) => {
      if (typeof name !== 'string') {
        return false;
      }
      target[keyOf(target, name)] = String(value);
      return true;
    },
    deleteProperty: (target, name) => typeof name !== 'string' || delete target[keyOf(target, name)],
    getOwnPropertyDescriptor: (target, name) => (typeof name === 'string' ? Object.getOwnPropertyDescriptor(target, keyOf(target, name)) : undefined),
  });
}
