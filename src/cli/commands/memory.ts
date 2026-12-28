import { join } from 'node:path';
import type { KitConfig } from '../../config/types.ts';
import { KIT_NAME } from '../../core/home.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { formatUtcDay, MS_PER_DAY } from '../../core/time.ts';
import { instructionPaths, listingLine, skillFolders } from '../../doctor/context-files.ts';
import { auditMemory, type MemoryFile } from '../../memory/audit.ts';
import { countMemoryReads, MEMORY_SCAN_MAX_BYTES } from '../../memory/reads.ts';
import { memoryPlan, memoryReportLines } from '../../memory/report.ts';
import type { HostPaths } from '../../ports/host/index.ts';
import { coreRuleTexts } from '../../rules/pack.ts';
import { RULE_HASH_CLOCK } from '../../rules/verdicts.ts';
import { SkillDir } from '../../skills/store.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { pathsIfKnown, sessionTranscriptsOf, toolCallOf, transcriptsOf } from '../host.ts';
import { openTeamKit, projectFolder, requireConfig, type Kit } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { readTeamRules } from '../team-rules.ts';
import { loadTree } from '../tree.ts';
import { CONFIG_LIMITS } from '../../config/limits.ts';

/** What a host whose memory folder teamrig cannot read prints: nothing to audit there is no failure. */
export const NO_MEMORY = 'memory: this host keeps no memory teamrig can read, so there is nothing to audit';

/**
 * `memory audit [--days N] [--json]`: the files of the host's memory folder for this project that no transcript read
 * in N days, that repeat a loaded rule or skill line, that name one task or are past their end date, that hold steps
 * read often, or that no index line links; the orphan index lines; and the index's size against its budget. It only
 * reads. `--json` prints the same as a plan `memory prune` reads back.
 */
export async function memoryAudit(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const days = daysFlag(args.flags.get('days')) ?? config.memory.auditDays;
  const paths = pathsIfKnown(runtime);
  const project = await projectFolder(runtime, config);
  const folder = paths?.memoryFolder(runtime.userHome, project);
  const indexPath = paths?.memoryIndex(runtime.userHome, project);
  if (paths === undefined || folder === undefined || indexPath === undefined) {
    runtime.out.stdout(NO_MEMORY);
    return EXIT.ok;
  }
  const files = await memoryFiles(runtime, folder, indexPath);
  const now = runtime.clock.now();
  const reads = await countMemoryReads(
    { source: runtime.transcripts, reader: transcriptsOf(runtime), toolCall: toolCallOf(runtime), sessions: sessionTranscriptsOf(runtime) },
    { folder, files: files.map((file) => file.name), since: now - days * MS_PER_DAY, maxBytes: MEMORY_SCAN_MAX_BYTES, platform: runtime.platform },
  );
  const report = auditMemory({
    files,
    index: await runtime.files.read(indexPath),
    reads: reads.counts,
    loaded: await loadedLines(runtime, kit, config, paths, project),
    today: formatUtcDay(new Date(now)),
    procedureReads: config.memory.procedureReads,
    indexBudget: config.contextFiles.maxMemoryIndexChars,
  });
  const context = { folder, days, generatedAt: new Date(now).toISOString(), bytesRead: reads.bytesRead, capped: reads.capped };
  const plan = memoryPlan(report, context, new SecretScanner(config.register.secretPatterns));
  if (args.switches.has('json')) {
    runtime.out.stdout(JSON.stringify(plan, null, 2));
  } else {
    for (const line of memoryReportLines(plan)) {
      runtime.out.stdout(line);
    }
  }
  return EXIT.ok;
}

/** `--days`, a whole number within the config key's bounds; undefined when not given. */
function daysFlag(text: string | undefined): number | undefined {
  if (text === undefined) {
    return undefined;
  }
  const { min, max } = CONFIG_LIMITS.memoryAuditDays;
  const days = /^\d+$/.test(text.trim()) ? Number(text.trim()) : Number.NaN;
  if (!Number.isInteger(days) || days < min || days > max) {
    throw new UsageError(`--days "${text}" is not a whole number of days from ${min} to ${max}`);
  }
  return days;
}

/** The plain `.md` files of the memory folder, the index left out: a link or a folder is not a memory file. */
async function memoryFiles(runtime: CliRuntime, folder: string, indexPath: string): Promise<MemoryFile[]> {
  const files: MemoryFile[] = [];
  for (const name of await runtime.files.list(folder)) {
    const path = join(folder, name);
    if (!name.endsWith('.md') || path === indexPath || !(await runtime.files.isPlainFile(path))) {
      continue;
    }
    const text = await runtime.files.read(path);
    if (text !== undefined) {
      files.push({ name, text, size: (await runtime.files.size(path)) ?? text.length, modifiedAt: (await runtime.files.modifiedAt(path)) ?? 0 });
    }
  }
  return files;
}

/** The lines every session already loads: the core rules, the team rules, the instruction files and the skill listing. */
async function loadedLines(runtime: CliRuntime, kit: Kit, config: KitConfig, paths: HostPaths, project: string): Promise<string[]> {
  const core = Object.values(coreRuleTexts(config, KIT_NAME, runtime.platform, RULE_HASH_CLOCK));
  const team = (await readTeamRules(runtime, kit, await loadTree(runtime))).map((rules) => rules.text);
  const instructions = await Promise.all(instructionPaths(paths, runtime.userHome, project).map((path) => runtime.files.read(path)));
  const skills = (await Promise.all(skillFolders(paths, kit.paths.skills, project).map((folder) => new SkillDir(runtime.files, folder).readAll()))).flat();
  const texts = [...core, ...team, ...instructions.flatMap((text) => (text === undefined ? [] : [text])), ...skills.map((skill) => listingLine(skill.name, skill.text))];
  return texts.flatMap((text) => text.split('\n'));
}
