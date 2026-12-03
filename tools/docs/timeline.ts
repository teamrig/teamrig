/**
 * One CSS animation clock for a drawn picture. Every moving part gets a class (`a0`, `a1`, ...) whose keyframes sit on
 * the same clock, so the parts stay in step without any script. Each class's own style (outside its animation) is the
 * part's state at the clock's `rest` moment: the still picture. The motions: `show` (fade in and out), `slide` (typing
 * steps), `pop` (grow in), `draw` (a line drawn from its start) and `steps` (eased moves between held transforms, such
 * as a camera).
 *
 * A picture either stands still or plays once (its `Playback`): most README pictures are read, not watched, and a loop
 * that never stops pulls the eye from the text (owner, T6410). A still picture writes only the classes' still states,
 * with no keyframes. A picture that plays once runs its story from 0 to `rest` and stays on the still; motion turned
 * off (`prefers-reduced-motion`) shows the still at once.
 */

export interface Clock {
  /** The story's length, in seconds: no part's moves may run past it. */
  readonly loop: number;
  /** When a part shown "to the end" hides again. */
  readonly end: number;
  /** The moment the still picture shows, and when a picture that plays once stops. */
  readonly rest: number;
}

/** `still` draws the picture at its rest moment; `once` plays the story up to the rest moment and holds it. */
export type Playback = 'still' | 'once';

/** `rise` fades a part in while it moves up a few pixels; `fade` only fades it. */
export type Motion = 'rise' | 'fade';

export interface ShowOptions {
  /** When the part hides again; the clock's end unless given. */
  readonly to?: number;
  readonly motion?: Motion;
}

export interface PopOptions {
  /** When the part fades out; the clock's end unless given. */
  readonly to?: number;
  /** How far past full size the part grows before it settles; 1.15 unless given. */
  readonly overshoot?: number;
}

export interface DrawOptions {
  /** When the line fades out; the clock's end unless given. */
  readonly to?: number;
  /** How long the line takes to draw, in seconds; 0.35 unless given. */
  readonly duration?: number;
}

/** Text typed one character per step: a part slides right one step per character, then snaps back. */
export interface TypingSegment {
  /** When the first character appears, in seconds. */
  readonly from: number;
  /** How long the whole text takes to type. */
  readonly duration: number;
  /** The number of characters, one step each. */
  readonly chars: number;
  /** When the text is sent and the part snaps back. */
  readonly reset: number;
}

/** One move of a stepped part: at `at` it eases to `value` (a CSS transform) over `duration` seconds and holds it. */
export interface TransformStop {
  readonly at: number;
  readonly duration: number;
  readonly value: string;
}

/** A shown part fades in over this many seconds, and out over as many. */
export const FADE = 0.3;
/** A slid part holds its far position until this many seconds before it snaps back. */
const SNAP = 0.02;
/** How far a rising part moves up as it fades in, in pixels. */
const RISE = 5;
/** A popped part reaches its overshoot this many seconds after it starts, and settles at full size by POP_SETTLE. */
const POP_PEAK = 0.22;
const POP_SETTLE = 0.4;
/** The easing of a stepped part's moves: a quick start and a soft landing. */
const EASE = 'animation-timing-function:cubic-bezier(.45,0,.25,1)';
/** Motion turned off shows the still at once. */
export const REDUCED_MOTION = '@media (prefers-reduced-motion:reduce){*{animation:none!important}}';

/** One keyframe: the moments it holds, in seconds, and its declarations. */
interface Frame {
  readonly at: readonly number[];
  readonly css: string;
}

/** A part's class: `extra` opens its rule, `still` is its state at rest, `last` its final keyframe when it plays. */
interface Ending {
  readonly extra?: string;
  readonly still: string;
  readonly last: string;
}

export class Timeline {
  private readonly clock: Clock;
  private readonly playback: Playback;
  private readonly rules: string[] = [];
  private count = 0;

  constructor(clock: Clock, playback: Playback) {
    if (!(clock.rest > 0 && clock.rest < clock.end && clock.end < clock.loop)) {
      throw new RangeError(`a clock needs 0 < rest < end < loop, not rest ${clock.rest}, end ${clock.end}, loop ${clock.loop}`);
    }
    this.clock = clock;
    this.playback = playback;
  }

