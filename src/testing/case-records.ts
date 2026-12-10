import type { CaseHeader } from '../cases/record.ts';

/** 15:00 UTC on 2026-12-04, the time a test record is written at. */
export const CASE_AT = Date.UTC(2026, 11, 4, 15, 0);

/** A good draft bug record's header, with `over` laid on it. */
export function caseHeader(over: Partial<CaseHeader> = {}): CaseHeader {
  return {
    id: 'C3',
    kind: 'bug',
    title: 'A stale lock kept the sync from writing',
    status: 'draft',
    tasks: ['T12', 'T40'],
    links: ['https://example.com/pull/7'],
    areas: ['sync', 'locks'],
    decidedBy: 'api',
    at: CASE_AT,
    context: { model: 'some-model', cli: 'some-cli', teamSize: 4 },
    supersedes: ['C1'],
    ...over,
  };
}
