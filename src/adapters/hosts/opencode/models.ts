import type { HostModels } from '../../../plugin-api/index.ts';

/** Leaves the model to OpenCode: a launch passes no model for it, so OpenCode runs its own default. */
const DEFAULT_NAME = 'default';

/** OpenCode has no model aliases; `--model` takes `provider/model#variant`. */
const ALIASES = [DEFAULT_NAME] as const;

/** A model id as OpenCode names one: `provider/model`, with no space or `#` (the variant is the effort). */
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@-]*$/;
const MODEL_ID_MAX_LENGTH = 100;

/** Lowercase, without the variant suffix (`#high`): the variant is the effort, not the model. */
function bare(model: string): string {
  return model.toLowerCase().replace(/#.*$/, '');
}

/**
 * A model is another only when both are `provider/model` names that differ. A name without a provider is one this
 * reader cannot place, so it is never called wrong; the default leaves the choice to OpenCode.
 */
function isOtherModel(wanted: string, running: string): boolean {
  const want = bare(wanted);
  const run = bare(running);
  if (want === DEFAULT_NAME || !want.includes('/') || !run.includes('/')) {
    return false;
  }
  return want !== run;
}

/**
 * OpenCode's models. It has no single model family across providers, and the adapter pins no model: the lead's
 * default leaves the model to OpenCode at high effort. The model variant is the effort, so the switch step names the
 * variant to pick.
 */
export const hostModels: HostModels = {
  routingOverrides: [],
  defaultName: DEFAULT_NAME,
  aliases: ALIASES,
  problemOf: (model) =>
    ALIASES.some((alias) => alias === model) || (model.length <= MODEL_ID_MAX_LENGTH && MODEL_ID_PATTERN.test(model))
      ? undefined
      : `expected ${DEFAULT_NAME} or an OpenCode model as provider/model, with no space`,
  leadDefault: { model: DEFAULT_NAME, effort: 'high' },
  isOtherModel,
  switchModelStep: (model) => `/model ${model}`,
  switchEffortStep: (effort) => `/model, then pick the ${effort} variant`,
  switchNoteOf: () => undefined,
};
