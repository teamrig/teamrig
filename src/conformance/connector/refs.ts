import assert from 'node:assert/strict';
import type { ConnectorPorts } from '../../plugin-api/index.ts';
import { defineContract, type Contract, type ContractCase, type Subject } from '../contract.ts';
import { nothingRefs, yesRefs } from './refs-reference.ts';

/** How a connector names its items and its places, both ways: what a task's ref and a command's address are read by. */
export type RefsPort = Required<Pick<ConnectorPorts, 'refs' | 'places'>>;

/** What the cases need to know of a connector's names: nothing is read from its tool. */
export interface RefsWorld {
  /** What the connector's refs and addresses start with, as its declaration says. */
  readonly refPrefix: string;
  /** A place of the connector, written as its ports write one. */
  readonly repo: string;
  /** A text in a place's stead that names none of the connector's places. */
  readonly stranger: string;
}

export type RefsSubject = Subject<RefsPort, RefsWorld>;
export type RefsCase = ContractCase<RefsPort, RefsWorld, 'connector'>;

const NUMBER = 12;
const OTHER_NUMBER = 7;
/** A prefix no connector has. */
const OTHER_PREFIX = 'elsewhere:';

/** The name the connector gave, or the case fails with what it gave none for. */
function given(name: string | undefined, what: string): string {
  if (name === undefined) {
    assert.fail(`the connector gave no ${what}`);
  }
  return name;
}

/** The ref of the place's item and the address of the place, as the connector writes them. */
function namesOf({ port, world }: RefsSubject): { readonly ref: string; readonly address: string } {
  return {
    ref: given(port.refs.refOf({ repo: world.repo, number: NUMBER }), 'ref for an item of its place'),
    address: given(port.places.addressOf(world.repo), 'address for its place'),
  };
}

const REF_ROUND_TRIP: RefsCase = {
  id: 'refs.ref-round-trip',
  title: "writes an item's ref with its own prefix, and reads it back as the same item",
  features: ['tracker.issue-import'],
  run: ({ port, world }) => {
    for (const number of [NUMBER, OTHER_NUMBER]) {
      const ref = given(port.refs.refOf({ repo: world.repo, number }), 'ref for an item of its place');
      assert.ok(ref.startsWith(world.refPrefix), `${ref} does not start with ${world.refPrefix}`);
      assert.deepEqual(port.refs.parseRef(ref), { repo: world.repo, number });
    }
  },
};

const ADDRESS_ROUND_TRIP: RefsCase = {
  id: 'refs.address-round-trip',
  title: "writes a place's address with its own prefix, and reads it back as the same place",
  features: ['tracker.issue-import'],
  run: ({ port, world }) => {
    const address = given(port.places.addressOf(world.repo), 'address for its place');
    assert.ok(address.startsWith(world.refPrefix), `${address} does not start with ${world.refPrefix}`);
    assert.equal(port.places.parseAddress(address), world.repo);
  },
};

const OTHER_PREFIX_UNREAD: RefsCase = {
  id: 'refs.other-prefix-unread',
  title: "reads nothing from another connector's ref or address, even one that is its own past the prefix",
  features: ['tracker.issue-import'],
  run: ({ port, world }) => {
    const { ref, address } = namesOf({ port, world });
    const elsewhere = (name: string): string => `${OTHER_PREFIX}${name.slice(world.refPrefix.length)}`;
    assert.equal(port.refs.parseRef(elsewhere(ref)), undefined);
    assert.equal(port.places.parseAddress(elsewhere(address)), undefined);
  },
};

const FREE_TEXT_UNREAD: RefsCase = {
  id: 'refs.free-text-unread',
  title: 'reads nothing from a name without its prefix, its prefix alone, or free text',
  features: ['tracker.issue-import'],
  run: ({ port, world }) => {
    const { ref, address } = namesOf({ port, world });
    for (const text of [ref.slice(world.refPrefix.length), address.slice(world.refPrefix.length), world.refPrefix, `${world.refPrefix} kept here`, 'local: kept here', 'T12', '']) {
      assert.equal(port.refs.parseRef(text), undefined, `read an item from ${JSON.stringify(text)}`);
      assert.equal(port.places.parseAddress(text), undefined, `read a place from ${JSON.stringify(text)}`);
    }
  },
};

const ITEM_IS_NO_PLACE: RefsCase = {
  id: 'refs.item-is-no-place',
  title: "reads no place from an item's ref, and no item from a place's address",
  features: ['tracker.issue-import'],
  run: ({ port, world }) => {
    const { ref, address } = namesOf({ port, world });
    assert.equal(port.places.parseAddress(ref), undefined);
    assert.equal(port.refs.parseRef(address), undefined);
  },
};

const STRANGER_UNNAMED: RefsCase = {
  id: 'refs.stranger-unnamed',
  title: 'gives no ref, page or address for a text that names none of its places',
  features: ['tracker.issue-import'],
  run: ({ port, world }) => {
    namesOf({ port, world });
    const item = { repo: world.stranger, number: NUMBER };
    assert.deepEqual(
      { ref: port.refs.refOf(item), page: port.refs.pageOf(item), address: port.places.addressOf(world.stranger) },
      { ref: undefined, page: undefined, address: undefined },
    );
  },
};

const PAGE_OF_ITS_ITEM: RefsCase = {
  id: 'refs.page-of-its-item',
  title: "gives each item its own page, over https, with the item's number in its path",
  features: ['tracker.issue-import'],
  run: ({ port, world }) => {
    for (const number of [NUMBER, OTHER_NUMBER]) {
      const page = new URL(given(port.refs.pageOf({ repo: world.repo, number }), 'page for an item of its place'));
      assert.equal(page.protocol, 'https:');
      assert.ok(page.pathname.split(/[^0-9]+/).includes(String(number)), `${page.href} does not name item ${String(number)}`);
    }
  },
};

/**
 * What every connector's refs and addresses must do, so a command can tell by the text alone which connector is meant.
 * The unread cases are its negative tests: a connector that reads another's name takes a command meant for that one.
 */
export const REFS_CONTRACT: Contract<RefsPort, RefsWorld, 'connector'> = defineContract({
  port: 'refs',
  side: 'connector',
  cases: [REF_ROUND_TRIP, ADDRESS_ROUND_TRIP, OTHER_PREFIX_UNREAD, FREE_TEXT_UNREAD, ITEM_IS_NO_PLACE, STRANGER_UNNAMED, PAGE_OF_ITS_ITEM],
  liars: [nothingRefs, yesRefs],
});
