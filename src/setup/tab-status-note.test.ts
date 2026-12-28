import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { tabStatusLine, type TabStatusFacts, type TitleHold } from './tab-status-note.ts';

const ON: TabStatusFacts = { team: 'shop', configOn: true, configPath: '/kit/teams/shop/config.json', title: { kind: 'hooks' }, settingsPath: '/u/.claude/settings.json' };
const CLAUDE_HOLDS: TitleHold = { kind: 'host', hostName: 'Claude Code', variable: 'CLAUDE_CODE_DISABLE_TERMINAL_TITLE', value: '1', settingsEnv: 'env' };
const CIRCLE = 'each tab of team shop shows a colored circle before its title for what its session is doing';
const SET_CONFIG = 'set "tabStatus": { "enabled": true } in /kit/teams/shop/config.json';
const ADD_SWITCH =
  'type `teamrig install` in your own terminal, answer its yes (it first shows each change, "CLAUDE_CODE_DISABLE_TERMINAL_TITLE": "1" under "env" in /u/.claude/settings.json among them) and restart Claude Code, so it stops writing its own title over the circle (tabs of projects outside teamrig then keep the terminal\'s title)';

describe('tabStatusLine', () => {
  it('names the switch alone, and no settings file, where none of the host is known', () => {
    assert.equal(
      tabStatusLine({ ...ON, title: CLAUDE_HOLDS, settingsPath: undefined }),
      `NOTE ${CIRCLE} once you set CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1 in the environment the team's sessions start in and restart them, so the host stops writing its own title over the circle`,
    );
    assert.equal(tabStatusLine({ ...ON, settingsPath: undefined }), `TAB STATUS on: ${CIRCLE}: green ready, yellow working, orange waiting on you`);
  });

  it('says tab status is on when the config turns it on and Claude Code leaves the title to hooks', () => {
    assert.equal(tabStatusLine(ON), `TAB STATUS on: ${CIRCLE}: green ready, yellow working, orange waiting on you`);
  });

  it('names teamrig install, the switch it sets and where when Claude Code still writes the title, no hand edit (T3273)', () => {
    assert.equal(tabStatusLine({ ...ON, title: CLAUDE_HOLDS }), `NOTE ${CIRCLE} once you ${ADD_SWITCH}`);
  });

  it('names the config key of a kept config that has tab status off', () => {
    assert.equal(tabStatusLine({ ...ON, configOn: false }), `NOTE ${CIRCLE} once you ${SET_CONFIG}`);
  });

  it('names both, the config first, when both are off', () => {
    assert.equal(tabStatusLine({ ...ON, configOn: false, title: CLAUDE_HOLDS }), `NOTE ${CIRCLE} once you ${SET_CONFIG}, and ${ADD_SWITCH}`);
  });

  it("names another host's switch, its value and its program as the host tells them", () => {
    const other: TitleHold = { kind: 'host', hostName: 'Other CLI', variable: 'OTHER_TITLE_OFF', value: 'yes', settingsEnv: 'environment' };
    assert.equal(
      tabStatusLine({ ...ON, title: other, settingsPath: '/u/.other/settings.json' }),
      `NOTE ${CIRCLE} once you type \`teamrig install\` in your own terminal, answer its yes (it first shows each change, "OTHER_TITLE_OFF": "yes" under "environment" in /u/.other/settings.json among them) and restart Other CLI, so it stops writing its own title over the circle (tabs of projects outside teamrig then keep the terminal's title)`,
    );
    assert.match(tabStatusLine({ ...ON, title: other, settingsPath: undefined }), /once you set OTHER_TITLE_OFF=yes in the environment/);
  });

  it('names the switch alone where the host keeps no settings that take it, as teamrig install cannot set it there', () => {
    const line = tabStatusLine({ ...ON, title: { kind: 'host', hostName: 'Other CLI', variable: 'OTHER_TITLE_OFF', value: 'yes', settingsEnv: undefined } });
    assert.match(line, /once you set OTHER_TITLE_OFF=yes in the environment the team's sessions start in/);
    assert.doesNotMatch(line, /teamrig install|settings\.json/);
  });

  it('says the circle needs a host that calls the hooks where this one calls none', () => {
    assert.equal(tabStatusLine({ ...ON, title: { kind: 'no-hooks' } }), `NOTE ${CIRCLE} once you run the team's sessions on a host that calls teamrig's hooks, which write the circle`);
  });
});
