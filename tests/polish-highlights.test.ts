import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MomentMarker, PersonSummary } from '../packages/contracts/settlement.ts';
import type { BeatView } from '../packages/sim/settlement-beats-read.ts';
import { collectMilestones } from '../apps/viewer/milestones.ts';
import { beatCandidates, highlightText, pickHighlights, scoreCandidates } from '../apps/viewer/highlights.ts';
import type { MomentView } from '../apps/viewer/api.ts';

// The run page's highlights: a scoring function over milestones and story beats that picks the 5 to 8 most dramatic
// moments of a run (a founder's death, the first new kind of building, a contested claim, newcomers, a flood...).

const marker = (id: string, kind: MomentMarker['kind'], year: number, title: string, season = 0): MomentMarker => ({ id, kind, record: id.split('@')[0], scene: year * 8 + season, year, season, title });
const person = (id: string, generation: number): PersonSummary => ({ id, name: id[0].toUpperCase() + id.slice(1), born: generation === 1 ? -30 : 10, age: 0, alive: true, died: null, generation,
  household: 'h-a', householdName: 'A', seat: null, roles: [], values: [], temperament: '', skills: [], parents: [], children: [], heirTo: [] });
const beat = (id: string, kind: string, year: number, records: string[], summary: string, people: string[] = []): BeatView =>
  ({ id, kind, category: 'politics', year, season: 1, records, people, summary } as unknown as BeatView);

const people = [person('ari', 1), person('bryn', 1), person('cato', 1), person('dara', 1), person('ena', 2), person('fen', 2), person('gil', 3)];
// A century in miniature: ordinary births, deaths, builds and teachings, with a few dramatic moments among them.
const markers: MomentMarker[] = [
  marker('event:0:0:1@2', 'arrival', 0, 'newcomers arrive to settle on the clearing'),
  ...Array.from({ length: 30 }, (_, n) => marker('birth-' + n + '@' + n, 'birth', 3 + n * 3, 'Child ' + n + ' was born')),
  ...Array.from({ length: 12 }, (_, n) => marker('project:' + n + ':1@' + n, 'build', 4 + n * 7, 'Completed: steady wood stores for our household')),
  ...Array.from({ length: 20 }, (_, n) => marker('project:t' + n + '@' + n, 'teaching', 2 + n * 4, 'Completed: skill ' + n + ' · Ari taught Ena skill ' + n)),
  marker('ena@40', 'death', 12, 'Ena died'),
  marker('bryn@80', 'death', 24, 'Bryn died'),
  marker('seat-2@81', 'succession', 24, 'Fen holds seat-2', 1),
  marker('damage:flood@300', 'damage', 47, 'The river flood reaches the low houses'),
  marker('dara@500', 'death', 66, 'Dara died'),
  marker('seat-4@501', 'succession', 66, 'seat-4 is empty', 1),
  marker('gil@600', 'arrival', 81, 'Gil started a household'),
  marker('fen@700', 'death', 93, 'Fen died'),
  ...Array.from({ length: 40 }, (_, n) => marker('thread:' + n + ':1@' + n, 'dispute', n * 2.5 | 0, 'Thread agreed: who keeps the drying rack')),
];
const beats: BeatView[] = [
  beat('new_kind:project:9:1,quarry', 'new_kind', 30, ['project:9:1', 'quarry'], 'A kind the world had never seen: Quarry workshop.'),
  beat('contested_claim:place:1:1,thread:5:1', 'contested_claim', 8, ['place:1:1', 'thread:5:1'], 'Ari and Bryn and Cato and Dara claimed the same thing.', ['ari', 'bryn', 'cato', 'dara']),
  beat('contested_claim:thread:9:2', 'contested_claim', 9, ['thread:9:2'], 'Ena and Fen claimed the same thing.', ['ena', 'fen']),
  beat('custom_outlives_founders:rule:1', 'custom_outlives_founders', 70, ['rule:1'], 'A custom outlived its founders.'),
  beat('rare_verb:thread:1:1', 'rare_verb', 10, ['thread:1:1'], 'A rarely used action.'),
];
const milestones = collectMilestones(markers, beats, people, 100);

test('beats become highlight candidates: a contested claim plays its thread and names its claimants plainly', () => {
  const [claim] = beatCandidates(beats);
  assert.equal(claim.kind, 'claim');
  assert.equal(claim.record, 'thread:5:1');
  assert.deepEqual(claim.fallbacks, ['place:1:1']);
  assert.equal(claim.title, 'Ari, Bryn, Cato and Dara claim the same ground');
  assert.equal(beatCandidates(beats).length, 2, 'rare verbs and customs are not candidates');
});

