import type { FeatureHint, HintContext } from '../register/feature-hint.ts';
import type { UnownedWarning } from './unowned.ts';

/**
 * OFF-HELPS (T4584, #1864), for `check`: a feature that is off by default and would help the team now, with the
 * reason read from the team's own data and the command that turns it on. A feature no one is told of stays unused
 * (the status push, built 11-15, went unused for days by the team that asked for it). Turning a feature on is the
 * lead's call or the owner's, so each line goes to the lead as an unowned warning, keyed by its config key: the lead
 * is told of it once, and `featureHints.dismiss` silences it for good. Each probe reads only what teamrig already
 * holds (the resolved config, the register): none calls the network or writes anything. The table of features is
 * src/composition/feature-hints.ts, since its rows name their tools.
 */

/** The OFF-HELPS warnings of the features in `hints` that are off, not dismissed and would help now. */
export function offHelpsWarnings(context: HintContext, hints: readonly FeatureHint[]): UnownedWarning[] {
  const dismissed = new Set(context.config.featureHints.dismiss);
  return hints.flatMap((hint) => {
    const reason = !dismissed.has(hint.key) && hint.isOff(context.config) ? hint.wouldHelp(context) : undefined;
    return reason === undefined
      ? []
      : [
          {
            key: `off-helps ${hint.key}`,
            source: 'the feature hint check [featureHints.dismiss]',
            text: `OFF-HELPS ${hint.key} is off: ${reason}. Turn on: ${hint.turnOn(context)}; or add ${hint.key} to featureHints.dismiss to stop this line`,
          },
        ];
  });
}
