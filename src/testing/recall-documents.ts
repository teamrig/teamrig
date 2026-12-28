import type { RecallDocument, RecallRecord, SourceRead } from '../recall/documents.ts';
import { RECALL_SOURCES } from '../recall/recall-index.ts';

/** 09:00 UTC on 2030-01-07, the time a test document changed at. */
export const DOCUMENT_AT = Date.UTC(2030, 0, 7, 9, 0);

/** A memory file as a source reader gives it, with `over` laid on it. */
export function recallDocument(over: Partial<RecallDocument> = {}): RecallDocument {
  const body = over.body ?? 'The relay binds the loopback address.';
  return { source: 'memory', path: '/m/relay.md', title: 'relay', body, outside: false, at: DOCUMENT_AT, size: Buffer.byteLength(body), changedAt: DOCUMENT_AT, ...over };
}

/** A confirmed case record as a source reader gives it: `C<n>` at `/cases/C<n>.md`. */
export function caseDocument(id: string, body: string, record: Partial<RecallRecord> = {}): RecallDocument {
  return recallDocument({ source: 'case', path: `/cases/${id}.md`, title: `${id} A record`, body, record: { id, kind: 'bug', model: 'some-model', supersedes: [], ...record } });
}

/** The reads of every source that hold `documents`, nothing skipped. */
export function readsOf(...documents: readonly RecallDocument[]): readonly SourceRead[] {
  return RECALL_SOURCES.map((source) => {
    const own = documents.filter((document) => document.source === source);
    return { source, read: own.length, documents: own, skipped: [] };
  });
}

/** Documents on one subject each, none a word of another's: what a question's match is told apart from. */
export function unrelatedDocuments(): readonly RecallDocument[] {
  return ['Parse invoices nightly', 'Rotate printer toner', 'Paint garden fences', 'Translate legal letters', 'Measure rainfall weekly', 'Order coffee beans'].map((body, index) =>
    recallDocument({ path: `/m/other-${index}.md`, title: `other-${index}`, body }));
}