  /** A moment as a keyframe stop of the story, which plays up to the rest moment. */
  private pct(seconds: number): string {
    return seconds === 0 ? '0%' : `${((seconds / this.clock.rest) * 100).toFixed(3)}%`;
  }

  private nextName(): string {
    const name = `a${this.count}`;
    this.count += 1;
    return name;
  }

  /** True when the still moment falls in [from, to). */
  private shownAtRest(from: number, to: number): boolean {
    return from <= this.clock.rest && this.clock.rest < to;
  }

  /**
   * Writes a part's class: its still state alone, or, when the picture plays once, keyframes over [0, rest] (moments
   * from the rest moment on are dropped) that end on `last`, run once over the rest moment's seconds.
   */
  private emit(name: string, frames: readonly Frame[], { extra = '', still, last }: Ending): void {
    if (this.playback === 'still') {
      if (extra + still !== '') this.rules.push(`.${name}{${extra}${still}}`);
      return;
    }
    const kept = frames.flatMap((frame) => {
      const at = frame.at.filter((seconds) => seconds < this.clock.rest);
      return at.length === 0 ? [] : [`${at.map((seconds) => this.pct(seconds)).join(',')}{${frame.css}}`];
    });
    const declarations = [still, `animation:${name} ${this.clock.rest}s linear`].filter((part) => part !== '').join(';');
    this.rules.push(`@keyframes ${name}{${kept.join('')}100%{${last}}}`, `.${name}{${extra}${declarations}}`);
  }

  /**
   * A class that shows its part from `from` until `to` (fading in and out) and hides it otherwise. Its still state
   * is shown when `rest` falls in [from, to). Throws when the window is too short to fade in and out, or does not
   * sit inside the clock, since its keyframes would then not ascend.
   */
  show(from: number, { to = this.clock.end, motion = 'rise' }: ShowOptions = {}): string {
    if (!(from > 0 && from + 2 * FADE < to && to < this.clock.loop)) {
      throw new RangeError(`a part shown from ${from}s to ${to}s needs more than ${2 * FADE}s inside the ${this.clock.loop}s story`);
    }
    const name = this.nextName();
    const off = motion === 'rise' ? `opacity:0;transform:translateY(${RISE}px)` : 'opacity:0';
    const on = motion === 'rise' ? 'opacity:1;transform:translateY(0)' : 'opacity:1';
    const shown = this.shownAtRest(from, to);
    const frames: Frame[] = [
      { at: [0, from], css: off },
      { at: [from + FADE, to - FADE], css: on },
      { at: [to], css: off },
    ];
    this.emit(name, frames, { still: `opacity:${shown ? 1 : 0}`, last: shown ? on : off });
    return name;
  }

  /**
   * A class that slides its part right by `width` pixels per character, in steps, during each segment, holds it
   * there and snaps it back at the segment's reset. Its still state is unmoved. Throws on segments that overlap,
   * leave the clock or type no character.
   */
  slide(segments: readonly TypingSegment[], width: number): string {
    let after = 0;
    for (const segment of segments) {
      const fits = Number.isInteger(segment.chars) && segment.chars > 0 && segment.from > after && segment.from + segment.duration < segment.reset - SNAP && segment.reset < this.clock.loop;
      if (!fits) throw new RangeError(`a typing segment from ${segment.from}s (${segment.chars} characters, reset ${segment.reset}s) does not fit after ${after}s`);
      after = segment.reset;
    }
    const name = this.nextName();
    const frames: Frame[] = [{ at: [0], css: 'transform:translateX(0)' }];
    for (const segment of segments) {
      frames.push(
        { at: [segment.from], css: `transform:translateX(0);animation-timing-function:steps(${segment.chars},end)` },
        { at: [segment.from + segment.duration, segment.reset - SNAP], css: `transform:translateX(${(segment.chars * width).toFixed(1)}px)` },
        { at: [segment.reset], css: 'transform:translateX(0)' },
      );
    }
    this.emit(name, frames, { still: '', last: 'transform:translateX(0)' });
    return name;
  }

