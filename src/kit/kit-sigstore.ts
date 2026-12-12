import { bundleFromJSON } from '@sigstore/bundle';
import { TrustedRoot } from '@sigstore/protobuf-specs';
import { Verifier, toSignedEntity, toTrustMaterial, type ObjectIdentifierValuePair, type VerificationPolicy } from '@sigstore/verify';
import { errorMessage, isRecord, recordField, stringField } from '../core/guards.ts';

/**
 * The check `kit update` makes of a release's Sigstore attestation bundle, in teamrig rather than through gh (T6917):
 * @sigstore/verify checks the Fulcio chain to the pinned trusted root, the Rekor entry and its signed time, and the DSSE
 * signature; this code holds the certificate to the signer policy the release host's adapter gives (the workflow,
 * issuer, runner, repository and ref gh was given) and checks the in-toto statement's predicate and its one subject,
 * the integrity list by name and sha256. The policy is data: which CI signs a release is the adapter's to say.
 */

/**
 * Who must have signed a release, in the terms of the certificate Fulcio issued the signer, each value matched whole.
 * Every field is required, so no policy leaves one of Fulcio's v2 extensions unchecked.
 */
export interface SignerPolicy {
  /** The certificate's subject alternative name: the workflow that signed, at its ref. */
  readonly subjectAlternativeName: string;
  /** The OIDC issuer of the signer's token, which Fulcio records in the certificate. */
  readonly issuer: string;
  /** Where the signing run ran (Fulcio's Runner Environment): a hosted runner, not one the repository's owner runs. */
  readonly runnerEnvironment: string;
  /** The repository the run came from (Fulcio's Source Repository URI). */
  readonly sourceRepositoryUri: string;
  /** The ref the run came from (Fulcio's Source Repository Ref). */
  readonly sourceRepositoryRef: string;
}

/** What the attestation must say it is about: the list's subject name and its sha256 (clientFileHash, LF line ends as the build wrote it). */
export interface AttestedList {
  readonly name: string;
  readonly sha256: string;
}

export type BundleCheck = { readonly kind: 'verified'; readonly sha256: string } | { readonly kind: 'failed'; readonly why: string };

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

/** The verifier's policy for `signer`: its SAN matched whole, its issuer, and each Fulcio extension as its DER value. */
export function releasePolicy(signer: SignerPolicy): VerificationPolicy {
  return {
    subjectAlternativeName: exactly(signer.subjectAlternativeName),
    extensions: { issuer: signer.issuer },
    oids: [
      oid(FULCIO_OID.runnerEnvironment, signer.runnerEnvironment),
      oid(FULCIO_OID.sourceRepositoryUri, signer.sourceRepositoryUri),
      oid(FULCIO_OID.sourceRepositoryRef, signer.sourceRepositoryRef),
    ],
  };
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
 * Verifies one Sigstore bundle (its JSON as the release host serves it) against `trustedRoot` and `signer`, and
 * that its statement attests `list` and nothing else. Fails closed: any throw, another payload or predicate, or a
 * statement of more than one subject (which release it is would stay unsaid) is a failure, with what failed named.
 */
export function verifyListBundle(bundleJson: unknown, trustedRoot: unknown, signer: SignerPolicy, list: AttestedList): BundleCheck {
  let envelope: SignedEnvelope | undefined;
  try {
    const bundle = bundleFromJSON(bundleJson);
    const verifier = new Verifier(toTrustMaterial(TrustedRoot.fromJSON(trustedRoot)));
    verifier.verify(toSignedEntity(bundle), releasePolicy(signer));
    envelope = bundle.content.$case === 'dsseEnvelope' ? bundle.content.dsseEnvelope : undefined;
  } catch (error) {
    return { kind: 'failed', why: `the bundle did not verify: ${errorMessage(error)}` };
  }
  return checkStatement(envelope, list);
}

/** The signed content of a bundle that verified: its DSSE envelope's payload and its type. */
export interface SignedEnvelope {
  readonly payloadType: string;
  readonly payload: Buffer;
}

/**
 * Whether a verified bundle's `envelope` (undefined: the bundle signs a bare message) is an in-toto provenance
 * statement of `list` and nothing else. Apart from the signature check, as only a signed bundle reaches it and a
 * spec cannot sign one for each wrong statement.
 */
export function checkStatement(envelope: SignedEnvelope | undefined, list: AttestedList): BundleCheck {
  const { sha256 } = list;
  if (envelope === undefined) return { kind: 'failed', why: 'the bundle signs a message, not an attestation statement' };
  if (envelope.payloadType !== IN_TOTO_PAYLOAD_TYPE) {
    return { kind: 'failed', why: `the bundle's payload is ${envelope.payloadType}, not an in-toto statement` };
  }
  const subjects = statementSubjects(envelope.payload);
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
