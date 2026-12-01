import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { verbs } from '../packages/contracts/settlement.ts';
import { exampleObjects, literalsOf } from './evals/settlement-lint.ts';
import { anchoredPhrases } from './evals/settlement-gates.ts';
import type { InitiativeText } from './evals/settlement-gates.ts';

// Stream G (docs/plan-v3.md section 8.2): no example object in any prompt, feedback string or profile a model sees.
// One example ("build a raised grain store") anchored a century of grain stores. A rotating list would re-anchor, so
// none is allowed: the residents' own values, memories and physical shortfalls are the only prompts to act.

const root = new URL('../', import.meta.url);
const profiles = new URL('packages/scenarios/profiles/', root);
const strings = (value: unknown): string[] => typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap(strings) : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
/** Engine files whose strings reach a model: views, feedback, wake reasons, thread engine messages. */
// Wave 14: the technique facts and the settlement block are model-facing too.
const modelFacing = ['views', 'threads', 'actions', 'economy', 'people', 'world', 'needs', 'compiler', 'core', 'profiles', 'techniques', 'society-view'].map(name => 'packages/sim/settlement-' + name + '.ts');

test('the example-object detector catches anchoring and lets plain instructions through', () => {
  assert.ok(exampleObjects('Say "build a raised grain store", not the steps.', verbs).length >= 2);
  assert.ok(exampleObjects('Too small; try a society-scale version (build, set a rule, form an agreement, teach, claim land).', verbs).length);
  assert.ok(exampleObjects('Places such as a mill or a kiln help.', verbs).length);
  assert.ok(exampleObjects('e.g. a well', verbs).length);
  assert.deepEqual(exampleObjects('Build a life together as you see fit. Give a verb, a plain-language object and the people involved.', verbs), []);
  assert.deepEqual(exampleObjects('Your household is short of food this season.', verbs), []);
  // The rules '3' prompt (archived as default@1) is exactly what this check exists to stop.
  const v1 = JSON.parse(readFileSync(new URL('default@1.json', profiles), 'utf8'));
  assert.ok(exampleObjects(v1.residentInstructions, verbs).some(hit => /raised grain store/.test(hit)));
});

test('no current behavior profile holds an example object', () => {
  const found: string[] = [];
  for (const file of readdirSync(profiles).filter(name => name.endsWith('.json'))) {
    // Archived versions (<id>@<version>.json) are what old runs recorded; they replay verbatim and are never edited.
    if (file.includes('@')) continue;
    const profile = JSON.parse(readFileSync(new URL(file, profiles), 'utf8'));
    for (const text of strings(profile)) for (const hit of exampleObjects(text, verbs)) found.push(file + ': ' + hit);
  }
  if (found.length) console.log('Example objects in profiles:\n' + found.map(item => '  ' + item).join('\n'));
  assert.deepEqual(found, []);
});

test('no instruction, feedback or view string in the engine holds an example object', () => {
  const found: string[] = [];
  for (const file of modelFacing) {
    if (!existsSync(new URL(file, root))) continue;
    for (const literal of literalsOf(readFileSync(new URL(file, root), 'utf8'))) for (const hit of exampleObjects(literal.text, verbs)) found.push(file + ':' + literal.line + ': ' + hit);
  }
  if (found.length) console.log('Example objects in engine strings:\n' + found.map(item => '  ' + item).join('\n'));
  assert.deepEqual(found, []);
});

// Wave 12: an anchor need not be an example object. Any multi-word phrase of a profile or engine string that residents
// write back into more than 2% of their initiatives anchors them (live v13 century run 1: "first hands to" from the view's
// handsToFoodFirst, "real wear shows" from the compiler's restatement of one rule). The fixture is run 1's 1,106
// initiatives; tests/settlement-w12-causes.test.ts checks the views themselves.
test('no current profile or engine string holds a phrase residents reused in more than 2% of a recorded run\'s initiatives', () => {
  // Wave 14: also the live v15 check's run 46aef9 ("must stay within" from the v15 ruling instructions, 22 of 443).
  const recorded = ['settlement-anchor-v13-run1.json', 'settlement-anchor-v15-run1.json'].map(name => JSON.parse(readFileSync(new URL('../tests/fixtures/' + name, import.meta.url), 'utf8')) as { texts: InitiativeText[] });
  const handed: string[] = [];
  for (const file of readdirSync(profiles).filter(name => name.endsWith('.json') && !name.includes('@'))) handed.push(...strings(JSON.parse(readFileSync(new URL(file, profiles), 'utf8'))));
  for (const file of modelFacing) if (existsSync(new URL(file, root))) handed.push(...literalsOf(readFileSync(new URL(file, root), 'utf8')).map(literal => literal.text));
  const found = recorded.flatMap(fixture => anchoredPhrases(handed, fixture.texts));
  if (found.length) console.log('Anchored phrases:\n' + found.map(item => '  ' + item.phrase + ' (' + item.initiatives + ' initiatives)').join('\n'));
  assert.deepEqual(found, []);
});
