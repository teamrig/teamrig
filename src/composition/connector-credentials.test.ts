import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { declaration as jira } from '../adapters/connectors/jira/declaration.ts';
import { declaration as local } from '../adapters/connectors/local/declaration.ts';
import { credentialName } from '../adapters/connectors/jira/site.ts';
import { OAUTH_CREDENTIAL_PREFIX } from '../core/credentials.ts';
import type { ConnectorDeclaration } from '../plugin-api/index.ts';
import { credentialsOf, declaredCredential } from './connector-credentials.ts';
import { SHIPPED_CONNECTOR_DECLARATIONS } from './connector-switches.ts';

const namesOf = (section: Readonly<Record<string, unknown>>): readonly string[] => credentialsOf(jira, section).map((credential) => credential.name);

describe('the credentials a connector declares (T7386)', () => {
  it('are named as the Jira connector and the OAuth store name them', () => {
    assert.deepEqual(namesOf({ site: 'acme' }), [credentialName('acme'), `${OAUTH_CREDENTIAL_PREFIX}acme`]);
  });

  it('read the section value as the connector does, trimmed and in lower case', () => {
    assert.deepEqual(namesOf({ site: ' Acme ' }), namesOf({ site: 'acme' }));
  });

  it('are none for a section with no value, or one that is no single host label', () => {
    for (const site of [undefined, 7, '', 'acme.example', 'a/b', 'acme prod', '-acme', 'x'.repeat(64)]) {
      assert.deepEqual(namesOf({ site }), [], String(site));
    }
  });

  it('are none for a connector that declares none', () => {
    assert.deepEqual(credentialsOf(local, { site: 'acme' }), []);
  });
});

describe('the credential a full name is (T7386)', () => {
  it('finds the one a shipped connector reads, with its own page to revoke it on', () => {
    for (const credential of credentialsOf(jira, { site: 'acme' })) {
      assert.deepEqual(declaredCredential(credential.name, SHIPPED_CONNECTOR_DECLARATIONS), credential);
    }
  });

  it('takes the longest start, within a connector and between two', () => {
    const [, oauth] = credentialsOf(jira, { site: 'acme' });
    assert.equal(declaredCredential(`${OAUTH_CREDENTIAL_PREFIX}acme`, SHIPPED_CONNECTOR_DECLARATIONS)?.what, oauth?.what);
    const other: ConnectorDeclaration = { ...jira, id: 'jira-lab', name: 'Jira Lab' };
    for (const declarations of [[jira, other], [other, jira]]) {
      assert.equal(declaredCredential('teamrig-jira-lab-acme', declarations)?.connector, 'Jira Lab');
    }
  });

  it('is none for a name no connector reads', () => {
    for (const name of ['', 'teamrig-jira', 'teamrig-jira-', 'teamrig-jira-Acme', 'teamrig-jira-acme.example', 'teamrig-github-acme', 'teamrig-owner', 'git:https://example.com', ' teamrig-jira-acme']) {
      assert.equal(declaredCredential(name, SHIPPED_CONNECTOR_DECLARATIONS), undefined, name);
    }
  });
});
