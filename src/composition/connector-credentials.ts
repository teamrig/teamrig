import { isHostLabel } from '../core/host-label.ts';
import { stringField, type JsonRecord } from '../core/guards.ts';
import type { ConnectorCredential, ConnectorDeclaration } from '../plugin-api/index.ts';

/** A connector's credential by the full name the operating system's store holds it under. */
export interface NamedCredential {
  readonly name: string;
  /** The name of the connector that reads it, as a person knows the tool. */
  readonly connector: string;
  readonly what: string;
  readonly revokeAt: string;
}

/**
 * The credentials `declaration`'s connector reads for its config `section`, saved or not. A value that is no single
 * host label names none: held to that shape, a section can spell no other program's entry in the store.
 */
export function credentialsOf(declaration: ConnectorDeclaration, section: JsonRecord): readonly NamedCredential[] {
  return (declaration.credentials ?? []).flatMap((credential) => {
    const value = stringField(section, credential.configKey)?.trim().toLowerCase();
    return value !== undefined && isHostLabel(value) ? [named(declaration, credential, `${startOf(declaration, credential)}${value}`)] : [];
  });
}

/**
 * The credential the full name `name` is, of those `declarations` list; undefined for a name none of them reads. The
 * longest start wins, so `teamrig-<id>-oauth-acme` is the OAuth sign-in of `acme`, never the token of an `oauth-acme`.
 */
export function declaredCredential(name: string, declarations: readonly ConnectorDeclaration[]): NamedCredential | undefined {
  const fits = declarations.flatMap((declaration) =>
    (declaration.credentials ?? []).flatMap((credential) => {
      const start = startOf(declaration, credential);
      return name.startsWith(start) && isHostLabel(name.slice(start.length)) ? [{ start, credential: named(declaration, credential, name) }] : [];
    }),
  );
  return fits.sort((a, b) => b.start.length - a.start.length)[0]?.credential;
}

function startOf(declaration: ConnectorDeclaration, credential: ConnectorCredential): string {
  return `teamrig-${declaration.id}-${credential.prefix ?? ''}`;
}

function named(declaration: ConnectorDeclaration, { what, revokeAt }: ConnectorCredential, name: string): NamedCredential {
  return { name, connector: declaration.name, what, revokeAt };
}
