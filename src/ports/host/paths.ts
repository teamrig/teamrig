/**
 * Where the host keeps its files on a machine. The core asks here for a place and joins no folder or file name of
 * the host's own, so a host that keeps them elsewhere, or under other names, changes only its adapter. A place that
 * stands for many folders is one pattern, in which `*` is one folder name.
 */

/**
 * One settings file the host reads in a folder: a `shared` one is committed with the folder's repository, a `local`
 * one is the person's own there.
 */
export interface FolderSettings {
  readonly path: string;
  readonly kind: 'shared' | 'local';
}

/**
 * A place that answers `string | undefined` is undefined where teamrig has not verified the host's own: a guess could
 * point a write or a guard at a folder the host never reads, so each caller says what it does without one.
 */
export interface HostPaths {
  /** The host's own folder for the person whose home folder is `userHome`: its settings, plugins and session files. */
  home(userHome: string): string;
  /** The settings file the host reads for that person in every project. */
  userSettings(userHome: string): string;
  /** The settings files the host reads in `folder`, a project's folder or one of its worktrees, in the order it reads them. */
  folderSettings(folder: string): readonly FolderSettings[];
  /** The folder the host makes its own worktrees of the project in `project` in. */
  worktrees(project: string): string | undefined;
  /**
   * For a path at or below one of the host's own worktrees of a project, the same place in that project's folder: such
   * a worktree is a temporary copy of the project. Undefined for any other path.
   */
  worktreeRepo(path: string): string | undefined;
  /** The instruction file the host loads for that person in every project. */
  userInstructions(userHome: string): string;
  /**
   * The instruction files the host loads from `folder`, in the order it reads them: it reads a project's folder and
   * each folder above it at a session's start, and a folder below it once the session works there.
   */
  folderInstructions(folder: string): readonly string[];
  /** The folder the host loads that person's own rule files from, in every project. */
  userRules(userHome: string): string;
  /** The folder the host loads the rule files of the project in `project` from. */
  projectRules(project: string): string;
  /** The folder the host loads that person's own skills from, in every project. */
  skills(userHome: string): string;
  /** The folder the host loads the skills of the project in `project` from. */
  projectSkills(project: string): string;
  /**
   * The skill whose folder holds the file at `path`, in any project's skill folder or the person's own, from forward or
   * back slashes: its folder name, undefined for a file in no skill folder. A host that leaves this out has no skill
   * edit counted, in the skills scorecard or the send-back of a lost skill edit.
   */
  skillOf?(path: string): string | undefined;
  /** The folder the host loads that person's own agent types from, in every project. */
  userAgents(userHome: string): string | undefined;
  /** The folder the host loads the agent types of the project in `project` from. */
  projectAgents(project: string): string;
  /**
   * The other files and folders the host loads for that person in every project, which no other place here names
   * (such as its commands): a setup backup keeps them. Empty where teamrig has verified none.
   */
  userSetupExtras(userHome: string): readonly string[];
  /** The other files and folders the host loads for the project in `project`, which no other place here names. */
  projectSetupExtras(project: string): readonly string[];
  /** The folder the host keeps that person's memory of the project in `project` in. */
  memoryFolder(userHome: string, project: string): string | undefined;
  /** The index of that memory: the one file of it the host loads into every session of the project. */
  memoryIndex(userHome: string, project: string): string | undefined;
  /** The memory folders the host keeps for that person, one per project, as one pattern. */
  memoryFolders(userHome: string): string | undefined;
  /** The scratchpad folders of every session, on a machine whose temporary folder is `systemTemp`, as one pattern. */
  scratchpads(systemTemp: string): string | undefined;
  /** The scratchpad folder the host gives the session whose transcript is the file `transcript`, on that machine. */
  scratchpadOf(transcript: string, systemTemp: string): string | undefined;
  /** The file the host keeps the plan of the session it named `slug` in. */
  planFile(userHome: string, slug: string): string | undefined;
  /** The folder of the snapshots the host takes of that person's shell and sources before each shell call. */
  shellSnapshots(userHome: string): string | undefined;
  /** The folder the host keeps that person's session transcripts in, one folder per project below it. */
  transcriptsFolder(userHome: string): string | undefined;
  /** The folder the host keeps that person's installed plugins and their marketplaces in. */
  pluginsFolder(userHome: string): string | undefined;
  /**
   * The file the host keeps that person's login in, which a new login or token refresh rewrites: a caller only stats
   * it. Undefined where the host keeps the login in no file of its own.
   */
  loginFile(userHome: string): string | undefined;
}
