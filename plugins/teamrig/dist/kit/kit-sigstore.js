import { bundleFromJSON } from '@sigstore/bundle';
import { TrustedRoot } from '@sigstore/protobuf-specs';
import { Verifier, toSignedEntity, toTrustMaterial } from '@sigstore/verify';
import { errorMessage, isRecord, recordField, stringField } from "../core/guards.js";
/** The in-toto statement type a DSSE envelope of an attestation carries. */
export const IN_TOTO_PAYLOAD_TYPE = 'application/vnd.in-toto+json';
/** The predicate type of the build provenance the release workflow signs; another type proves nothing about the build. */
export const KIT_PROVENANCE_PREDICATE = 'https://slsa.dev/provenance/v1';
/** Fulcio's certificate extensions under 1.3.6.1.4.1.57264.1, each DER UTF8String-valued (the v2 set). */
const FULCIO_OID = {
    runnerEnvironment: [1, 3, 6, 1, 4, 1, 57264, 1, 11],
    sourceRepositoryUri: [1, 3, 6, 1, 4, 1, 57264, 1, 12],
    sourceRepositoryRef: [1, 3, 6, 1, 4, 1, 57264, 1, 14],
    sourceRepositoryIdentifier: [1, 3, 6, 1, 4, 1, 57264, 1, 15],
};
/** `text` as a DER UTF8String, the form Fulcio's v2 extensions hold their value in. */
export function derUtf8String(text) {
    const bytes = Buffer.from(text, 'utf8');
    const length = bytes.length;
    if (length < 0x80)
        return Buffer.concat([Buffer.from([0x0c, length]), bytes]);
    if (length <= 0xff)
        return Buffer.concat([Buffer.from([0x0c, 0x81, length]), bytes]);
    return Buffer.concat([Buffer.from([0x0c, 0x82, length >> 8, length & 0xff]), bytes]);
}
/** A pattern that matches `text` alone: the verifier tests the SAN as a pattern, so an unanchored one would pass a longer name. */
export function exactly(text) {
    return new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\/]/gu, '\\$&')}$`, 'u');
}
function oid(id, value) {
    return { oid: { id: [...id] }, value: derUtf8String(value) };
}
/** The verifier's policy for `signer`: its SAN matched whole, its issuer, and each Fulcio extension as its DER value. */
export function releasePolicy(signer) {
    return {
        subjectAlternativeName: exactly(signer.subjectAlternativeName),
        extensions: { issuer: signer.issuer },
        oids: [
            oid(FULCIO_OID.runnerEnvironment, signer.runnerEnvironment),
            oid(FULCIO_OID.sourceRepositoryUri, signer.sourceRepositoryUri),
            oid(FULCIO_OID.sourceRepositoryRef, signer.sourceRepositoryRef),
            oid(FULCIO_OID.sourceRepositoryIdentifier, signer.sourceRepositoryIdentifier),
        ],
    };
}
/** Each named subject with a sha256 in an in-toto statement; undefined when the payload is no statement of `predicateType`. */
function statementSubjects(payload) {
    let value;
    try {
        value = JSON.parse(payload.toString('utf8'));
    }
    catch {
        return undefined;
    }
    if (!isRecord(value) || stringField(value, 'predicateType') !== KIT_PROVENANCE_PREDICATE)
        return undefined;
    const listed = value['subject'];
    if (!Array.isArray(listed))
        return undefined;
    const subjects = [];
    for (const entry of listed) {
        if (!isRecord(entry))
            continue;
        const name = stringField(entry, 'name');
        const digest = recordField(entry, 'digest');
        const sha256 = digest === undefined ? undefined : stringField(digest, 'sha256');
        if (name !== undefined && sha256 !== undefined)
            subjects.push({ name, sha256 });
    }
    return subjects;
}
/**
 * Verifies one Sigstore bundle (its JSON as the release host serves it) against `trustedRoot` and one of `signers`,
 * and that its statement attests `list` and nothing else. Several signers stand for one repository under each name
 * it had: a release signed before a rename names the old one. Fails closed: no signer, any throw, another payload or
 * predicate, or a statement of more than one subject (which release it is would stay unsaid) is a failure, with what
 * failed named.
 */
export function verifyListBundle(bundleJson, trustedRoot, signers, list) {
    if (signers.length === 0)
        return { kind: 'failed', why: 'no signer policy was given to hold the bundle to' };
    let verifier;
    let bundle;
    try {
        bundle = bundleFromJSON(bundleJson);
        verifier = new Verifier(toTrustMaterial(TrustedRoot.fromJSON(trustedRoot)));
    }
    catch (error) {
        return { kind: 'failed', why: `the bundle did not verify: ${errorMessage(error)}` };
    }
    const whys = [];
    for (const signer of signers) {
        try {
            verifier.verify(toSignedEntity(bundle), releasePolicy(signer));
        }
        catch (error) {
            whys.push(errorMessage(error));
            continue;
        }
        return checkStatement(bundle.content.$case === 'dsseEnvelope' ? bundle.content.dsseEnvelope : undefined, list);
    }
    return { kind: 'failed', why: `the bundle did not verify: ${[...new Set(whys)].join('; ')}` };
}
/**
 * Whether a verified bundle's `envelope` (undefined: the bundle signs a bare message) is an in-toto provenance
 * statement of `list` and nothing else. Apart from the signature check, as only a signed bundle reaches it and a
 * spec cannot sign one for each wrong statement.
 */
export function checkStatement(envelope, list) {
    const { sha256 } = list;
    if (envelope === undefined)
        return { kind: 'failed', why: 'the bundle signs a message, not an attestation statement' };
    if (envelope.payloadType !== IN_TOTO_PAYLOAD_TYPE) {
        return { kind: 'failed', why: `the bundle's payload is ${envelope.payloadType}, not an in-toto statement` };
    }
    const subjects = statementSubjects(envelope.payload);
    if (subjects === undefined)
        return { kind: 'failed', why: `the statement is no ${KIT_PROVENANCE_PREDICATE} provenance` };
    if (subjects.length !== 1) {
        return { kind: 'failed', why: `the statement has ${String(subjects.length)} subjects, not exactly one, so which release it is stays unsaid` };
    }
    const [only] = subjects;
    if (only?.name !== list.name || only.sha256 !== sha256) {
        return { kind: 'failed', why: `the statement attests no subject named ${list.name} with sha256 ${sha256}` };
    }
    return { kind: 'verified', sha256 };
}
