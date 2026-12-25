import type { LicensesConfig } from '../config/types.ts';
import { errorMessage } from '../core/guards.ts';
import type { Clock } from '../core/lock.ts';
import type { InstallTarget } from './installs.ts';
import { packageLicenseProblem, type HeldLicenses, type LicenseProblem } from './licenses.ts';
import type { PackageDoc, PackageRegistry } from './registry.ts';

/**
 * Vets the packages an install names against the registry: each exact version, or the version its dist-tag points
 * at, must be published at least `cooldownDays` ago, under a license the team allows, and have no known advisory. A registry that cannot be asked in
 * time vouches for nothing, so the install is not vetted.
 */

const DAY_MS = 86_400_000;

type RegistryTarget = Extract<InstallTarget, { readonly kind: 'registry' }>;

export interface VetPorts {
  readonly registry: PackageRegistry;
  readonly clock: Clock;
}

export interface VetLimits {
  readonly cooldownDays: number;
  /** The whole vet's time, every request together. */
  readonly timeoutMs: number;
  /** The team's changes to the licenses a package may have. */
  readonly licenses: LicensesConfig;
  /** What the project already uses, whose license is not judged again. */
  readonly held: HeldLicenses;
}

/** A package that is not vetted. */
export interface Unvetted {
  /** The package and why, as a refusal shows it. */
  readonly line: string;
  /** What would answer it: another version, or the team's word on its license, by the license's kind of problem. */
  readonly answer: 'version' | LicenseProblem['kind'];
}

function byVersion(line: string): Unvetted {
  return { line, answer: 'version' };
}

/** The version a target installs with its publish time, or why it has none. */
type Resolution = { readonly kind: 'version'; readonly version: string; readonly publishedAt: number | undefined } | { readonly kind: 'problem'; readonly why: string };

function resolutionOf(target: RegistryTarget, doc: PackageDoc | undefined): Resolution {
  if (doc === undefined) {
    return { kind: 'problem', why: 'not on the registry' };
  }
  const { wanted } = target;
  const version = wanted.kind === 'version' ? wanted.version : doc.distTags.get(wanted.tag);
  if (version === undefined) {
    return { kind: 'problem', why: `${target.name} has no "${wanted.kind === 'tag' ? wanted.tag : ''}" tag` };
  }
  return { kind: 'version', version, publishedAt: doc.published.get(version) };
}

function daysText(days: number): string {
  return `${days} day${days === 1 ? '' : 's'}`;
}

/** Why each target the registry is asked about is not vetted: not there, too young, under a license the team does not allow, or with an advisory. */
async function registryProblems(targets: readonly RegistryTarget[], ports: VetPorts, limits: VetLimits, signal: AbortSignal): Promise<Unvetted[]> {
  const { cooldownDays, licenses, held } = limits;
  const names = [...new Set(targets.map((target) => target.name))];
  const docs = new Map(await Promise.all(names.map(async (name): Promise<[string, PackageDoc | undefined]> => [name, await ports.registry.packageDoc(name, signal)])));
  const now = ports.clock.now();
  const problems: Unvetted[] = [];
  const versions = new Map<string, Set<string>>();
  for (const target of targets) {
    const resolution = resolutionOf(target, docs.get(target.name));
    if (resolution.kind === 'problem') {
      problems.push(byVersion(`${target.spec}: ${resolution.why}`));
      continue;
    }
    const { version, publishedAt } = resolution;
    const shown = `${target.name}@${version}`;
    if (publishedAt === undefined) {
      problems.push(byVersion(`${shown}: not a published version`));
      continue;
    }
    if (now - publishedAt < cooldownDays * DAY_MS) {
      const age = daysText(Math.max(0, Math.floor((now - publishedAt) / DAY_MS)));
      problems.push(byVersion(`${shown}: published ${age} ago (${new Date(publishedAt).toISOString().slice(0, 10)}), inside the ${cooldownDays}-day cooldown`));
    }
    const license = packageLicenseProblem({ name: target.name, version, license: docs.get(target.name)?.licenses.get(version) }, licenses, held);
    if (license !== undefined) {
      problems.push({ line: `${shown}: ${license.why}`, answer: license.kind });
    }
    versions.set(target.name, (versions.get(target.name) ?? new Set<string>()).add(version));
  }
  if (versions.size > 0) {
    const asked = new Map([...versions].map(([name, set]): [string, string[]] => [name, [...set]]));
    for (const advisory of await ports.registry.advisories(asked, signal)) {
      const link = advisory.url === '' ? '' : ` (${advisory.url})`;
      problems.push(byVersion(`${advisory.name}@${(asked.get(advisory.name) ?? []).join(', ')}: a ${advisory.severity} advisory, ${advisory.title}${link}`));
    }
  }
  return problems;
}

/**
 * Runs `work` with a signal that aborts after `timeoutMs`. Its timer holds the process open, unlike
 * `AbortSignal.timeout`'s, so the deadline fires even while nothing else is pending, and it is cleared once `work` ends.
 */
async function withDeadline<T>(timeoutMs: number, work: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error(`no answer within ${timeoutMs / 1000} s`)), timeoutMs);
  try {
    return await work(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

/** Each target that is not vetted, with why; empty when the registry vouches for every one. */
export async function unvettedOf(targets: readonly InstallTarget[], ports: VetPorts, limits: VetLimits): Promise<Unvetted[]> {
  const lines = targets.flatMap((target) => (target.kind === 'unvetted' ? [byVersion(`${target.spec}: ${target.why}`)] : []));
  const asks = targets.filter((target): target is RegistryTarget => target.kind === 'registry');
  if (asks.length === 0) {
    return lines;
  }
  try {
    return [...lines, ...(await withDeadline(limits.timeoutMs, (signal) => registryProblems(asks, ports, limits, signal)))];
  } catch (error) {
    const names = [...new Set(asks.map((target) => target.name))].join(', ');
    return [...lines, byVersion(`${names}: the registry could not be asked (${errorMessage(error)}), so nothing vouches for it`)];
  }
}
