# teamrig relay wire protocol, version 1 (draft)

This is the contract between a teamrig home (the client in [teamrig/teamrig](https://github.com/teamrig/teamrig)) and
a relay (this repository). The design it serves is
[teamrig/teamrig#2449](https://github.com/teamrig/teamrig/issues/2449): read its **The relay**, **The envelope** and
**The wire protocol** sections for the why. This page says only what crosses the wire.

The contract is this page and the vectors in [`vectors/v1.json`](vectors/v1.json). teamrig keeps a copy of both, pinned
by sha256; only they ship there. A change to either is a new protocol version (see [Versions](#versions)), never an
edit of a released one.

Status: **draft**. Version 1 is not released until the pairing calls are written and both sides pass the vectors.

## Words

- **Home**: one teamrig install, known by its Ed25519 signing key.
- **Home id**: the SHA-256 of the home's raw 32-byte Ed25519 public key, 32 bytes. A login proves it, since the relay
  checks the login signature against the key it hashes.
- **base64url**: RFC 4648 section 5, with no `=` padding. Every key, id, hash, challenge and token in JSON is written so.
- **Integers** in binary fields are unsigned and big-endian.

## Canonical encoding

Every byte string that is signed, and the envelope itself, is a list of fields in a fixed order, each written as its
length (4 bytes) and then its bytes. Nothing is ever signed as JSON.

```
field   = length(u32) bytes
encoded = field field ... field
```

A reader refuses an input whose fields run past its end, leave bytes after the last field, or hold a field of the wrong
length where the length is fixed.

## Signature labels

Each signed use has its own label, the first field of what is signed, so a signature made for one use never verifies
as another. The labels are ASCII:

| Use | Label |
| --- | --- |
| Relay login | `teamrig relay v1 login` |
| Envelope | `teamrig relay v1 envelope` |

The labels of key announcements, epoch announcements and pairing belong to the envelope's sealed body and are written
with the client's half (see [What the relay never reads](#what-the-relay-never-reads)).

## The envelope

An envelope is the canonical encoding of these ten fields, in this order:

| # | Field | Length | Meaning |
| --- | --- | --- | --- |
| 1 | `v` | 2 | the envelope's protocol version, as the receiving home announced it (never what the relay serves) |
| 2 | `from` | 32 | the sender's home id |
| 3 | `to` | 32 | the recipient's home id |
| 4 | `epoch` | 8 | random, made with the sender's counter store; a restored home starts a new one |
| 5 | `seq` | 8 | counter per (`from`, `to`, `epoch`), only rising |
| 6 | `at` | 8 | the event's first send time, milliseconds since 1970-01-01 UTC |
| 7 | `sealKey` | 16 | the id of the recipient's seal key the body is sealed to |
| 8 | `ephemeral` | 32 | the sender's fresh X25519 public key for this envelope |
| 9 | `sealed` | 1 to 65,536 | the sealed, padded body |
| 10 | `signature` | 64 | Ed25519 by the sender over the canonical encoding of the label `teamrig relay v1 envelope` and fields 1 to 9 |

Fields 1 to 8 are the clear header. The relay reads `v`, `from`, `to`, `epoch` and `seq` and the envelope's size; it
does not verify the signature (it may not know the sender's peers) and cannot open `sealed`. The receiving home
verifies the signature before it parses or decrypts anything.

The relay keeps one copy per (`from`, `to`, `epoch`, `seq`): a post of the same four replaces the stored copy, so a
resend never adds one.

### Receiving an envelope

The relay checks none of the rules below and could re-deliver, hold back or replay mail, so the receiving home holds
them itself, on its own clock. It drops an envelope that breaks one without opening `sealed`, checking in this order:

1. **The sender's key** is the one whose SHA-256 is `from` (`sender-key`), and the signature verifies against it
   (`bad-signature`). Every rule after this reads only signed fields.
2. **`to`** is the receiving home's own id (`not-for-me`). Otherwise a relay could hand one home's mail from a sender
   to another home that also pairs with that sender.
3. **`v`** is the version the receiving home announced to this sender (`version`).
4. **`seq`** is above the highest `seq` the home has taken from (`from`, `epoch`) (`replayed`). The home keeps that
   high-water mark for at least the mail life plus the skew below, so a replayed copy, or a resend of mail already
   taken, is dropped. A sender posts each recipient's envelopes in `seq` order and posts none while an earlier one to
   that recipient is still in its outbox, and the relay answers a fetch oldest first, a replaced copy keeping its
   place, so mail is never taken out of order.
5. **`at`** is no older than the mail life (7 days) plus the skew (10 minutes) (`stale`), and no further ahead than the
   skew (`future`), both against the home's own clock. An action the sealed body gates has its own shorter window on
   `at`, with the state check of the client's half.

`teamrig-relay-time` comes from the relay, the party that could delay mail, so a home never uses it to judge whether a
peer's `at` is fresh. It only helps the home see that its own clock is off, and the home bounds the offset it takes
from it.

The refusal names are the home's own, for its logs and the [vectors](#vectors); none crosses the wire.

## The relay API

HTTPS. A client refuses plain `http` except to `127.0.0.1`, and has no switch that skips certificate checks. Every path
starts with `/v1`, the relay API's own version (see [Versions](#versions)). JSON bodies are UTF-8 with
`content-type: application/json`; envelopes travel as `application/octet-stream`.

Every answer carries `teamrig-relay-time: <ms since 1970-01-01 UTC>`, from which a home records its clock offset.

A refusal is the status below with the body `{"code": "<code>"}` and, for a limit, `"retryAfter": <seconds>`. A code,
never text: a refusal names no file, home or other mailbox.

### Log in

1. `POST /v1/login/challenge` with the body `{}`. Answer `200`:

   ```json
   {"challenge": "<32 random bytes>", "expiresAt": 1765000060000, "versions": {"min": 1, "max": 1}}
   ```

   A challenge is good for 60 seconds and one login. This call needs no token, so the relay limits it per address and
   caps the challenges it holds open (see [Limits](#limits)); past either it answers `429` `rate-limited`.

2. `POST /v1/login`:

   ```json
   {"publicKey": "<32 bytes>", "challenge": "<the challenge>", "origin": "https://relay.example", "signature": "<64 bytes>"}
   ```

   `signature` is Ed25519 by the home's key over the canonical encoding of these four fields:

   | # | Field | Bytes |
   | --- | --- | --- |
   | 1 | label | `teamrig relay v1 login` |
   | 2 | challenge | the 32 challenge bytes |
   | 3 | origin | the relay's origin as the client dialed it, in the form below, UTF-8 |
   | 4 | publicKey | the home's raw 32-byte Ed25519 public key |

   The origin binds the signature to one relay, so a login signed for one relay is no good at another. It is written
   in the WHATWG URL Standard's origin form: scheme and host in lowercase, a non-ASCII host in punycode, the port left
   out when it is the scheme's default, and no path or trailing slash (`https://relay.example`,
   `https://relay.example:8443`). The relay compares the bytes exactly with its configured origin. With the operator's
   admission token set (see [Admission](#admission)), the body also carries `"admissionToken": "<token>"`.

   The relay checks the challenge, then the origin, then the signature, and only then admission, so `not-admitted`
   answers only the holder of the key and nobody can probe which keys are registered. It compares the admission
   token in constant time.

   Answer `200`:

   ```json
   {"token": "<32 random bytes>", "homeId": "<32 bytes>", "expiresAt": 1765003600000}
   ```

   The token is good for one hour, for this home only: every call below sends `authorization: Bearer <token>` and acts
   as the home that logged in. The relay keeps only a hash of each token, compares it in constant time and never logs
   a token. A home taken out of the admission file loses its live tokens at once.

| Status | Code | When |
| --- | --- | --- |
| 400 | `malformed` | a field missing, of the wrong type or the wrong length |
| 401 | `challenge` | the challenge is unknown, used or past its 60 seconds |
| 401 | `bad-signature` | the signature does not verify against `publicKey` |
| 401 | `origin` | `origin` is not this relay's |
| 403 | `not-admitted` | the key is not registered, or the admission token is missing or wrong |
| 429 | `rate-limited` | too many logins from this address |

### Post an envelope

`POST /v1/envelopes` with the envelope's bytes. Answer `201` with `{"replaced": false}`, or `true` when it took the
place of the stored copy of the same (`from`, `to`, `epoch`, `seq`).

| Status | Code | When |
| --- | --- | --- |
| 400 | `malformed` | not an envelope by [The envelope](#the-envelope) |
| 400 | `version` | `v` is outside the versions this relay serves |
| 401 | `token` | no token, or an unknown or expired one |
| 403 | `not-sender` | `from` is not the home that logged in |
| 404 | `no-mailbox` | `to` is not a home this relay admits |
| 413 | `too-large` | the envelope is over the relay's blob cap |
| 429 | `quota` | the home is past its post quota for the hour |
| 429 | `rate-limited` | too many posts from this address |
| 507 | `mailbox-full` | the recipient's mailbox is at its cap |
| 507 | `sender-share` | this sender holds its whole share of the recipient's mailbox |
| 507 | `storage-full` | the relay is at its storage cap |

A refused envelope stays in the sender's outbox; the relay drops nothing it took.

### Fetch

`GET /v1/envelopes`, optionally `?max=<n>`, `n` a decimal from 1 to the relay's fetch cap (see [Limits](#limits)),
else `400` `malformed`. The answer holds only the logged-in home's own mail:

- `204` with no body when the mailbox is empty;
- `200` with `application/octet-stream`: the envelopes, oldest first, each written as its length (u32) and its bytes.
  `teamrig-relay-more: 1` says the mailbox holds more than this answer.

Fetching removes nothing.

### Acknowledge

`POST /v1/acks`:

```json
{"acks": [{"from": "<home id>", "epoch": "<8 bytes>", "seq": "<u64 as a decimal string>", "sha256": "<32 bytes>"}]}
```

Each ack removes the stored copy of (`from`, the logged-in home, `epoch`, `seq`) only when its SHA-256 is `sha256`: a
copy a resend replaced after the fetch stays and is fetched again. Answer `200` with `{"removed": <n>}`. An ack can
reach only the logged-in home's own mailbox: there is no `to` to name.

Each ack's `seq` is a canonical decimal (digits only, no sign, no leading zero, at most 18446744073709551615), its
`epoch` and `sha256` strict base64url of 8 and 32 bytes. An ack that breaks any of these refuses the whole call `400`
`malformed`, and nothing is removed.

### Health

`GET /v1/health`, with no token, answers only that the relay is up: `200` with `{"ok": true}`. Its counters would show
anyone when a small relay's homes are active, so they are the operator's: the same call with
`authorization: Bearer <operator token>` (set at deploy, never logged, compared in constant time), or on a listener
the operator binds to `127.0.0.1`, answers `200` with the counters and no home ids:

```json
{"ok": true, "mailboxes": 2, "envelopes": 14, "bytes": 28672, "oldestAgeSeconds": 840, "loginFailures": 0, "quotaRefusals": 0}
```

### JSON bodies

A JSON body over the relay's JSON body cap is refused `413` `too-large`. A JSON body refuses `400` `malformed` for a
member missing or of the wrong type, a key or hash that is not strict base64url of its length, or a member the call
does not name.

### Pairing

The calls that let `relay pair` and `relay join` find each other by a three-word locator are written here before
version 1 is released.

## Admission

A relay admits either:

- **registered homes** (the default): each line `admit <publicKey>` in the relay's admission file, with the key in
  base64url. `teamrig relay pair` prints that line for the operator to add; or
- **one admission token**, set by the operator at deploy, sent at login, rotated by a redeploy and never logged.

An admitted home has a mailbox; a post to any other `to` is refused `no-mailbox`.

## Limits

The relay's settings, each with a default the README states: the blob cap (the largest envelope), a post quota per
home per hour, a mailbox cap (2,000 envelopes or 5 MB), each sender's share of a recipient's mailbox, a global storage
cap, per-address rates for challenges, logins and posts, a cap on the challenges held open at once, the fetch cap (the
most envelopes one fetch answers) and the JSON body cap. Mail is kept until its recipient acknowledges it or 7 days
pass.

## Versions

- The relay API version is the `/v1` in the path; the relay states the envelope versions it carries in the login
  challenge's `versions`.
- Each side accepts the current version and the one before it, and refuses anything older or newer.
- The envelope `v` between two homes is the one the receiving home announced, signed, at pairing or in a key
  announcement; a relay's `versions` never chooses it.
- A change lands here first as version N+1, with its own vectors; neither side drops N until both have released N+1.

## What the relay sees

Of each envelope, the relay sees `from`, `to`, `epoch`, `seq`, `at` and its size, and of each call the time and the
client's address. From these it can tell who writes to whom, how often and when, but not what.

## What the relay never reads

The seal (X25519, HKDF, AES-256-GCM), the padded body, the event kinds, the receipts and the announcement labels are
between the two homes. They are written in this contract by the client's half, so that teamrig's copy carries them, but
no relay code reads them.

## Vectors

[`vectors/v1.json`](vectors/v1.json) holds `node:crypto` outputs from three homes' fixed Ed25519 seeds (Ed25519 signs
deterministically, so the file is the same on every run):

- `homes`: each seed, raw public key and home id;
- `login`: a login's challenge, origin, public key, signed bytes and signature, which verifies;
- `loginRefusals`: logins that must not verify: signed for another relay's origin, for another challenge, or claimed
  by another home's key;
- `envelope`: an envelope's fields (`seq` and `at` as decimal strings), its signed bytes, signature and bytes;
- `envelopeRefusals`: bytes a reader refuses as `malformed`, each with its reason: `truncated` (cut short),
  `trailing` (bytes after the signature) or `length` (a field outside its length, read before its bytes);
- `signatureRefusals`: envelopes that decode yet whose signature does not verify for the named sender;
- `receiver` and `receiverCases`: home `b`'s state (its id, the version it announced, its clock and the high-water
  `seq` it holds for `a`'s epoch), and envelopes from `a`, each with the sender key it is checked against and the
  refusal of [Receiving an envelope](#receiving-an-envelope) it meets, or `null` for the one `b` takes.

The refusals of the relay API (tokens, mailboxes, limits) join the vectors with the calls that answer them.
`npm run vectors` rewrites the file from [`tools/vectors.ts`](../tools/vectors.ts); a test fails when the file and
the tool differ.
