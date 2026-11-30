import { readFileSync } from 'node:fs';
import type { Scene, SceneInput } from '../contracts/index.ts';
import { baseline, runScene } from '../sim/index.ts';
import { initialWorld } from './index.ts';
import { demoSeed } from './scripted.ts';

export function openRecording(): Scene[] {
  const records = JSON.parse(readFileSync(new URL('../../tests/fixtures/river-042.json', import.meta.url), 'utf8')) as { hash: string; input: SceneInput }[];
  const scenes = [baseline(initialWorld(demoSeed))];
  for (const record of records) {
    const next = runScene(scenes.at(-1)!.state, scenes.length, record.input).scene;
    if (next.hash !== record.hash) throw new Error('Recorded world diverged at revision ' + next.number);
    scenes.push(next);
  }
  return scenes;
}
