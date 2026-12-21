import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { LEAD_KEYS } from './lead-keys.ts';
import { OWNER_GATED_KEYS, RETIRED_GUARDED_KEYS } from './owner-gated.ts';
import { blocksWrites, definitionsOf, entryRows, isOwnerSettable, resolvedNode, rowsUnder, settingNodes, settingRows, type SettingRow } from './settings.ts';

const SCHEMA: JsonRecord = {
  $defs: { sessionName: { description: 'A session id.', type: 'string', pattern: '^[a-z]+$' } },
  properties: {
    $schema: { type: 'string' },
    configVersion: { description: 'The format.', type: 'integer', default: 3 },
    sessions: { description: 'Who is on the team.', type: 'array', items: { $ref: '#/$defs/sessionName' } },
    roles: { type: 'object', properties: { lead: { description: 'The lead.', $ref: '#/$defs/sessionName' } } },
    messages: {
      description: 'Messages.',
      type: 'object',
      properties: {
        maxLines: { description: 'The longest message.', type: 'integer', minimum: 3, maximum: 50, default: 10 },
        mode: { description: 'How sends go.', enum: ['hold', 'send'], default: 'hold' },
        tags: { description: 'Tags.', type: 'array', items: { type: 'string' }, default: ['a'] },
      },
    },
    register: {
      type: 'object',
      properties: {
        priorities: { description: 'Levels.', type: 'array', items: { type: 'object' } },
        aliases: { description: 'Names by alias.', type: 'object', additionalProperties: { type: 'string' } },
        unset: { description: 'No default.', type: 'number' },
      },
    },
    budget: { type: 'object', properties: { targetPct: { description: 'The week target.', type: 'number', default: 99.5 } } },
    priorities: {
      type: 'object',
      properties: {
        allocation: { description: 'Shares.', type: 'object', additionalProperties: { type: 'number' } },
        startHold: { description: 'The WIP limit.', type: 'integer', default: 1 },
      },
    },
  },
};

const RAW: JsonRecord = {
  $schema: './config.schema.json',
  configVersion: 3,
  sessions: ['lead', 'alpha'],
  roles: { lead: 'lead' },
  messages: { maxLines: 12, tags: ['a'] },
  register: { priorities: [{ name: 'p0' }, { name: '' }] },
};

function rowAt(rows: readonly SettingRow[], path: string): SettingRow {
  const row = rows.find((each) => each.path === path);
  assert.ok(row, `no row ${path}`);
  return row;
}

/** The synthetic schema's lead list: register.unset is left off it, as a key added later would be. */
const LEAD_LIST: ReadonlySet<string> = new Set(['messages.maxLines', 'messages.mode', 'messages.tags', 'priorities.startHold', 'budget.targetPct']);

