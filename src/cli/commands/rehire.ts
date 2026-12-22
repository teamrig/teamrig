import type { HiringConfig } from '../../config/types.ts';
import { errorMessage } from '../../core/guards.ts';
import type { TeamPaths } from '../../core/home.ts';
import { PlainLogFile } from '../../core/log-file.ts';
import { lastHostSessionOf } from '../../inbox/marks.ts';
import { JsonlMarkLog } from '../../inbox/store.ts';
import { resumeVerdict, type ResumeVerdict } from '../../hiring/rehire.ts';
import type { RetireRecord } from '../../hiring/record.ts';
import { readContextTokens } from '../../refresh/usage.ts';
import { contextSourceIfTold, hostNameOf, sessionTranscriptsOf, tailOfTranscript, transcriptSourceOf } from '../host.ts';
import type { CliRuntime } from '../runtime.ts';

/**
 * Measures whether rehired session `id` resumes its last host session in `project`: that session is the
 * one that last read its inbox, its transcript the one the host resumes it from in `project`, its idle time that
 * file's last change and its size the context at its last turn. A failed measure starts it fresh, with why.
 */
export async function resumeVerdictOf(runtime: CliRuntime, paths: TeamPaths, hiring: HiringConfig, id: string, project: string): Promise<ResumeVerdict> {
  try {
    const { marks } = await new JsonlMarkLog(new PlainLogFile(runtime.files, paths.inboxMarks)).read();
    return await hostSessionVerdict(runtime, hiring, lastHostSessionOf(marks, id), project);
  } catch (error) {
    return unmeasured(error, hostNameOf(runtime));
  }
}

/** Whether host session `hostSession` (undefined: none on record) in `project` is small and recent enough to resume. */
export async function hostSessionVerdict(runtime: CliRuntime, hiring: HiringConfig, hostSession: string | undefined, project: string): Promise<ResumeVerdict> {
  try {
    const last = hostSession === undefined ? undefined : await lastSessionOf(runtime, hostSession, project);
    return resumeVerdict({ host: hostNameOf(runtime), hostSession, changedAt: last?.changedAt, tokens: last?.tokens }, hiring, runtime.clock.now());
  } catch (error) {
    return unmeasured(error, hostNameOf(runtime));
  }
}

function unmeasured(error: unknown, host: string): ResumeVerdict {
  return { kind: 'fresh', detail: `its last ${host} session could not be measured: ${errorMessage(error)}` };
}

/** A host session's transcript, when it last changed and the context at its last turn. */
export interface LastSession {
  readonly transcript: string;
  /** Epoch ms; undefined when the transcript is not there. */
  readonly changedAt: number | undefined;
  /** Undefined when the transcript is not there or its last turn could not be read. */
  readonly tokens: number | undefined;
}

/**
 * Measures host session `hostSession` at the transcript the host resumes it from in `project`; undefined when there
 * is none, so it cannot be resumed there. It throws when a read fails.
 */
export async function lastSessionOf(runtime: CliRuntime, hostSession: string, project: string): Promise<LastSession | undefined> {
  const transcript = await sessionTranscriptsOf(runtime).resumeFileOf(project, hostSession);
  return transcript === undefined ? undefined : measureTranscript(runtime, transcript);
}

/** Measures the session transcript at `transcript`, in whatever folder it sits. It throws when a read fails. */
export async function measureTranscript(runtime: CliRuntime, transcript: string): Promise<LastSession> {
  const reader = transcriptSourceOf(runtime);
  const changedAt = await reader.changedAt(transcript);
  const source = contextSourceIfTold(runtime);
  const tokens =
    changedAt === undefined || source === undefined
      ? undefined
      : await readContextTokens(source, { readTail: (path, maxBytes) => tailOfTranscript(reader, path, maxBytes) }, transcript);
  return { transcript, changedAt, tokens };
}

/** How a fresh open starts: a rehired session's on the handover its retire left, when it left one; any other's plainly. */
export function freshOpenOf(from: RetireRecord | undefined): string {
  return from?.handover === undefined ? 'open it fresh' : 'open it fresh on its handover';
}
