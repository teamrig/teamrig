import { isUnsupported, type HostPorts, type ToolCallShape, type TranscriptReader } from '../ports/host/index.ts';
import { quietWorld } from './quiet-world.ts';

/** The shipped host's ports, as a quiet world's run on `platform` carries them. */
function shippedPorts(platform: NodeJS.Platform): HostPorts {
  return quietWorld().host({ env: {}, platform });
}

/**
 * The shipped host's transcript reader, as a quiet world's run carries it: a spec of a reader of transcript lines
 * reads its lines through this, never through an adapter's own file. A host that cannot read transcripts fails
 * the spec with its reason.
 */
export function shippedTranscripts(): TranscriptReader {
  const { transcripts } = shippedPorts('linux');
  if (isUnsupported(transcripts)) {
    throw new Error(`the shipped host reads no transcripts: ${transcripts.notice}`);
  }
  return transcripts;
}

/** The shipped host's tool-call shape, as `shippedTranscripts` gives its reader; a host that shapes none fails the spec. */
export function shippedToolCall(): ToolCallShape {
  const { toolCall } = shippedPorts('linux');
  if (isUnsupported(toolCall)) {
    throw new Error(`the shipped host shapes no tool call: ${toolCall.notice}`);
  }
  return toolCall;
}

/**
 * The skill a file is in, as the shipped host's paths tell it on `platform` (default linux); a host that tells no
 * skill folder fails the spec.
 */
export function shippedSkillOf(platform: NodeJS.Platform = 'linux'): (path: string) => string | undefined {
  const { paths } = shippedPorts(platform);
  const skillOf = isUnsupported(paths) ? undefined : paths.skillOf;
  if (skillOf === undefined) {
    throw new Error('the shipped host tells no skill folder');
  }
  return skillOf;
}