describe('settingRows', () => {
  const rows = settingRows(SCHEMA, RAW, [{ path: 'register.priorities[1].name', message: 'expected a name' }], LEAD_LIST);

  it('lists every leaf key in the schema order, objects walked into and $schema left out', () => {
    assert.deepEqual(
      rows.map((row) => row.path),
      [
        'configVersion',
        'sessions',
        'roles.lead',
        'messages.maxLines',
        'messages.mode',
        'messages.tags',
        'register.priorities',
        'register.aliases',
        'register.unset',
        'budget.targetPct',
        'priorities.allocation',
        'priorities.startHold',
      ],
    );
    assert.equal(rowAt(rows, 'messages.maxLines').group, 'messages');
  });

  it('shows the written value against the default, a missing one as its default', () => {
    assert.deepEqual(rowAt(rows, 'messages.maxLines'), {
      path: 'messages.maxLines',
      group: 'messages',
      type: 'integer',
      min: 3,
      max: 50,
      value: 12,
      default: 10,
      isDefault: false,
      meaning: 'The longest message.',
      editable: true,
    });
    assert.deepEqual(rowAt(rows, 'messages.mode'), {
      path: 'messages.mode',
      group: 'messages',
      type: 'string',
      enum: ['hold', 'send'],
      value: 'hold',
      default: 'hold',
      isDefault: true,
      meaning: 'How sends go.',
      editable: true,
    });
    const tags = rowAt(rows, 'messages.tags');
    assert.deepEqual([tags.type, tags.items, tags.isDefault, tags.editable], ['array', 'string', true, true]);
    const unset = rowAt(rows, 'register.unset');
    assert.deepEqual(['value' in unset, 'default' in unset, unset.isDefault], [false, false, true]);
  });

  it('keeps the roster and the format version read-only, naming what changes them', () => {
    for (const path of ['sessions', 'roles.lead']) {
      assert.deepEqual([rowAt(rows, path).editable, rowAt(rows, path).readOnly], [false, 'the roster: changed only by teamrig hire, retire, rename, promote and demote']);
    }
    assert.deepEqual(rowAt(rows, 'roles.lead').meaning, 'The lead.');
    assert.equal(rowAt(rows, 'roles.lead').type, 'string');
    assert.deepEqual([rowAt(rows, 'configVersion').editable, rowAt(rows, 'configVersion').readOnly], [false, 'the config format: teamrig config migrate writes it']);
  });

  it('keeps maps and lists of records read-only, with the problem found in them', () => {
    const priorities = rowAt(rows, 'register.priorities');
    assert.deepEqual([priorities.editable, priorities.items, priorities.problem], [false, 'object', 'expected a name']);
    assert.match(priorities.readOnly ?? '', /^a list of records or a map/);
    assert.equal(rowAt(rows, 'register.aliases').editable, false);
    assert.equal(rowAt(rows, 'messages.maxLines').problem, undefined);
  });

  it('marks owner-gated keys with their gate, a sibling of a gated key left editable', () => {
    assert.deepEqual([rowAt(rows, 'budget.targetPct').gatedBy, rowAt(rows, 'budget.targetPct').readOnly, rowAt(rows, 'budget.targetPct').editable], ['budget', 'owner gate: budget', false]);
    assert.equal(rowAt(rows, 'priorities.allocation').gatedBy, 'budget');
    assert.deepEqual([rowAt(rows, 'priorities.startHold').gatedBy, rowAt(rows, 'priorities.startHold').editable], [undefined, true]);
  });

  it('lets the owner set a gated key of one value, never a structure, an ungated key or a key read-only for another reason', () => {
    assert.equal(isOwnerSettable(rowAt(rows, 'budget.targetPct')), true);
    const base = rowAt(rows, 'budget.targetPct');
    assert.equal(isOwnerSettable({ ...base, type: 'object' }), false);
    assert.equal(isOwnerSettable({ ...base, type: 'array', items: 'object' }), false);
    assert.equal(isOwnerSettable({ ...base, type: 'array', items: 'string' }), true);
    assert.equal(isOwnerSettable({ ...base, readOnly: 'the roster: changed only by teamrig hire' }), false);
    assert.equal(isOwnerSettable(rowAt(rows, 'priorities.startHold')), false);
    assert.equal(isOwnerSettable(rowAt(rows, 'register.priorities')), false);
  });

  it('keeps a key off the lead list read-only, the owner deciding it; a gate wins over the list', () => {
    const unset = rowAt(rows, 'register.unset');
    assert.deepEqual([unset.editable, unset.gatedBy, unset.readOnly], [false, undefined, 'not on the list of keys the lead may set: the owner decides it, in config.json']);
    assert.equal(rowAt(rows, 'budget.targetPct').editable, false);
    const unlisted = settingRows(SCHEMA, RAW, [], new Set());
    assert.deepEqual(unlisted.filter((row) => row.editable).map((row) => row.path), []);
  });

  it('reads an anyOf of choices as one value a word gives, and one that may hold a map or a list as a structure (#3426)', () => {
    const schema: JsonRecord = {
      properties: {
        refresh: {
          type: 'object',
          properties: {
            autoRestart: { description: 'Restart.', anyOf: [{ type: 'boolean' }, { enum: ['lead'] }], default: 'lead' },
            onOff: { description: 'On or off.', anyOf: [{ type: 'boolean' }, { enum: [true] }] },
            names: { description: 'A preset or a map.', anyOf: [{ enum: ['auto'] }, { type: 'object' }] },
            holders: { description: 'Team or a list.', anyOf: [{ enum: ['team'] }, { type: 'array', items: { type: 'string' } }] },
          },
        },
      },
    };
    const lead = new Set(['refresh.autoRestart', 'refresh.onOff', 'refresh.names', 'refresh.holders']);
    const choices = settingRows(schema, { refresh: { autoRestart: true } }, [], lead);
    assert.deepEqual(rowAt(choices, 'refresh.autoRestart'), {
      path: 'refresh.autoRestart',
      group: 'refresh',
      type: 'string',
      enum: [true, false, 'lead'],
      value: true,
      default: 'lead',
      isDefault: false,
      meaning: 'Restart.',
      editable: true,
    });
    assert.deepEqual([rowAt(choices, 'refresh.onOff').type, rowAt(choices, 'refresh.onOff').enum], ['boolean', [true, false]]);
    for (const path of ['refresh.names', 'refresh.holders']) {
      assert.deepEqual([rowAt(choices, path).editable, rowAt(choices, path).enum], [false, undefined], path);
      assert.match(rowAt(choices, path).readOnly ?? '', /^a list of records or a map/, path);
    }
  });

  it('picks the rows at a path or under it, none for an unknown one', () => {
    assert.deepEqual(rowsUnder(rows, 'messages').map((row) => row.path), ['messages.maxLines', 'messages.mode', 'messages.tags']);
    assert.deepEqual(rowsUnder(rows, 'messages.mode').map((row) => row.path), ['messages.mode']);
    assert.deepEqual(rowsUnder(rows, 'message'), []);
  });
});

