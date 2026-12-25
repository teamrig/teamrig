/**
 * Shapes of private data that name no private term: a path inside a user's home folder, an e-mail address, an IPv4
 * address and an internal host name. The repository scrub refuses them in a commit, and text teamrig posts to an
 * issue host is refused for them, so both agree on what counts as private.
 */
export interface PrivateShape {
  readonly id: string;
  readonly description: string;
  /** Global, so every match in a text is read. */
  readonly pattern: RegExp;
  /** True for a harmless match, such as a placeholder user or a documentation address. */
  readonly isAllowed?: (match: RegExpExecArray) => boolean;
}

const PLACEHOLDER_USERS = new Set(['you', 'user', 'username', 'me', 'name', 'runner', 'example', 'someone']);
const ALLOWED_EMAILS = new Set(['noreply@anthropic.com', 'git@github.com', 'noreply@github.com']);
const ALLOWED_EMAIL_DOMAINS = ['example.com', 'example.org', 'example.net', 'users.noreply.github.com'];
const ALLOWED_IPV4 = /^(?:127\.0\.0\.1|0\.0\.0\.0|192\.0\.2\.\d+|198\.51\.100\.\d+|203\.0\.113\.\d+)$/;
/**
 * The RFC 1918 blocks as CIDR. Network documents, firewall rules and code comments name them this way, and a whole
 * block says nothing of the network in use; a narrower block or an address inside one does, so those still match.
 */
const WHOLE_PRIVATE_BLOCKS = ['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16'];
/** What makes the text after a block's prefix part of it: a longer prefix, a decimal, a further path part. */
const PREFIX_GOES_ON = /^(?:[\p{L}\p{N}_/]|\.\p{N})/u;
const OCTET = '(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)';

function isAllowedEmail(match: RegExpExecArray): boolean {
  const address = match[0].toLowerCase();
  const domain = (match[1] ?? '').toLowerCase();
  return (
    ALLOWED_EMAILS.has(address) ||
    ALLOWED_EMAIL_DOMAINS.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`))
  );
}

function isWholePrivateBlock({ input, index }: RegExpExecArray): boolean {
  const block = WHOLE_PRIVATE_BLOCKS.find((cidr) => input.startsWith(cidr, index));
  return block !== undefined && !PREFIX_GOES_ON.test(input.slice(index + block.length));
}

/** Every private shape, in the order a check reports them. */
export const PRIVATE_SHAPES: readonly PrivateShape[] = [
  {
    id: 'home-path',
    description: 'absolute path inside a user home folder',
    pattern: /(?:\b[A-Za-z]:[\\/]+Users[\\/]+|(?<![\w.~$])\/(?:Users|home)\/)([^\\/\s"'`<>{}$%*]+)/g,
    isAllowed: (match) => PLACEHOLDER_USERS.has((match[1] ?? '').toLowerCase()),
  },
  {
    id: 'email',
    description: 'e-mail address',
    // 64 characters is the longest local part an address may have. The bound keeps a long run with no `@` linear to
    // read; an over-long run before an `@` still matches, from its last 64 characters.
    pattern: /[A-Za-z0-9._%+-]{1,64}@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g,
    isAllowed: isAllowedEmail,
  },
  {
    id: 'ipv4',
    description: 'IPv4 address outside the loopback and documentation ranges',
    pattern: new RegExp(`(?<!\\w|\\d\\.)${OCTET}(?:\\.${OCTET}){3}(?!\\w|\\.\\d)`, 'g'),
    isAllowed: (match) => ALLOWED_IPV4.test(match[0]) || isWholePrivateBlock(match),
  },
  {
    id: 'internal-host',
    description: 'internal host name',
    // 63 characters is the longest label a host name may have, so a longer unbroken run before the ending is none. The
    // bounds keep a long run of labels linear to read; a name of more labels still matches, from its last ones.
    pattern: /\b[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63}){0,8}\.(?:internal|intranet|corp)\b/g,
  },
];

/** The first shape `text` holds a match of that its allow check does not let through, or undefined when none. */
export function privateShapeIn(text: string): PrivateShape | undefined {
  return PRIVATE_SHAPES.find((shape) => {
    for (const match of text.matchAll(new RegExp(shape.pattern))) {
      if (match[0] !== '' && shape.isAllowed?.(match) !== true) {
        return true;
      }
    }
    return false;
  });
}
