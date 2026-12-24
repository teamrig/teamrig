import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';
import { fromBase64url } from '../relay/wire/base64url.ts';
import { readContractFile } from './relay-contract.ts';

/** One JSON object of the contract's vectors, read by member: a member missing or of another type throws, naming it. */
export class VectorRow {
  private readonly record: JsonRecord;
  private readonly where: string;

  constructor(value: unknown, where: string) {
    if (!isRecord(value)) {
      throw new Error(`${where} is not an object`);
    }
    this.record = value;
    this.where = where;
  }

  text(key: string): string {
    const value = stringField(this.record, key);
    if (value === undefined) {
      throw new Error(`${this.where}.${key} is not a string`);
    }
    return value;
  }

  /** A text member the vectors write as null for "none". */
  textOrNull(key: string): string | null {
    return this.record[key] === null ? null : this.text(key);
  }

  /** A u64, which the vectors write as a decimal string. */
  integer(key: string): bigint {
    const text = this.text(key);
    if (!/^(?:0|[1-9]\d*)$/.test(text)) {
      throw new Error(`${this.where}.${key} is not a decimal`);
    }
    return BigInt(text);
  }

  number(key: string): number {
    const value = this.record[key];
    if (typeof value !== 'number') {
      throw new Error(`${this.where}.${key} is not a number`);
    }
    return value;
  }

  bytes(key: string): Uint8Array {
    const value = fromBase64url(this.text(key));
    if (value === undefined) {
      throw new Error(`${this.where}.${key} is not base64url`);
    }
    return value;
  }

  row(key: string): VectorRow {
    return new VectorRow(this.record[key], `${this.where}.${key}`);
  }

  /** A list of objects. An empty one throws: a spec looping over it would pass having checked nothing. */
  rows(key: string): readonly VectorRow[] {
    const value = this.record[key];
    if (!Array.isArray(value) || value.length === 0) {
      throw new Error(`${this.where}.${key} is not a list with rows`);
    }
    return value.map((item: unknown, index) => new VectorRow(item, `${this.where}.${key}[${index}]`));
  }
}

/** The contract's version 1 vectors, from the pinned copy. */
export function relayVectors(): VectorRow {
  const parsed: unknown = JSON.parse(new TextDecoder().decode(readContractFile('contract/vectors/v1.json')));
  return new VectorRow(parsed, 'v1.json');
}
