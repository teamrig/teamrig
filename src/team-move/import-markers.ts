import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import type { Files } from '../core/files.ts';
import { pointerTeam, TEAM_POINTER } from '../core/team.ts';
import type { TokenValue } from './import-plan.ts';
import type { NamedProject } from './project-names.ts';

/**
 * The team pointers a team import writes (T6842): each project folder the owner mapped with `--map project:<name>=<dir>`
 * gets the `.teamrig.json` that ties it to the team whose config names it, as the old machine's had, so `open` finds
 * the team there. The import never writes over a pointer: one tying the folder to the same team stays as it is, and
 * one naming another team, or none it can read, stays too, with a warning that names it.
 */

const PROJECT_TOKEN = 'project:';

/** What the import does about one mapped project's pointer. */
export type MarkerStep =
  | { readonly kind: 'write'; readonly project: string; readonly team: string; readonly path: string; readonly text: string }
  | { readonly kind: 'keep'; readonly project: string; readonly team: string; readonly path: string }
  | { readonly kind: 'warn'; readonly project: string; readonly team: string; readonly path: string; readonly reason: string };

/** The pointer step of each project a `--map` placed, by the folder and team the imported configs name for it. */
export async function planMarkers(files: Files, tokens: readonly TokenValue[], projects: ReadonlyMap<string, NamedProject>): Promise<MarkerStep[]> {
  const steps: MarkerStep[] = [];
  for (const token of tokens) {
    const name = token.from === 'map' && token.name.startsWith(PROJECT_TOKEN) ? token.name.slice(PROJECT_TOKEN.length) : undefined;
    const project = name === undefined ? undefined : projects.get(name);
    // A mapped project no imported config names as a repo has no team to tie it to.
    if (name !== undefined && project !== undefined) {
      steps.push(await markerStep(files, name, project));
    }
  }
  return steps;
}

async function markerStep(files: Files, name: string, { folder, team }: NamedProject): Promise<MarkerStep> {
  const path = join(folder, TEAM_POINTER);
  // The nearest pointer at or above the folder is the one `open` would read there.
  const found = await pointerTeam(files, [folder]);
  switch (found.kind) {
    case 'none':
      return { kind: 'write', project: name, team, path, text: formatConfig({ team }) };
    case 'broken':
      return { kind: 'warn', project: name, team, path: found.from, reason: `${found.problem}; the import leaves it: fix or remove it, so open finds team ${team} in ${folder}` };
    case 'team':
      return found.team === team
        ? { kind: 'keep', project: name, team, path: found.from }
        : {
            kind: 'warn',
            project: name,
            team,
            path: found.from,
            reason: `ties ${folder} to team ${found.team}, not ${team}; the import never writes over it: if the folder is ${team}'s, remove it and write {"team": "${team}"} at ${path}`,
          };
  }
}

/**
 * Writes each planned pointer that is still missing, and returns what became of each: written, or a warning for one
 * that appeared since the plan, which stays as it is.
 */
export async function applyMarkers(files: Files, steps: readonly MarkerStep[]): Promise<MarkerStep[]> {
  const applied: MarkerStep[] = [];
  for (const step of steps) {
    if (step.kind !== 'write') {
      continue;
    }
    const written = await files.createExclusive(step.path, step.text);
    applied.push(written ? step : { kind: 'warn', project: step.project, team: step.team, path: step.path, reason: 'appeared while the import ran; the import never writes over it' });
  }
  return applied;
}

/** One line per mapped project's pointer: what the plan writes, or `written` the run wrote, kept, or warns about. */
export function markerLines(steps: readonly MarkerStep[], written = false): string[] {
  return steps.map((step) => {
    switch (step.kind) {
      case 'write':
        return written ? `WROTE ${step.path}: ties project ${step.project} to team ${step.team}` : `MARKER ${step.path}: writes {"team": "${step.team}"} for project ${step.project}`;
      case 'keep':
        return `MARKER ${step.path}: ties project ${step.project} to team ${step.team} already, kept`;
      case 'warn':
        return `WARN ${step.path} ${step.reason}`;
    }
  });
}
