import type { HostModels } from '../../../plugin-api/index.ts';

/** Leaves the model to Antigravity CLI: a launch passes no `--model` for it, so agy runs the model it saved last. */
const DEFAULT_NAME = 'default';

/** agy has no model aliases of its own (`--model` and `/model` take a model's name), so the default name is the only one. */
const ALIASES = [DEFAULT_NAME] as const;

/**
 * A model name as agy's `--model` takes one: a base name (`gemini-4-hydrogen`), a name with its effort
 * (`gemini-4-hydrogen-xhigh`) or another provider's that agy lists (`claude-sonnet-5-5-medium`). No space and no shell
 * character, so no name reads as two words.
 */
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;
const MODEL_ID_MAX_LENGTH = 100;

/** Google's models, the ones agy names `gemini-…`; any other is a model agy routes to another provider. */
const GEMINI_MODEL = /^gemini-/;

/**
 * The effort suffixes agy's model names carry (`agy models` lists `gemini-4-hydrogen-xhigh`); agy 1.5.21 takes a base
 * name without one, so a suffix does not change which model runs.
 */
const EFFORT_SUFFIX = /-(?:extra-low|low|medium|high|xhigh|max)$/;

/** Lowercase, without a provider prefix (`google/`) or an effort suffix: neither changes the model. */
function bare(model: string): string {
  return model.toLowerCase().replace(/^.*\//, '').replace(EFFORT_SUFFIX, '');
}

/**
 * A model is another only when both are Gemini names that differ. A model of another provider, wanted or running, is
 * never called wrong: the person may have picked it in agy on purpose.
 */
function isOtherModel(wanted: string, running: string): boolean {
  const want = bare(wanted);
  const run = bare(running);
  if (want === DEFAULT_NAME || !GEMINI_MODEL.test(want) || !GEMINI_MODEL.test(run)) {
    return false;
  }
  return want !== run;
}

/**
 * Antigravity CLI's models (`agy models` on agy 1.5.21, 2026-12-02). The lead starts on Gemini 4 Hydrogen, the model
 * agy lists, at xhigh effort, since it plans, splits and judges the whole team's work. agy's `--effort` and `/effort`
 * take teamrig's own scale (low to max) unchanged. agy reads no variable that overrides a session's model or effort.
 */
export const hostModels: HostModels = {
  routingOverrides: [],
  defaultName: DEFAULT_NAME,
  aliases: ALIASES,
  problemOf: (model) =>
    ALIASES.some((alias) => alias === model) || (model.length <= MODEL_ID_MAX_LENGTH && MODEL_ID_PATTERN.test(model))
      ? undefined
      : `expected ${DEFAULT_NAME} or an Antigravity CLI model name such as gemini-4-hydrogen, with no space`,
  leadDefault: { model: 'gemini-4-hydrogen', effort: 'xhigh' },
  isOtherModel,
  switchModelStep: (model) => `/model ${model}`,
  switchEffortStep: (effort) => `/effort ${effort}`,
  switchNoteOf: () => undefined,
};
