import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { cleanUrl, redactText, safeLinkTarget, unsafeShape } from './redact.ts';

/** #2473 slice 1, C3: a notice's free text is redacted in order, checked again, and held when it still fails. */
const DEPS = { scanner: new SecretScanner(), hostNames: ['buildbox'] };
const TOKEN = `ghp_${'a1B2'.repeat(9)}`;
// Private-shape fixtures are assembled at runtime so this file never holds a literal the scrub would flag.
const join = (...parts: string[]): string => parts.join('');
const BACKSLASH = '\\';
const MAIL = join('sam', '@', 'acme.io');
const HOME = join('/', 'home/sam/notes.md');
const WIN = join('C:', BACKSLASH, 'Users', BACKSLASH, 'sam', BACKSLASH, 'x.txt');
const LAN = ['10', '1', '2', '3'].join('.');
const LAN_URL = join('https://', ['10', '0', '0', '1'].join('.'), '/x');
const CORP = join('db.', 'corp');

describe('redactText (#2473 C3)', () => {
  it('cuts each shape: a secret, URL user info and query values, absolute paths, e-mails and host names', () => {
    const cases: [string, string][] = [
      [`token ${TOKEN} here`, 'token [redacted'],
      ['see https://github.com/a/b?q=abc&x=1#frag now', 'see https://github.com/a/b?q=redacted&x=redacted now'],
      [`read ${HOME}, then /srv/app/x.`, 'read [path], then [path].'],
      ['in ~/work/a and ~sam/b', 'in [path] and [path]'],
      [`on ${WIN}`, 'on [path]'],
      [`ask ${MAIL}`, 'ask [email]'],
      [`at ${LAN} or fe80:0:0:0:1:2:3:4 or ${CORP}`, 'at [host] or [host] or [host]'],
      ['ssh to buildbox please', 'ssh to [host] please'],
    ];
    for (const [text, want] of cases) {
      const out = redactText(text, DEPS);
      assert.ok(out.startsWith(want) || out === want, `${text} -> ${out}`);
      assert.equal(unsafeShape(out, DEPS), undefined, out);
    }
  });

  it('leaves plain words, a lone slash command, versions, times and relative paths alone', () => {
    for (const text of ['merge #639 at 17:05:22 on 0.519.0', 'type /clear then go', 'src/chat/notice.ts and a/b', 'https://github.com/teamrig/teamrig/pull/1']) {
      assert.equal(redactText(text, DEPS), text);
      assert.equal(unsafeShape(text, DEPS), undefined, text);
    }
  });

  it('cuts a URL with user info whole, never half as an e-mail', () => {
    for (const url of [join('https://sam:secret', '@', 'host.example.org/x'), join('https://sam', '@', 'host.example.org/x')]) {
      const out = redactText(url, DEPS);
      assert.ok(!out.includes('sam') && !out.includes('secret') && !out.includes('[email]'), out);
    }
  });

  it('names the shape a text still holds, never the text (fail closed)', () => {
    assert.match(unsafeShape(`x ${TOKEN}`, DEPS) ?? '', /^a secret shape/);
    assert.equal(unsafeShape(`mail ${MAIL}`, DEPS), 'a private shape (e-mail address)');
    assert.equal(unsafeShape('see /srv/app/x', DEPS), 'an absolute path');
    assert.equal(unsafeShape('see https://x.example.org/a?k=v', DEPS), 'a URL with user info, a query value or a fragment');
    assert.equal(unsafeShape('on buildbox', DEPS), "the machine's host name");
    assert.ok(!(unsafeShape(`x ${TOKEN}`, DEPS) ?? '').includes(TOKEN));
  });
});

describe('a link target (#2473)', () => {
  it('goes as an https URL with no user info, query value or fragment', () => {
    assert.equal(safeLinkTarget(join('https://u:p', '@', 'github.com/a?b=c#d'), DEPS), 'https://github.com/a?b=redacted');
    assert.equal(cleanUrl('ftp://x.example.org/'), undefined);
  });

  it('is left out when it is not https or still fails the check', () => {
    for (const target of ['http://github.com/a', 'not a url', join('https://', CORP, '/x'), LAN_URL, 'https://buildbox/x', `https://github.com/${TOKEN}`]) {
      assert.equal(safeLinkTarget(target, DEPS), undefined, target);
    }
  });
});
