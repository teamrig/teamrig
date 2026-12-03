/**
 * An environment variable of the host that overrides an effort or helper model chosen anywhere else, and what it
 * does to the sessions and helpers that get it. `doctor` warns when one is set.
 */
export interface RoutingOverride {
  /** `effort` beats every effort a session or helper is given; `model` beats every helper model its caller gives. */
  readonly kind: 'effort' | 'model';
  /** The variable's name. */
  readonly variable: string;
  /** What the variable at `value` does, as a clause doctor's warning goes on from. */
  effect(value: string): string;
}

/** One family of a host's models on its ladder, such as every release of one model line. */
export interface ModelFamily {
  /** The name a user's model range gives the family. */
  readonly name: string;
  /** Its place on the ladder: a higher rank is abler and dearer; no two families share one. */
  readonly rank: number;
  /** The model name a launch passes for the family, so the host runs its newest release. */
  readonly launchName: string;
}

/**
 * Where a model sits on the ladder: the family it counts as against a range's lowest end, and the one against its
 * highest. Both are the model's own family, except for a name that runs on two, such as one that plans on a dearer
 * family and works on a cheaper one.
 */
export interface ModelPlace {
  readonly floor: string;
  readonly ceiling: string;
}

/**
 * A host's model families, ranked, so a user's model range can name families instead of model ids and a new release
 * of a known family needs no edit. A model of no family on the ladder is unplaced: no range ever holds it.
 */
export interface ModelLadder {
  /** Every family, any order. */
  readonly families: readonly ModelFamily[];
  /** Where the model sits; undefined for a model of no family on the ladder, the host's default name among them. */
  placeOf(model: string): ModelPlace | undefined;
  /**
   * The effort levels (teamrig's scale, `low` to `max`) the model has, lowest first; undefined when the host cannot
   * tell before it runs, so every level counts as present.
   */
  effortsOf(model: string): readonly string[] | undefined;
}

/**
 * The models a host runs and how a person switches between them: the names a session's `launch.<id>.model` may
 * hold, the model and effort the lead starts on, whether a running model is the one asked for, and the steps a
 * person types to change either. Effort levels are teamrig's own scale (`low` to `max`), which the core keeps.
 */
export interface HostModels {
  /**
   * The host's model families, ranked, for a user's model range; absent on a host whose models have no ranked
   * families, where a range bounds the effort only (plugin API 2.3.0).
   */
  readonly ladder?: ModelLadder;
  /** The host's variables that override an effort or helper model; none on a host that has no such variable. */
  readonly routingOverrides: readonly RoutingOverride[];
  /** The name that leaves the model to the host: a launch passes no model for it. */
  readonly defaultName: string;
  /** The model names the host takes besides a full model id, `defaultName` among them. */
  readonly aliases: readonly string[];
  /** Why the name is no model the host takes, as a short `expected ...` text; undefined when it takes it. */
  problemOf(model: string): string | undefined;
  /**
   * The model and effort the lead starts on for each one its `launch` entry leaves unset: good value for planning
   * and judging the team's work, never the dearest model.
   */
  readonly leadDefault: { readonly model: string; readonly effort: string };
  /**
   * Whether the running model is clearly not the one asked for. A running model the host cannot place is never
   * called wrong: the person may run another one on purpose.
   */
  isOtherModel(wanted: string, running: string): boolean;
  /** What a person types in the session to switch it to the model. */
  switchModelStep(model: string): string;
  /** What a person types in the session to switch it to the effort level. */
  switchEffortStep(effort: string): string;
  /** A note beside a switch to the model, such as an alias that runs another model on some accounts. */
  switchNoteOf(model: string): string | undefined;
}
