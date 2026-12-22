import { absoluteWriteOf, isWritePlace, type StateWriteSet } from '../core/write-places.ts';
import type { EditCall, HookEvent, HookReply } from '../ports/host/index.ts';
import { refusal } from './permission.ts';

export { isWritePlace as isDeliveryPlace } from '../core/write-places.ts';
export { deliveryWritePlacesOf } from '../delivery/write-places.ts';

/**
 * The state write guard (#2806): the delivery queue runs what its own files say and the chat outbox sends what
 * it holds, so only the teamrig CLI writes them. The guard refuses a session's file tool writing a place of any set it
 * is handed. The module whose files a set holds builds it, its refusal's words included (src/delivery/write-places.ts,
 * src/chat/places.ts), so another kind of state file is another set, not another guard. It reads only the call, so a
 * script still reaches the files.
 */

/** The delivery queue's places, one set of the guard's. */
export type DeliveryWritePlaces = StateWriteSet;

/** The event's file-tool call, the only kind the guard reads; undefined for any other call. */
function editCallOf(event: HookEvent): EditCall | undefined {
  const { call } = event;
  return call?.kind === 'edit' ? call : undefined;
}

/** Whether the call is a file tool's write of a named file: any other call needs no team config. */
export function writesAFile(event: HookEvent): boolean {
  return editCallOf(event)?.files.some(({ path }) => path !== undefined) ?? false;
}

/** The guarded file a call writes, as the call names it, with its set and the reason's words for it. */
interface StateWrite {
  readonly path: string;
  readonly set: StateWriteSet;
  readonly reach: string;
}

/** The first guarded file the call writes; undefined when it writes none. */
function stateWriteOf(event: HookEvent, sets: readonly StateWriteSet[]): StateWrite | undefined {
  const call = editCallOf(event);
  if (call === undefined) {
    return undefined;
  }
  for (const { path } of call.files) {
    const set = path === undefined ? undefined : sets.find((each) => isWritePlace(absoluteWriteOf(path, event.cwd), each));
    if (path !== undefined && set !== undefined) {
      return { path, set, reach: `this ${call.name} writes ${path}, ${set.what}` };
    }
  }
  return undefined;
}

/** What in the call writes a file of one of `sets`, for the reason; undefined when nothing does. */
export function deliveryWriteReach(event: HookEvent, ...sets: readonly StateWriteSet[]): string | undefined {
  return stateWriteOf(event, sets)?.reach;
}

/** The guard's reply to a call: a refusal in the set's words, naming the file, when it writes one of `sets`, else none. */
export function deliveryWriteGuardReply(event: HookEvent, ...sets: readonly StateWriteSet[]): HookReply | undefined {
  const write = stateWriteOf(event, sets);
  return write === undefined ? undefined : refusal(`teamrig ${write.set.guard}: ${write.reach}. ${write.set.why}`, [write.path]);
}