describe('blocksWrites', () => {
  const blocks = (path: string): boolean => blocksWrites({ path, message: 'bad' });

  it('stops writes on a problem with a key that grants, guards or takes away what a session may do', () => {
    assert.deepEqual(
      ['pushGuard.protectedBranches', 'permissions.allow', 'open.restriction.sessions.alpha', 'register.secretPatterns[2]', 'alerts'].map(blocks),
      [true, true, true, true, true],
    );
  });

  it('lets writes through a problem with a budget, resource or ungated key, read on its default (#3768)', () => {
    assert.deepEqual(
      ['open.headroom.closeIdleMinutes', 'delivery.queue.memoryFloorMb', 'budget.weekPct', 'messages.maxLines', 'register.priorities[2].name', ''].map(blocks),
      [false, false, false, false, false, false],
    );
  });
});

describe('settingNodes', () => {
  const nodes = settingNodes(SCHEMA);

  it('names a node for every row and for nothing else, in the rows\' order', () => {
    assert.deepEqual([...nodes.keys()], settingRows(SCHEMA, RAW, []).map((row) => row.path));
  });

  it('gives a key its own node, a shared type resolved with the key\'s own words kept', () => {
    assert.deepEqual(nodes.get('register.aliases'), { description: 'Names by alias.', type: 'object', additionalProperties: { type: 'string' } });
    assert.deepEqual(nodes.get('roles.lead'), { description: 'The lead.', type: 'string', pattern: '^[a-z]+$', $ref: '#/$defs/sessionName' });
  });

  it('resolves a shared type by the schema\'s own definitions, an unknown one left as written', () => {
    const definitions = definitionsOf(SCHEMA);
    assert.deepEqual(resolvedNode({ $ref: '#/$defs/sessionName' }, definitions), { description: 'A session id.', type: 'string', pattern: '^[a-z]+$', $ref: '#/$defs/sessionName' });
    assert.deepEqual(resolvedNode({ $ref: '#/$defs/gone' }, definitions), { $ref: '#/$defs/gone' });
    assert.equal(resolvedNode('a text', definitions), undefined);
    assert.deepEqual(definitionsOf({ properties: {} }), {});
  });
});

