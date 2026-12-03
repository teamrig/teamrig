import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { KIT_NAME } from '../core/home.ts';
import type { SkillCatalog } from '../register/register.ts';
import { isSkillScript, type SkillScript } from './grants.ts';
import type { SkillFile } from './lint.ts';

export const SKILL_FILE = 'SKILL.md';

/** A skill folder name; anything else (a path, `..`) is never looked up. */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The skills folder: a skill is `<dir>/<name>/SKILL.md`; a folder without one (e.g. a sync cache) is not a skill. */
export class SkillDir implements SkillCatalog {
  private readonly files: Files;
  private readonly dir: string;

  constructor(files: Files, dir: string) {
    this.files = files;
    this.dir = dir;
  }

  async exists(name: string): Promise<boolean> {
    return SKILL_NAME.test(name) && (await this.files.read(this.pathOf(name))) !== undefined;
  }

  async readAll(): Promise<SkillFile[]> {
    const skills: SkillFile[] = [];
    for (const name of (await this.files.list(this.dir)).sort()) {
      const text = SKILL_NAME.test(name) ? await this.files.read(this.pathOf(name)) : undefined;
      if (text !== undefined) {
        skills.push({ name, text, scripts: await this.scriptsOf(name) });
      }
    }
    return skills;
  }

  /** The script files at the top of the skill's folder, in name order, without their specs; a subfolder (node_modules) is not read. */
  private async scriptsOf(name: string): Promise<SkillScript[]> {
    const folder = join(this.dir, name).replaceAll('\\', '/');
    const scripts: SkillScript[] = [];
    for (const file of (await this.files.list(folder)).filter(isSkillScript).sort()) {
      const text = await this.files.read(`${folder}/${file}`);
      if (text !== undefined) {
        scripts.push({ name: file, text });
      }
    }
    return scripts;
  }

  pathOf(name: string): string {
    return join(this.dir, name, SKILL_FILE).replaceAll('\\', '/');
  }
}

/** How a status change names a skill of the plugin's own folder: `teamrig:write-issue`, as the host lists it. */
const PLUGIN_SKILL_PREFIX = `${KIT_NAME}:`;

/**
 * The skills a status change may cite (#1290): those of each folder in order (the team's, the project's), and the
 * plugin's own, by its bare name or `teamrig:<name>`. A name found in none is refused, as is a `teamrig:` name with
 * no plugin folder to look in (a run from the source tree).
 */
export class SkillFolders implements SkillCatalog {
  private readonly folders: readonly SkillCatalog[];
  private readonly plugin: SkillCatalog | undefined;

  constructor(folders: readonly SkillCatalog[], plugin: SkillCatalog | undefined) {
    this.folders = folders;
    this.plugin = plugin;
  }

  async exists(name: string): Promise<boolean> {
    if (name.startsWith(PLUGIN_SKILL_PREFIX)) {
      return this.plugin !== undefined && (await this.plugin.exists(name.slice(PLUGIN_SKILL_PREFIX.length)));
    }
    for (const folder of this.plugin === undefined ? this.folders : [...this.folders, this.plugin]) {
      if (await folder.exists(name)) {
        return true;
      }
    }
    return false;
  }
}