test('scoring: a founder\'s death outranks an ordinary death, the first of a kind outranks later ones, a flood is near the top', () => {
  const scored = scoreCandidates([...milestones, ...beatCandidates(beats)], people);
  const of = (id: string) => scored.find(item => item.id === id)!;
  assert.ok(of('bryn@80').score > of('ena@40').score, 'Bryn is a founder, Ena is not');
  assert.equal(of('bryn@80').reason, 'The first founder dies');
  assert.equal(of('dara@500').reason, 'A founder dies');
  assert.ok(of('contested_claim:place:1:1,thread:5:1').score > of('contested_claim:thread:9:2').score, 'the first claim, with four claimants');
  assert.ok(of('damage:flood@300').score >= 9);
  assert.ok(of('gil@600').reason === 'A household splits off');
  const birth = scored.filter(item => item.kind === 'birth');
  assert.ok(birth[0].score > birth[1].score, 'only the first birth stands out');
});

test('picks 5 to 8 highlights of the expected kinds, in time order, spread over the run, never two in one year', () => {
  const picked = pickHighlights(milestones, beats, people, { until: 100 });
  assert.ok(picked.length >= 5 && picked.length <= 8, 'got ' + picked.length);
  const kinds = new Set(picked.map(item => item.kind));
  for (const kind of ['death', 'invention', 'claim', 'flood', 'arrival'] as const) assert.ok(kinds.has(kind), 'expected a ' + kind + ' among ' + [...kinds].join(', '));
  assert.ok(!picked.some(item => item.kind === 'teaching' || item.kind === 'birth'), 'everyday moments are not highlights');
  assert.deepEqual(picked.map(item => item.year), [...picked.map(item => item.year)].sort((a, b) => a - b));
  assert.equal(new Set(picked.map(item => item.year)).size, picked.length);
  for (const third of [0, 1, 2]) assert.ok(picked.some(item => Math.min(2, Math.floor(item.year / 101 * 3)) === third), 'a highlight in third ' + third);
  for (const kind of kinds) assert.ok(picked.filter(item => item.kind === kind).length <= 2, 'at most two of ' + kind);
  // The ids are the milestones' own, so the timeline and the strip point at the same moments.
  for (const item of picked.filter(item => item.kind !== 'claim')) assert.ok(milestones.some(milestone => milestone.id === item.id), item.id);
});

test('stable: the same records in any order pick the same highlights', () => {
  const first = pickHighlights(milestones, beats, people, { until: 100 }).map(item => item.id);
  const shuffled = [...milestones].reverse();
  const again = pickHighlights(shuffled, [...beats].reverse(), [...people].reverse(), { until: 100 }).map(item => item.id);
  assert.deepEqual(again, first);
  assert.deepEqual(pickHighlights(milestones, beats, people, { until: 100 }).map(item => item.id), first);
});

test('only what has happened by the head counts, and a curated list wins when it names known moments', () => {
  const early = pickHighlights(milestones, beats, people, { until: 30 });
  assert.ok(early.every(item => item.year <= 30));
  const curated = pickHighlights(milestones, beats, people, { until: 100, curated: ['fen@700', 'nope', 'ena@40'] });
  assert.deepEqual(curated.map(item => item.id), ['ena@40', 'fen@700']);
  assert.deepEqual(pickHighlights(milestones, beats, people, { until: 100, curated: ['nope'] }).length > 0, true, 'an unknown list falls back to the pick');
});

test('a short run still gets highlights when it has anything worth showing, and none when it has nothing', () => {
  const few = collectMilestones([marker('event:0:0:1@2', 'arrival', 0, 'newcomers arrive'), marker('ari@9', 'death', 3, 'Ari died'), marker('b@3', 'birth', 2, 'B was born')], [], people, 5);
  const picked = pickHighlights(few, [], people, { until: 5 });
  assert.ok(picked.length >= 2 && picked.some(item => item.kind === 'death'));
  assert.deepEqual(pickHighlights([], [], [], { until: 5 }), []);
});

test('the title card says who, what and why from the recorded moment', () => {
  const [claim] = scoreCandidates(beatCandidates(beats), people);
  const moment = { id: 'thread:5:1@40', kind: 'dispute', record: 'thread:5:1', scene: 40, year: 8, season: 1, title: 'Thread agreed: competing claims on the clearing', places: [],
    people: [{ id: 'bryn', name: 'Bryn', household: 'h', part: 'party' }, { id: 'ari', name: 'Ari', household: 'h', part: 'subject' }],
    lines: [{ from: 'ari', name: 'Ari', kind: 'propose', text: 'The clearing should hold the food stores we already started.' }], thread: 'thread:5:1', event: null, project: null, durationMs: 4000 } as unknown as MomentView;
  const text = highlightText(claim, moment);
  assert.equal(text.kicker, 'A contested claim');
  assert.equal(text.who, 'Ari and Bryn');
  assert.match(text.why ?? '', /^Ari: “The clearing should hold/);
  assert.equal(highlightText(claim, null).why, null);
});
