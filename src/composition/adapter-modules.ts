type Modules = Readonly<Record<string, () => Promise<unknown>>>;

/** Each side's folder as the adapter tables name it (adapters.ts), beside its modules, a table read only when that side is asked for. */
const SIDES: ReadonlyMap<string, () => Promise<Modules>> = new Map([
  ['../adapters/hosts/', async () => (await import('../adapters/hosts/modules.ts')).HOST_MODULES],
  ['../adapters/connectors/', async () => (await import('../adapters/connectors/modules.ts')).CONNECTOR_MODULES],
  ['../adapters/terminals/', async () => (await import('../adapters/terminals/modules.ts')).TERMINAL_MODULES],
]);

/** The specifiers {@link importAdapterModule} loads, relative to this folder. */
export async function adapterModuleSpecifiers(): Promise<readonly string[]> {
  const sides = await Promise.all([...SIDES].map(async ([folder, modules]) => Object.keys(await modules()).map((path) => `${folder}${path}`)));
  return sides.flat();
}

/** Loads the adapter module a specifier names, relative to this folder; one no table lists rejects, as an absent file does. */
export async function importAdapterModule(specifier: string): Promise<unknown> {
  for (const [folder, modulesOf] of SIDES) {
    if (specifier.startsWith(folder)) {
      const modules = await modulesOf();
      const path = specifier.slice(folder.length);
      const load = Object.hasOwn(modules, path) ? modules[path] : undefined;
      if (load !== undefined) {
        return load();
      }
    }
  }
  throw new Error(`Cannot find module ${specifier}: no modules.ts of the adapters lists it`);
}
