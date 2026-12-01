import { test } from 'node:test';
import assert from 'node:assert/strict';
import { householdList, journalTitle, seatName, tidyObject, topicPhrase, topicTitle, verbPhrase } from '../packages/sim/settlement-words.ts';
import { galleryStats, storyLine } from '../apps/viewer/gallery.ts';
import { eraBands, recordTitle, riteTitle } from '../apps/viewer/milestones.ts';
import type { EraSummary } from '../packages/contracts/settlement.ts';
import { glossary, highlightCard, historyText, messageKindLabel, prose, seatLabel, statusLabel, termsText, tierLabel } from '../apps/viewer/display.ts';


// Polish pass: the words visitors read. Record-speak becomes everyday English; nothing here touches the engine.

test('seats read as council seats', () => {
  assert.equal(seatName('seat-2'), 'council seat 2');
  assert.equal(seatLabel('seat-4'), 'Council seat 4');
  assert.equal(prose('Osyr took seat-2 as a named heir'), 'Osyr took council seat 2 as a named heir');
  assert.match(glossary.council.text, /speaks for their family/);
});

test('thread topics read as plain phrases', () => {
  assert.equal(topicTitle('open trade steady reed-for-wood exchange'), 'Trade reed for wood');
  assert.equal(topicTitle('open trade stone for shelter repair'), 'Trade stone for shelter repair');
  assert.equal(topicTitle('build steadier shelter for our household'), 'Build shelter for their household');
  assert.equal(topicTitle('build shelter'), 'Build a shelter');
  assert.equal(topicTitle('set rule camp access by plain asking'), 'Set a rule: camp access by plain asking');
  assert.equal(topicTitle('other plain shelter wording'), 'Settle how to describe shelter work');
  assert.equal(topicTitle('hand over role seat-4'), 'Hand over council seat 4');
  assert.equal(topicTitle('other name my child'), 'Name their child');
  assert.deepEqual(topicPhrase('Competing claims on the clearing'), { phrase: 'rival claims on the clearing', action: false });
  assert.equal(topicTitle('Handover of seat-2'), 'Handing over council seat 2');
  assert.equal(verbPhrase('found_custom', 'plain open use for the clearing'), 'start a custom: open use for the clearing');
  assert.equal(tidyObject('a steady wood store for our household'), 'a wood store for their household');
  assert.equal(householdList(["Ari's household", 'Bryn’s household']), "Ari's and Bryn’s households");
  assert.equal(householdList(["Ari's household", 'Household of Ena']), "Ari's household and Household of Ena");
});

test('journal titles and captions read as sentences', () => {
  assert.equal(journalTitle('Thread agreed: open trade reed for wood'), 'Agreed to trade reed for wood');
  assert.equal(journalTitle('Thread parked: Competing claims on the grove edge'), 'Left unsettled for now: rival claims on the grove edge');
  assert.equal(journalTitle('Thread refused: build drying rack for preserved food'), 'Turned down: a plan to build drying rack for preserved food');
  assert.equal(journalTitle('Completed: masonry · Nerin taught Kaga and Ista masonry'), 'Nerin taught Kaga and Ista masonry');
  assert.equal(journalTitle('Abandoned site: steady wood stores for our household'), 'Gave up building wood stores for their household');
  assert.equal(journalTitle('seat-4 is empty'), 'Council seat 4 is empty: no one speaks for that family yet');
  assert.equal(journalTitle('Osyr was born'), 'Osyr was born');
  // prose applies them, and drops the old "(agreed, routine)" tags.
  assert.equal(prose('Thread agreed: other keep the household steady'), 'Agreed to keep the household steady');
  assert.equal(prose('other plain shelter wording (agreed, routine)'), 'other plain shelter wording');
  // Narrator prose is left alone.
  assert.equal(prose('In this era the households built wood stores.'), 'In this era the households built wood stores.');
});

test('labels replace routine / consequential / contested and message kinds', () => {
  assert.equal(tierLabel('consequential'), 'important decision');
  assert.equal(statusLabel('parked'), 'Set aside for now');
  assert.equal(messageKindLabel('counter'), 'asked for changes');
});