describe('entryRows', () => {
  const schema: JsonRecord = {
    $defs: {
      repo: {
        type: 'object',
        properties: {
          mainCheckout: { description: 'The checkout.', type: 'string' },
          shipTool: { description: 'The ship tool.', type: 'string' },
          owners: { description: 'Owners by path.', type: 'object', additionalProperties: { type: 'string' } },
        },
      },
    },
    properties: {
      delivery: { type: 'object', properties: { repos: { description: 'Repos by name.', type: 'object', additionalProperties: { $ref: '#/$defs/repo' } } } },
      names: { description: 'Names.', type: 'object', additionalProperties: { type: 'string' } },
      budget: { type: 'object', properties: { sessions: { description: 'Caps.', type: 'object', additionalProperties: { type: 'number' } } } },
    },
  };
  const raw: JsonRecord = {
    delivery: { repos: { example: { mainCheckout: 'repo', shipTool: 'tools/ship' } } },
    names: { alpha: 'Alpha' },
    budget: { sessions: { alpha: 5 } },
  };

  it('reads a key under an entry the file holds, read-only, with the problem found in it', () => {
    const rows = entryRows(schema, raw, [{ path: 'delivery.repos.example.shipTool', message: 'not a file' }], 'delivery.repos.example.shipTool');
    assert.deepEqual(rows, [
      {
        path: 'delivery.repos.example.shipTool',
        group: 'delivery',
        type: 'string',
        value: 'tools/ship',
        isDefault: false,
        meaning: 'The ship tool.',
        editable: false,
        gatedBy: 'permissions',
        readOnly: 'owner gate: permissions',
        problem: 'not a file',
      },
    ]);
  });

  it('lists every key of an entry, and reads an entry of a plain map under its own rule', () => {
    assert.deepEqual(
      entryRows(schema, raw, [], 'delivery.repos.example').map((row) => row.path),
      ['delivery.repos.example.mainCheckout', 'delivery.repos.example.shipTool', 'delivery.repos.example.owners'],
    );
    const name = rowAt(entryRows(schema, raw, [], 'names.alpha'), 'names.alpha');
    assert.deepEqual([name.value, name.readOnly], ['Alpha', 'the roster: changed only by teamrig hire, retire, rename, promote and demote']);
    const cap = rowAt(entryRows(schema, raw, [], 'budget.sessions.alpha'), 'budget.sessions.alpha');
    assert.deepEqual([cap.value, cap.gatedBy, cap.editable], [5, 'budget', false]);
  });

  it('finds nothing for an entry the file does not hold, a key the schema lists itself or an unknown key', () => {
    for (const path of ['delivery.repos.other.shipTool', 'delivery.repos.example.nope', 'delivery.repos', 'delivery', 'nope.alpha', 'names.alpha.more']) {
      assert.deepEqual(entryRows(schema, raw, [], path), [], path);
    }
  });
});