  /**
   * A class that pops its part in at `from` (growing from small past `overshoot`, then settling at full size,
   * scaled about its own centre) and fades it out at `to`. Its still state is shown when `rest` falls in
   * [from, to). Throws when the window is too short to pop in and fade out, or does not sit inside the clock.
   */
  pop(from: number, { to = this.clock.end, overshoot = 1.15 }: PopOptions = {}): string {
    if (!(from > 0 && from + POP_SETTLE < to - FADE && to < this.clock.loop)) {
      throw new RangeError(`a part popped in at ${from}s and out at ${to}s needs more than ${POP_SETTLE + FADE}s inside the ${this.clock.loop}s story`);
    }
    const name = this.nextName();
    const opacity = `opacity:${this.shownAtRest(from, to) ? 1 : 0}`;
    const frames: Frame[] = [
      { at: [0, from], css: 'opacity:0;transform:scale(.2)' },
      { at: [from + POP_PEAK], css: `opacity:1;transform:scale(${overshoot})` },
      { at: [from + POP_SETTLE, to - FADE], css: 'opacity:1;transform:scale(1)' },
      { at: [to], css: 'opacity:0;transform:scale(1)' },
    ];
    this.emit(name, frames, { extra: 'transform-box:fill-box;transform-origin:center;', still: opacity, last: `${opacity};transform:scale(1)` });
    return name;
  }

  /**
   * A class that draws a line from its start over `duration` seconds from `from`, and fades it out at `to`. The
   * line's `stroke-dasharray` must be `length`, the line's length or more. Its still state is shown when `rest`
   * falls in [from, to). Throws when the line is not drawn before it starts to fade, or the window leaves the clock.
   */
  draw(from: number, length: number, { to = this.clock.end, duration = 0.35 }: DrawOptions = {}): string {
    if (!(length > 0 && from > 0 && duration > 0 && from + duration < to - FADE && to < this.clock.loop)) {
      throw new RangeError(`a ${length}px line drawn from ${from}s for ${duration}s and gone at ${to}s does not fit the ${this.clock.loop}s story`);
    }
    const name = this.nextName();
    const opacity = `opacity:${this.shownAtRest(from, to) ? 1 : 0}`;
    const frames: Frame[] = [
      { at: [0, from], css: `stroke-dashoffset:${length};opacity:1` },
      { at: [from + duration, to - FADE], css: 'stroke-dashoffset:0;opacity:1' },
      { at: [to], css: 'stroke-dashoffset:0;opacity:0' },
    ];
    this.emit(name, frames, { still: opacity, last: `stroke-dashoffset:0;${opacity}` });
    return name;
  }

  /**
   * A class that holds the `initial` transform, then eases to each stop's value and holds it. `extra` declarations
   * (such as a transform-origin) open its rule. Its still state is the last value reached by `rest`. Throws on no
   * stops, or stops that overlap or leave the clock.
   */
  steps(initial: string, stops: readonly TransformStop[], extra = ''): string {
    const first = stops[0];
    if (first === undefined) throw new RangeError('a stepped part needs at least one stop');
    let after = 0;
    for (const stop of stops) {
      if (!(stop.at > after && stop.duration > 0 && stop.at + stop.duration < this.clock.loop)) {
        throw new RangeError(`a move at ${stop.at}s for ${stop.duration}s does not fit after ${after}s in the ${this.clock.loop}s story`);
      }
      after = stop.at + stop.duration;
    }
    const name = this.nextName();
    const frames: Frame[] = [{ at: [0, first.at], css: `transform:${initial};${EASE}` }];
    let still = initial;
    stops.forEach((stop, i) => {
      const next = stops[i + 1];
      frames.push({ at: next === undefined ? [stop.at + stop.duration] : [stop.at + stop.duration, next.at], css: `transform:${stop.value};${EASE}` });
      if (stop.at + stop.duration <= this.clock.rest) still = stop.value;
    });
    this.emit(name, frames, { extra, still: `transform:${still}`, last: `transform:${still}` });
    return name;
  }

  /** Every class's keyframes and rule so far, one per line; a picture that plays once ends with the reduced-motion rule. */
  css(): string {
    const rules = this.playback === 'once' && this.rules.length > 0 ? [...this.rules, REDUCED_MOTION] : this.rules;
    return rules.join('\n');
  }
}
