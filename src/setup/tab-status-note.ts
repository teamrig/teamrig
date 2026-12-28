import { KIT_NAME } from '../core/home.ts';

/**
 * Who holds a session's tab title: `hooks` when the host leaves it to them (its title switch is on, or it writes no
 * title of its own); `host` when it writes its own over the circle until the switch it names is set, by
 * `teamrig install` where the host's settings have an object for it (`settingsEnv`), else by the person;
 * `no-hooks` when the host calls no hook, so nothing writes the circle.
 */
export type TitleHold =
  | { readonly kind: 'hooks' }
  | {
      readonly kind: 'host';
      readonly hostName: string;
      readonly variable: string;
      readonly value: string;
      /** The key of the host's user settings that takes the switch (`TitleSwitch.settingsEnv`); none where it keeps none. */
      readonly settingsEnv: string | undefined;
    }
  | { readonly kind: 'no-hooks' };

/**
 * What `team create` says about tab status, a colored circle before each tab's title for what its session is
 * doing (hook-tab-status.ts). The circle shows only when the team's config turns it on, which a new team's
 * does, and the host leaves the tab title to hooks. A host's switch for that sits in its own settings and
 * may also take the title from tabs of projects outside teamrig, so `team create` writes nothing and names
 * `teamrig install`, whose tab title step sets it on the person's yes (install-tab-title.ts).
 */
export interface TabStatusFacts {
  readonly team: string;
  /** Whether the team's config, new or kept, has `tabStatus.enabled`. */
  readonly configOn: boolean;
  readonly configPath: string;
  readonly title: TitleHold;
  /** The host's user settings file, which takes the switch; none where teamrig does not know the host's folders. */
  readonly settingsPath: string | undefined;
}

/** What the person does so the host leaves the title to hooks; none when it already does. */
function titleStep(title: TitleHold, settingsPath: string | undefined): string | undefined {
  switch (title.kind) {
    case 'hooks':
      return undefined;
    case 'no-hooks':
      return "run the team's sessions on a host that calls teamrig's hooks, which write the circle";
    case 'host':
      // With no settings file or no key in it known, install cannot set the switch, so the note names the switch alone: a place teamrig only guessed would send the user wrong.
      return settingsPath === undefined || title.settingsEnv === undefined
        ? `set ${title.variable}=${title.value} in the environment the team's sessions start in and restart them, so the host stops writing its own title over the circle`
        : `type \`${KIT_NAME} install\` in your own terminal, answer its yes (it first shows each change, "${title.variable}": "${title.value}" under "${title.settingsEnv}" in ${settingsPath} among them) and restart ${title.hostName}, so it stops writing its own title over the circle (tabs of projects outside teamrig then keep the terminal's title)`;
  }
}

/** One line: tab status on, or what the user does to see it. */
export function tabStatusLine(facts: TabStatusFacts): string {
  const step = titleStep(facts.title, facts.settingsPath);
  const missing = [...(facts.configOn ? [] : [`set "tabStatus": { "enabled": true } in ${facts.configPath}`]), ...(step === undefined ? [] : [step])];
  if (missing.length === 0) {
    return `TAB STATUS on: each tab of team ${facts.team} shows a colored circle before its title for what its session is doing: green ready, yellow working, orange waiting on you`;
  }
  return `NOTE each tab of team ${facts.team} shows a colored circle before its title for what its session is doing once you ${missing.join(', and ')}`;
}