describe('settingRows over the shipped schema', async () => {
  const schema: unknown = JSON.parse(await readFile(new URL('../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8'));
  assert.ok(isRecord(schema));
  const rows = settingRows(schema, {}, []);

  it('lists each key once, under every top-level key but $schema', () => {
    const paths = rows.map((row) => row.path);
    assert.equal(new Set(paths).size, paths.length);
    const properties = isRecord(schema['properties']) ? Object.keys(schema['properties']) : [];
    assert.deepEqual(new Set(rows.map((row) => row.group)), new Set(properties.filter((key) => key !== '$schema')));
  });

  it('gives every row a meaning and keeps every guard, the budget and the permissions owner-gated', () => {
    assert.deepEqual(rows.filter((row) => row.meaning === '').map((row) => row.path), []);
    // Every guard by its name, not a list of today's guards: dbWriteGuard was once left off such a list and read editable.
    const gatedGroups = ['budget', 'burst', 'permissions', 'prompts', 'exec', 'readonlyShell', 'leadBoundary', 'ownerGates'];
    const gated = rows.filter((row) => gatedGroups.includes(row.group) || row.group.endsWith('Guard'));
    assert.ok(gated.some((row) => row.group === 'dbWriteGuard'));
    assert.deepEqual(gated.filter((row) => row.editable || row.gatedBy === undefined).map((row) => row.path), []);
    assert.equal(rowAt(rows, 'priorities.allocation').gatedBy, 'budget');
    // A class past its share borrows the rest only while its policy says so (#2769): the owner's switch, as the shares are.
    assert.deepEqual([rowAt(rows, 'priorities.allocationPolicy').gatedBy, rowAt(rows, 'priorities.allocationPolicy').editable], ['budget', false]);
  });

  it('leaves a plain key editable at its default', () => {
    const maxLines = rowAt(rows, 'messages.maxLines');
    assert.deepEqual([maxLines.editable, maxLines.value, maxLines.isDefault, maxLines.min, maxLines.max], [true, 10, true, 3, 50]);
  });

  it('names a real, editable key in every lead list entry, so no entry outlives its key or hides under a gate', () => {
    const editable = new Set(rows.filter((row) => row.editable).map((row) => row.path));
    assert.deepEqual([...LEAD_KEYS].filter((path) => !editable.has(path)), []);
    assert.deepEqual([...editable].filter((path) => !LEAD_KEYS.has(path)), []);
  });

  it('gates the keys that run a program, page the owner, grant rights or share the host (security verdict T2899)', () => {
    const gates = new Map([
      ['refresh.endCommand', 'permissions'],
      ['register.ownerSource', 'permissions'],
      ['register.secretPatterns', 'permissions'],
      ['skills.forbidFrontmatter', 'permissions'],
      ['commits.gate', 'permissions'],
      ['hiring.policy', 'budget'],
    ]);
    for (const [path, gate] of gates) {
      assert.deepEqual([path, rowAt(rows, path).gatedBy, rowAt(rows, path).editable], [path, gate, false]);
    }
    const byGroup = (prefix: string): readonly SettingRow[] => rows.filter((row) => row.path.startsWith(prefix));
    for (const [prefix, gate] of [['securityGates', 'permissions'], ['alerts.', 'permissions'], ['delivery.queue.', 'resource changes'], ['open.headroom.', 'resource changes'], ['open.idle.', 'resource changes'], ['open.restriction.', 'permissions']] as const) {
      assert.ok(byGroup(prefix).length > 0, `no rows under ${prefix}`);
      assert.deepEqual(byGroup(prefix).filter((row) => row.gatedBy !== gate || row.editable).map((row) => row.path), []);
    }
  });

  it('gates every key the config guard refuses a session writing, read from the one list both use (#1470)', () => {
    for (const keyPath of OWNER_GATED_KEYS) {
      const path = keyPath.join('.');
      const under = rowsUnder(rows, path);
      assert.ok(under.length > 0, `no rows at or under ${path}`);
      assert.deepEqual(under.filter((row) => row.gatedBy === undefined || row.editable).map((row) => row.path), [], path);
    }
    // A map's entries are under its key: one repository's ship tool is as gated as the map of them.
    assert.deepEqual([rowAt(rows, 'delivery.repos').gatedBy, rowAt(rows, 'delivery.passEnv').gatedBy, rowAt(rows, 'github.owners').gatedBy], ['permissions', 'permissions', 'permissions']);
  });

  it('shows no row for a retired key the config guard still refuses, as it is no setting of this teamrig (T5129)', () => {
    assert.ok(RETIRED_GUARDED_KEYS.length > 0);
    for (const keyPath of RETIRED_GUARDED_KEYS) {
      assert.deepEqual(rowsUnder(rows, keyPath.join('.')), [], keyPath.join('.'));
    }
  });

  it('keeps the folders teamrig keeps records in read-only', () => {
    for (const path of ['paths.state', 'paths.inbox', 'paths.skills', 'delivery.dir', 'refresh.handoverDir']) {
      assert.deepEqual([path, rowAt(rows, path).editable, rowAt(rows, path).readOnly], [path, false, 'a folder teamrig keeps records in: set it when the team is made, or in config.json']);
    }
  });
});