test('place history lines and terms read plainly', () => {
  assert.equal(historyText('Built by Ari and Tam: 89% success, rolled success'), 'Built by Ari and Tam');
  assert.equal(historyText('Planned by Bryn as a solo decision'), 'Planned by Bryn on their own');
  assert.equal(historyText('Upkeep lapsed: Ari\'s household lacked wood; what it held was paid and mended 92% of the year’s wear'), 'Not fully kept up: Ari\'s household ran short of wood and mended only 92% of the year’s wear');
  assert.equal(historyText('World ruling: 2 seasons, 10 stone; 85% success, 10% partial, 5% failure'), 'Expected to take 2 seasons, 10 stone');
  assert.equal(termsText('open trade · stone for shelter repair · Bryn and Cato, offering 2 of the stone'), 'Trade stone for shelter repair, with Bryn and Cato, offering 2 of the stone');
});

test('gallery stats say what they count', () => {
  const facts = { year: 100, season: 0, horizon: 100, founders: 4, households: 3, living: 53, peak: 56, peakYear: 99, generations: 7, standing: 20, ruins: 2,
    kinds: [{ name: 'Wood store', family: 'store', standing: 9, invented: true }], births: 80, deaths: 40 };
  const stats = galleryStats(facts);
  assert.equal(stats.find(stat => stat.key === 'generations')!.text, '7 generations lived here');
  assert.match(stats.find(stat => stat.key === 'generations')!.tip, /founders are the first generation/);
  assert.equal(stats.find(stat => stat.key === 'kinds')!.text, '1 type of building');
  assert.equal(storyLine(facts), 'Four founders grew to 56 people over 7 generations. 20 buildings stand after 100 years, and 2 lie in ruins. They came up with a new kind of building: the wood store.');
});

test('era bands: curated titles win, then record titles about people, then the narrator', () => {
  const era = (n: number, title: string, narration: { title: string; summary: string; curated?: boolean } | null): EraSummary => ({ era: n, from: n * 25, to: n * 25 + 24, complete: true, title,
    summary: 'records', highlights: [], counts: { built: 0, damaged: 0, abandoned: 0, rules: 0, threads: 0, births: 0, deaths: 0, successions: 0, events: 0 },
    narration: narration && { ...narration, cites: [] } as unknown as EraSummary['narration'] });
  const bands = eraBands([
    era(0, 'Years 0 to 24: Ari and Tam build the first wood store', { title: 'Early settlement growth and grove-edge claims', summary: 'told' }),
    era(1, 'Years 25 to 49: Rule', { title: 'Ari’s family claims the high ground', summary: 'written', curated: true }),
    era(2, 'local', { title: 'Era 3: Trade visits and new household rules', summary: 'told' })]);
  assert.deepEqual(bands.map(band => band.title), ['Ari and Tam build the first wood store', 'Ari’s family claims the high ground', 'Trade visits and new household rules']);
  assert.equal(bands[1].summary, 'written');
  assert.equal(recordTitle('Years 0 to 24'), null);
  assert.equal(riteTitle('A custom was founded as Osjo, Verfen came of age.'), 'Osjo and Verfen came of age, and the family began a custom to mark it');
});

test('highlight cards name who and why from the records only', () => {
  const card = highlightCard({ id: 'm', kind: 'succession', year: 41, season: 0, title: 'Joeln took seat-1', record: 'seat-1', weight: 4, effect: 'banner' },
    { id: 'm', kind: 'succession', record: 'seat-1', scene: 1, year: 41, season: 0, title: 'Joeln took seat-1', places: [], people: [{ id: 'joeln', name: 'Joeln', household: 'h-ivo', part: 'subject' }],
      lines: [], thread: null, event: null, project: null, durationMs: 4000 },
    [{ id: 'joeln', name: 'Joeln', householdName: "Ivo's household" } as never]);
  assert.equal(card.kicker, 'A new voice on the council · year 41');
  assert.equal(card.title, 'Joeln took council seat 1');
  assert.equal(card.who, "Joeln, of Ivo's household");
  assert.match(card.why!, /speaks for their family/);
});
