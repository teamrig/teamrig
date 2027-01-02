/** A character a name goes on with, so `host/owner/name` is not found in `host/owner/names`. */
const NAME_CHAR = /[\p{L}\p{N}_-]/u;

/** Whether `text` holds one of `names` as a whole name, any case. */
export function namesOneOf(text: string, names: Iterable<string>): boolean {
  const searched = text.toLowerCase();
  return [...names].some((name) => name !== '' && holdsName(searched, name.toLowerCase()));
}

function holdsName(text: string, name: string): boolean {
  for (let at = text.indexOf(name); at !== -1; at = text.indexOf(name, at + 1)) {
    if (!NAME_CHAR.test(text.charAt(at - 1)) && !NAME_CHAR.test(text.charAt(at + name.length))) {
      return true;
    }
  }
  return false;
}
