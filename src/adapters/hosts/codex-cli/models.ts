import type { HostModels } from '../../../plugin-api/index.ts';

/** Leaves the model to Codex CLI: a launch passes no `--model` for it, so Codex runs its config.toml's model. */
const DEFAULT_NAME = 'default';

/** Codex CLI has no model aliases (`--model` and `/model` take a model's slug), so the default name is the only one. */
const ALIASES = [DEFAULT_NAME] as const;

/**
 * A model slug as Codex's `--model` takes one: OpenAI's (`gpt-6-luna`) or another provider's that config.toml names
 * (`llama3.2:3b`, `openai/gpt-oss-120b`). No space and no shell character, so no name reads as two words.
 */
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;
const MODEL_ID_MAX_LENGTH = 100;

/** The slugs OpenAI gives the models Codex lists (`gpt-…`, `o3`, `codex-…`); any other is a model Codex cannot place. */
const OPENAI_MODEL = /^(?:gpt-|o\d|codex-)/;

/** Lowercase, without a provider prefix (`openai/`) or a release date suffix (`-2026-10-01`): neither changes the model. */
function bare(model: string): string {
  return model
    .toLowerCase()
    .replace(/^.*\//, '')
    .replace(/-\d{4}-\d{2}-\d{2}$/, '');
}

/**
 * A model is another only when both are OpenAI slugs that differ. A model of another provider, wanted or running,
 * is never called wrong: the person's config.toml may route it on purpose.
 */
function isOtherModel(wanted: string, running: string): boolean {
  const want = bare(wanted);
  const run = bare(running);
  if (want === DEFAULT_NAME || !OPENAI_MODEL.test(want) || !OPENAI_MODEL.test(run)) {
    return false;
  }
  return want !== run;
}

/**
 * Codex CLI's models (its `models_cache.json` of 2026-12-02). The lead starts on GPT-6-Luna, the newest model Codex
 * lists first, at xhigh effort, since it plans, splits and judges the whole team's work. Codex's efforts are
 * teamrig's own scale (low to max), so `model_reasoning_effort` takes each unchanged. Codex reads no variable that
 * overrides an effort or a helper's model.
 */
export const hostModels: HostModels = {
  routingOverrides: [],
  defaultName: DEFAULT_NAME,
  aliases: ALIASES,
  problemOf: (model) =>
    ALIASES.some((alias) => alias === model) || (model.length <= MODEL_ID_MAX_LENGTH && MODEL_ID_PATTERN.test(model))
      ? undefined
      : `expected ${DEFAULT_NAME} or a Codex model slug such as gpt-6-luna, with no space`,
  leadDefault: { model: 'gpt-6-luna', effort: 'xhigh' },
  isOtherModel,
  switchModelStep: (model) => `/model ${model}`,
  // Codex picks the effort inside /model, after the model: it has no command of its own for it.
  switchEffortStep: (effort) => `/model, then pick the ${effort} reasoning effort`,
  switchNoteOf: () => undefined,
};
