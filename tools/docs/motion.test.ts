import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderGrowth } from './growth.ts';
import { renderGuards } from './guards.ts';
import { renderHero } from './hero.ts';
import { IMAGES_DIR } from './images.ts';
import { renderLeadMeeting } from './lead-meeting.ts';
import { renderLeadMorning } from './lead-morning.ts';
import { PLAYBACK, type TimedPicture } from './motion.ts';
import { renderPlan } from './plan.ts';
import { renderReboot } from './reboot.ts';
import { renderSavings } from './savings.ts';
import { renderSkill } from './skill.ts';
import { renderTaskFlow } from './task-flow.ts';
import { renderTeamwork } from './teamwork.ts';
import { REDUCED_MOTION } from './timeline.ts';

const RENDER: Record<TimedPicture, () => string> = {
  hero: renderHero,
  'task-flow': renderTaskFlow,
  growth: renderGrowth,
  guards: renderGuards,
  'lead-meeting': renderLeadMeeting,
  'lead-morning': renderLeadMorning,
  plan: renderPlan,
  reboot: renderReboot,
  savings: renderSavings,
  skill: renderSkill,
  teamwork: renderTeamwork,
};

const isTimed = (name: string): name is TimedPicture => Object.hasOwn(PLAYBACK, name);
const pictures = Object.keys(PLAYBACK)
  .filter(isTimed)
  .map((name) => ({ name, playback: PLAYBACK[name], svg: RENDER[name]() }));

describe('PLAYBACK', () => {
  it('plays only the hero and the task-flow pictures, the README story, and keeps the rest still', () => {
    assert.deepEqual(
      Object.entries(PLAYBACK)
        .filter(([, playback]) => playback === 'once')
        .map(([name]) => name),
      ['hero', 'task-flow'],
    );
  });

  it('draws every still picture with no keyframes and no animation', () => {
    for (const { name, playback, svg } of pictures.filter((picture) => picture.playback === 'still')) {
      assert.doesNotMatch(svg, /@keyframes|animation:/, `${name} (${playback})`);
    }
  });

  it('plays every once picture a single time, never forever, and stops it when the reader asks for reduced motion', () => {
    for (const { name, svg } of pictures.filter((picture) => picture.playback === 'once')) {
      assert.match(svg, /@keyframes/, name);
      assert.doesNotMatch(svg, /infinite/, name);
      assert.ok(svg.includes(REDUCED_MOTION), name);
    }
  });

  it('leaves every committed picture outside the once list without keyframes', () => {
    const once = new Set(pictures.filter((picture) => picture.playback === 'once').map((picture) => `${picture.name}.svg`));
    const files = readdirSync(IMAGES_DIR).filter((file) => file.endsWith('.svg') && !once.has(file));
    assert.ok(files.length >= 9, `only ${files.length} pictures`);
    for (const file of files) assert.doesNotMatch(readFileSync(join(IMAGES_DIR, file), 'utf8'), /@keyframes/, file);
  });
});
