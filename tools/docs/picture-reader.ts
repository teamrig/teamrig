/**
 * Reads a drawn, animated picture back for its tests: its elements, its stylesheet's rules and keyframes, when each
 * animated part shows, and whether a part is seen in the still picture (motion turned off).
 */
import { animationsIn, keyframesIn, rulesIn, valueOf, type Keyframes } from './stylesheet.ts';
import type { Clock } from './timeline.ts';
import { parseXml, placesIn, textOf, type XmlElement, type XmlPlace } from './xml.ts';

const EMPTY = parseXml('<g/>');

export const classesOf = (element: XmlElement): string[] => (element.attributes.get('class') ?? '').split(/\s+/).filter((name) => name !== '');

export class PictureReader {
  readonly root: XmlElement;
  readonly places: readonly XmlPlace[];
  readonly css: string;
  readonly rules: ReadonlyMap<string, string>;
  readonly frames: ReadonlyMap<string, Keyframes>;
  /** Each animated selector's animation name. */
  readonly animations: ReadonlyMap<string, string>;
  private readonly clock: Clock;

  constructor(svg: string, clock: Clock) {
    this.root = parseXml(svg);
    this.places = placesIn(this.root);
    this.css = textOf(this.places.find((place) => place.element.name === 'style')?.element ?? '');
    this.rules = rulesIn(this.css);
    this.frames = keyframesIn(this.css);
    this.animations = animationsIn(this.css);
    this.clock = clock;
  }

  /** The words of the picture's `<title>`. */
  title(): string {
    return textOf(this.places.find((place) => place.element.name === 'title')?.element ?? '');
  }

  /** The first element whose `attribute` is `value`, or an empty group. */
  find(attribute: string, value: string): XmlElement {
    return this.places.find((place) => place.element.attributes.get(attribute) === value)?.element ?? EMPTY;
  }

  /** The words of every text element in `element`, in order. */
  words(element: XmlElement): string[] {
    return placesIn(element)
      .filter((place) => place.element.name === 'text')
      .map((place) => textOf(place.element));
  }

  /** The animation class on an element (`a0`, `a1`, ...), or '' when it has none. */
  animationOf(element: XmlElement): string {
    return classesOf(element).find((name) => /^a\d+$/.test(name)) ?? '';
  }

  /** An animation's keyframe stops in seconds: hidden until [1], shown from [2] to [3], hidden again from [4]. */
  secondsOf(name: string): number[] {
    return (this.frames.get(name)?.stops ?? []).map((stop) => (stop * this.clock.loop) / 100);
  }

  /** When an element's animation starts to show it, in seconds; NaN when it has none. */
  shownAt(element: XmlElement): number {
    return this.secondsOf(this.animationOf(element))[1] ?? Number.NaN;
  }

  /** Seen in the still picture: every class on the element or above it that sets an opacity sets 1. */
  still(place: XmlPlace): boolean {
    return place.path.every((element) => classesOf(element).every((name) => (valueOf(this.rules.get(`.${name}`) ?? '', 'opacity') ?? '1') === '1'));
  }

  /** True when every element of the picture is seen in its still. */
  allStill(): boolean {
    return this.places.every((place) => this.still(place));
  }
}

/** True when two times, in seconds, are within 10 ms. */
export const close = (a: number, b: number): boolean => Math.abs(a - b) < 0.01;
