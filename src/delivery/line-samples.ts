import type { Files } from '../core/files.ts';
import { isLineSample, type LineSample } from './line-sample.ts';

/** The line samples' file in the delivery folder (T4266): one JSON line a minute, while the dispatcher runs. */
export const LINE_SAMPLES_FILE = 'line-samples.jsonl';

/** The samples rolled out of {@link LINE_SAMPLES_FILE}, the day before it. */
export const LINE_SAMPLES_ROLLED_FILE = 'line-samples.1.jsonl';

/**
 * How long one file holds samples before it rolls: once its first sample is older, it becomes the rolled file, the
 * last rolled one dropped. The two files hold between one and two days, at about 300 bytes a minute, so the file
 * stays small and a day's samples are always there to read.
 */
export const LINE_SAMPLES_ROLL_MS = 24 * 60 * 60 * 1000;

/** The bytes read from a file's start to find its first sample: far more than one sample's line. */
const FIRST_LINE_BYTES = 4096;

/**
 * The rolling file of line samples. Only the dispatcher of the delivery folder writes it, one at a time, so a roll
 * never races another writer.
 */
export class LineSamples {
  private readonly files: Files;
  private readonly path: string;
  private readonly rolled: string;

  constructor(files: Files, path: string, rolled: string) {
    this.files = files;
    this.path = path;
    this.rolled = rolled;
  }

  /**
   * Adds `sample`, rolling the file first when its first sample is a day older than this one, or its first line is
   * no sample (a hand edit): a file with no first time would never roll.
   */
  async add(sample: LineSample): Promise<void> {
    const head = await this.files.readHead(this.path, FIRST_LINE_BYTES);
    if (head !== undefined && head !== '') {
      const [first] = samplesOf(head.split('\n', 1)[0] ?? '');
      if (first === undefined || Date.parse(sample.at) - Date.parse(first.at) >= LINE_SAMPLES_ROLL_MS) {
        await this.files.remove(this.rolled);
        await this.files.move(this.path, this.rolled);
      }
    }
    await this.files.append(this.path, `${JSON.stringify(sample)}\n`);
  }

  /** Every sample of both files, oldest first; a line that is no sample (a cut last line, another format) is skipped. */
  async read(): Promise<LineSample[]> {
    const texts = [await this.files.read(this.rolled), await this.files.read(this.path)];
    return texts.flatMap((text) => samplesOf(text ?? ''));
  }
}

function samplesOf(text: string): LineSample[] {
  return text.split('\n').flatMap((line) => {
    if (line.trim() === '') {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(line);
      return isLineSample(parsed) ? [parsed] : [];
    } catch {
      return [];
    }
  });
}
