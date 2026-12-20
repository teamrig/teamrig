import type { Env } from '../../core/home.ts';

/**
 * The oldest version of a host teamrig runs on, and how a run reads the running one, so the requirements check names
 * a host too old for teamrig with the host's own update step.
 */
export interface HostVersion {
  /** The oldest version teamrig runs on, as `2.1.139`. */
  readonly minimum: string;
  /** The running host's version, from the variables it sets for the processes it starts; undefined when they name none. */
  running(env: Env): string | undefined;
}

/**
 * The steps a host's person types, named in teamrig's notices: in a session (load a newly installed plugin, end the
 * session, run a plugin's command) and in a terminal (reopen a session, update a plugin, update the host). The core
 * words the notice; the port gives only the step, so a notice tells each host's person what to type there.
 */
export interface HostSteps {
  /** What a person types in a session to load the plugin versions installed since it started. */
  readonly reloadPlugins: string;
  /** What a person types in a session to end it. */
  readonly exit: string;
  /** What a person types in a session to run the plugin's command `name`, before its arguments. */
  pluginCommand(name: string): string;
  /** The terminal command that reopens the host's session `id` with its history. */
  resume(id: string): string;
  /**
   * The terminal command that updates `plugin`. A host that installs plugins from a marketplace names `marketplace`,
   * the one it came from; a host with none names its own update route and leaves `marketplace` out.
   */
  updatePlugin(plugin: string, marketplace: string): string;
  /** The terminal command that updates the host itself. */
  readonly updateHost: string;
  /**
   * The host's oldest version teamrig runs on, which {@link updateHost} moves past: left out while no floor is known or
   * the host tells no running version, and the requirements check then skips the host.
   */
  readonly version?: HostVersion;
  /**
   * What a person does by hand, once, after `plugin` is installed, before the host's sessions run it: sign in, trust
   * the plugin's hooks or a project folder. Each step is one line, in order; left out when the host asks nothing.
   */
  byHand?(plugin: string): readonly string[];
}
