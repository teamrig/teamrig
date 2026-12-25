import type { SocialCheck, SocialPort, SocialPost, SocialPublish } from '../plugin-api/index.ts';

/**
 * A social connector held in memory (#3933): it records each post it is asked to publish and answers each call as a
 * spec sets it, so every rule of posting runs without a network. By default a post fits, `check` is ready, and each
 * `publish` is published at the next address.
 */
export class FakeSocial implements SocialPort {
  /** The posts published, in order. */
  readonly published: SocialPost[] = [];
  /** Every post `publish` was called with, whatever it answered: a spec counts these to prove there was no resend. */
  readonly attempts: SocialPost[] = [];
  /** How many times `check` ran. */
  checks = 0;
  private checkAnswer: SocialCheck = { kind: 'ready', account: 'some-account' };
  private readonly publishAnswers: SocialPublish[] = [];
  private misfits: readonly string[] = [];

  /** From now on, `check` answers `answer`. */
  checksAs(answer: SocialCheck): this {
    this.checkAnswer = answer;
    return this;
  }

  /** The next publishes answer these, in order; after them, posts are published again. */
  answersNext(...answers: SocialPublish[]): this {
    this.publishAnswers.push(...answers);
    return this;
  }

  /** From now on, every post has these problems. */
  fitsNot(...problems: string[]): this {
    this.misfits = problems;
    return this;
  }

  readonly problems = (): readonly string[] => this.misfits;

  readonly check = (): Promise<SocialCheck> => {
    this.checks += 1;
    return Promise.resolve(this.checkAnswer);
  };

  readonly publish = (post: SocialPost): Promise<SocialPublish> => {
    this.attempts.push(post);
    const answer = this.publishAnswers.shift();
    if (answer !== undefined && answer.kind !== 'published') {
      return Promise.resolve(answer);
    }
    this.published.push(post);
    return Promise.resolve(answer ?? { kind: 'published', url: `https://network.example/posts/${this.published.length}` });
  };
}
