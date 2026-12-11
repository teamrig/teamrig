import { createHash } from 'node:crypto';
import { bundleFromJSON } from '@sigstore/bundle';
import { TrustedRoot } from '@sigstore/protobuf-specs';
import { Verifier, toSignedEntity, toTrustMaterial, type ObjectIdentifierValuePair, type VerificationPolicy } from '@sigstore/verify';
import { errorMessage, isRecord, recordField, stringField } from '../core/guards.ts';

/**
 * The check `kit update` makes of a release's Sigstore attestation bundle, in teamrig rather than through gh (T6917):
 * @sigstore/verify checks the Fulcio chain to the pinned trusted root, the Rekor entry and its signed time, and the DSSE
 * signature; this code sets the policy gh was given (the release workflow on main, a GitHub-hosted runner, this
 * repository) and checks the in-toto statement's predicate and its one subject, the integrity list by name and sha256.
 */

/** Who must have signed a release: the repository as `<owner>/<name>`, its release workflow's path and the ref it ran on. */
export interface ReleaseSigner {
  readonly slug: string;
  readonly workflow: string;
  readonly ref: string;
}

/** What the attestation must say it is about: the list's subject name and its sha256 (listSha256). */
export interface AttestedList {
  readonly name: string;
  readonly sha256: string;
}

export type BundleCheck = { readonly kind: 'verified'; readonly sha256: string } | { readonly kind: 'failed'; readonly why: string };

/** The OIDC issuer of GitHub Actions' workflow tokens, which Fulcio records in each certificate it issues them. */
export const GITHUB_ACTIONS_ISSUER = 'https://token.actions.githubusercontent.com';

/** The in-toto statement type a DSSE envelope of an attestation carries. */
export const IN_TOTO_PAYLOAD_TYPE = 'application/vnd.in-toto+json';

/** The predicate type of the build provenance the release workflow signs; another type proves nothing about the build. */
export const KIT_PROVENANCE_PREDICATE = 'https://slsa.dev/provenance/v1';

/** Fulcio's certificate extensions under 1.3.6.1.4.1.57264.1, each DER UTF8String-valued (the v2 set). */
const FULCIO_OID = {
  runnerEnvironment: [1, 3, 6, 1, 4, 1, 57264, 1, 11],
  sourceRepositoryUri: [1, 3, 6, 1, 4, 1, 57264, 1, 12],
  sourceRepositoryRef: [1, 3, 6, 1, 4, 1, 57264, 1, 14],
} as const;

/** `text` as a DER UTF8String, the form Fulcio's v2 extensions hold their value in. */
export function derUtf8String(text: string): Buffer {
  const bytes = Buffer.from(text, 'utf8');
  const length = bytes.length;
  if (length < 0x80) return Buffer.concat([Buffer.from([0x0c, length]), bytes]);
  if (length <= 0xff) return Buffer.concat([Buffer.from([0x0c, 0x81, length]), bytes]);
  return Buffer.concat([Buffer.from([0x0c, 0x82, length >> 8, length & 0xff]), bytes]);
}

/** A pattern that matches `text` alone: the verifier tests the SAN as a pattern, so an unanchored one would pass a longer name. */
export function exactly(text: string): RegExp {
  return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')}$`, 'u');
}

function oid(id: readonly number[], value: string): ObjectIdentifierValuePair {
  return { oid: { id: [...id] }, value: derUtf8String(value) };
}

/**
 * The policy `gh attestation verify --repo --signer-workflow --source-ref --deny-self-hosted-runners` set: the
 * certificate names the release workflow at `ref` as its signer, the run came from this repository at that ref on a
 * GitHub-hosted runner, and GitHub Actions issued its token.
 */
export function releasePolicy(signer: ReleaseSigner): VerificationPolicy {
  return {
    subjectAlternativeName: exactly(`https://github.com/${signer.slug}/${signer.workflow}@${signer.ref}`),
    extensions: { issuer: GITHUB_ACTIONS_ISSUER },
    oids: [
      oid(FULCIO_OID.runnerEnvironment, 'github-hosted'),
      oid(FULCIO_OID.sourceRepositoryUri, `https://github.com/${signer.slug}`),
      oid(FULCIO_OID.sourceRepositoryRef, signer.ref),
    ],
  };
}

/** The sha256 the release workflow attests the list under: its text with LF line ends, as the build wrote it. */
export function listSha256(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n/gu, '\n'), 'utf8').digest('hex');
}

interface Subject {
  readonly name: string;
  readonly sha256: string;
}

/** Each named subject with a sha256 in an in-toto statement; undefined when the payload is no statement of `predicateType`. */
function statementSubjects(payload: Buffer): readonly Subject[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(payload.toString('utf8'));
  } catch {
    return undefined;
  }
  if (!isRecord(value) || stringField(value, 'predicateType') !== KIT_PROVENANCE_PREDICATE) return undefined;
  const listed = value['subject'];
  if (!Array.isArray(listed)) return undefined;
  const subjects: Subject[] = [];
  for (const entry of listed) {
    if (!isRecord(entry)) continue;
    const name = stringField(entry, 'name');
    const digest = recordField(entry, 'digest');
    const sha256 = digest === undefined ? undefined : stringField(digest, 'sha256');
    if (name !== undefined && sha256 !== undefined) subjects.push({ name, sha256 });
  }
  return subjects;
}

/**
 * Verifies one Sigstore bundle (its JSON as the attestations API serves it) against `trustedRoot` and `signer`, and
 * that its statement attests `list` and nothing else. Fails closed: any throw, another payload or predicate, or a
 * statement of more than one subject (which release it is would stay unsaid) is a failure, with what failed named.
 */
export function verifyListBundle(bundleJson: unknown, trustedRoot: unknown, signer: ReleaseSigner, list: AttestedList): BundleCheck {
  const { sha256 } = list;
  let payload: Buffer;
  try {
    const bundle = bundleFromJSON(bundleJson);
    const verifier = new Verifier(toTrustMaterial(TrustedRoot.fromJSON(trustedRoot)));
    verifier.verify(toSignedEntity(bundle), releasePolicy(signer));
    if (bundle.content.$case !== 'dsseEnvelope') return { kind: 'failed', why: 'the bundle signs a message, not an attestation statement' };
    if (bundle.content.dsseEnvelope.payloadType !== IN_TOTO_PAYLOAD_TYPE) {
      return { kind: 'failed', why: `the bundle's payload is ${bundle.content.dsseEnvelope.payloadType}, not an in-toto statement` };
    }
    payload = bundle.content.dsseEnvelope.payload;
  } catch (error) {
    return { kind: 'failed', why: `the bundle did not verify: ${errorMessage(error)}` };
  }
  const subjects = statementSubjects(payload);
  if (subjects === undefined) return { kind: 'failed', why: `the statement is no ${KIT_PROVENANCE_PREDICATE} provenance` };
  if (subjects.length !== 1) {
    return { kind: 'failed', why: `the statement has ${String(subjects.length)} subjects, not exactly one, so which release it is stays unsaid` };
  }
  const [only] = subjects;
  if (only?.name !== list.name || only.sha256 !== sha256) {
    return { kind: 'failed', why: `the statement attests no subject named ${list.name} with sha256 ${sha256}` };
  }
  return { kind: 'verified', sha256 };
}
