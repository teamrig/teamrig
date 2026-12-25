/**
 * The skills folder of a host that loads no plugin's skills: teamrig's skills are copied into a folder of the
 * person's that the host reads in every project, one teamrig alone writes. The core reads, copies and backs up the
 * files; this port only says where the folder is, which marker files the host needs beside it, and what the person
 * does after a write.
 */
export interface HostPluginSkills {
  /** The host's short name, in its backups' names; `setup skills --host` takes it beside the adapter id. */
  readonly host: string;
  /**
   * The folder teamrig's skills go in for the person whose home folder is `userHome`, each skill below it as the
   * plugin ships it (`<folder>/<skill>/SKILL.md`). It holds teamrig's files only: a copy replaces all it holds.
   */
  folder(userHome: string): string;
  /**
   * Files outside the folder the host needs before it reads the skills in it, such as the manifest that makes a
   * folder of the host's own plugins one plugin, each with the exact text teamrig keeps in it. The core writes a
   * missing or different one with the skills and never moves it aside. None when left out.
   */
  markers?(userHome: string): readonly HostSkillsMarker[];
  /** What the person must do after a write before the host reads the new skills, one line each. */
  readonly afterWrite: readonly string[];
}

/** A file teamrig keeps beside a host's skills folder, at `path`, holding `text`. */
export interface HostSkillsMarker {
  readonly path: string;
  readonly text: string;
}
