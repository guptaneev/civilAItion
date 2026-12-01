import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World, WorldEvent } from '../packages/contracts/index.ts';
import type { ActionTerms, CallResult, Person, ResidentTurn, SettlementInput, SettlementProject, Thread, WorldRuling } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { loadProfile, defaultProfileRef } from '../packages/sim/settlement-profiles.ts';
import { wave4ProfileVersion, wave5ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { detectBeats } from '../packages/sim/settlement-beats.ts';
import { eraHighlights } from '../packages/sim/settlement-read.ts';
import { threadConsequence } from '../packages/sim/settlement-history.ts';
import { allocateLabour, handsOf } from '../packages/sim/settlement-economy.ts';
import { householdShortfalls } from '../packages/sim/settlement-needs.ts';
import { residentView } from '../packages/sim/settlement-views.ts';

// Wave 5 (E30): viewer QA on a live 25-year run found records that disagreed with each other. Projects stayed "stalled" on
// sites that had been abandoned (so forks and views offered them); a wood store read "abandoned" at 75% condition (repairs
// raised a ruin's condition but never its status); Bryn's camp had five agreed repair threads and still fell into ruin with
// nothing in its history saying why (each repair stalled for lack of wood, reed and stone, and stall lines were written
// only on planned sites); an infeasible repair of a planned site abandoned that site and left its own build stalled; two
// stalled projects on one site each made an "abandoned site" moment. Read side: a custom founded the season someone died
// was told as a ritual for that death whatever it said, the trade-network beat moved to the latest trade as it grew, and
// era highlights were ranked by talk (rounds, parties, threads touching a place), so routine trades crowded out the
// decisions that changed places, rules, seats and people. Runs recorded before profile v7 replay with the old behaviour.

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const ruling = (patch: Partial<WorldRuling> = {}): WorldRuling => ({ feasible: true, reason: 'Within reach.', objectClass: 'thing', archetype: 'workshop',
  seasons: 1, cost: { stocks: [], labor: 1 }, odds: { success: 100, partial: 0, failure: 0 }, capacity: 0, effects: [], risks: [], kind: null, newKind: null, newResources: null, ...patch });
const ok = (value: WorldRuling): CallResult<WorldRuling> => ({ value, attempts: [1], source: 'scripted' });
const rich = { food: 30, timber: 40, stone: 0, reeds: 10, clay: 5, tools: 2 };
const v6 = { id: 'default', version: String(wave4ProfileVersion) };

type Options = { ruling?: (key: string, world: World) => CallResult<WorldRuling> | undefined };
function game(seed: string, profile?: { id: string; version: string }) {
  const first = initialSettlement(seed, { years: 12, hazard: 'calm', founders: defaultFounders, startingStocks: rich, ...(profile ? { profile } : {}) });
  const scenes: Scene[] = [baseline(first)];
  const world = () => scenes.at(-1)!.state;
  const play = (turns: Record<string, Partial<ResidentTurn>> = {}, options: Options = {}): Scene => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    if (Object.keys(turns).length && plan.kind === 'season') { play({}, options); return play(turns, options); }
    const rulings = plan.kind === 'season' ? plan.rulings.flatMap(request => { const result = options.ruling?.(request.key, previous.state); return result ? [[request.key, result] as const] : []; }) : [];
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty, ...turns[turn.person] } as ResidentTurn, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: Object.fromEntries(rulings), ...(plan.worldTurn ? { worldTurn: { value: { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return scenes.at(-1)!;
  };
  /** Plays scenes until `done` holds (or `limit` scenes), answering rulings with `answer`. */
  const until = (done: () => boolean, answer?: Options['ruling'], limit = 60) => { for (let index = 0; index < limit && !done(); index++) play({}, { ruling: answer }); };
  const events = () => scenes.flatMap(scene => scene.events as WorldEvent[]);
  return { scenes, world, play, until, events };
}
const projectsOf = (world: World, sponsor: string) => Object.values(world.settlementProjects!).filter(item => item.sponsor === sponsor).sort((a, b) => a.id.localeCompare(b.id));
const latest = (world: World, sponsor: string) => projectsOf(world, sponsor).at(-1)!;
const needsStone = (key: string) => ok(ruling({ cost: { stocks: [{ stock: 'stone', amount: 50 }], labor: 1 }, objectClass: key }));
const camp = 'place:camp:h-bryn';

// ---------------------------------------------------------------- the profile

test('profile v7 has the same text as v6, and both are archived (the engine change is versioned, the text is not)', () => {
  // Wave 6 moved the current profile to v8 (tests/settlement-w6-facts.test.ts); v7 stays archived as default@7.json.
  assert.ok(Number(defaultProfileRef.version) >= wave5ProfileVersion);
  const now = loadProfile('default', String(wave5ProfileVersion)), before = loadProfile('default', String(wave4ProfileVersion));
  assert.equal(JSON.parse(readFileSync(new URL('../packages/scenarios/profiles/default@6.json', import.meta.url), 'utf8')).version, '6');
  assert.equal(now.worldRulingInstructions, before.worldRulingInstructions);
  assert.equal(now.residentInstructions, before.residentInstructions);
});

// ---------------------------------------------------------------- bug 2: agreed repairs that stall are told on the place

test('a repair that stalls for materials is told on the place it concerns, and giving it up leaves the place standing (v7)', () => {
  // Pinned to profile v8: from v9 (E34) a camp at full condition has nothing to repair yet, so the repair would not start.
  const { world, play, until, events, scenes } = game('repair-stall', { id: 'default', version: '8' });
  play({ bryn: { initiative: terms({ verb: 'repair', object: 'our riverside camp', people: ['bryn'], place: camp }) } });
  until(() => latest(world(), 'bryn')?.status === 'stalled', needsStone);
  const project = latest(world(), 'bryn');
  assert.equal(project.status, 'stalled');
  assert.match(world().places![camp].history.at(-1)!.text, /^Repair stalled: waiting on stone$/, 'the camp’s history says why the agreed repair did not happen');
  until(() => latest(world(), 'bryn').status !== 'stalled');
  assert.equal(latest(world(), 'bryn').status, 'abandoned');
  const place = world().places![camp];
  assert.ok(['in_use', 'damaged'].includes(place.status), 'the camp itself is not abandoned with the repair');
  assert.match(place.history.at(-1)!.text, /^Repair given up: untouched for 2 years while waiting on stone$/);
  assert.equal(events().filter(event => event.moment?.kind === 'abandon').length, 0, 'no "abandoned site" moment for a place that still stands');
  assert.equal(compareReplays(scenes).valid, true, 'replay verifies');
});

test('runs recorded on profile v6 keep the old stall: no line on a standing place', () => {
  const { world, play, until } = game('repair-stall-v6', v6);
  play({ bryn: { initiative: terms({ verb: 'repair', object: 'our riverside camp', people: ['bryn'], place: camp }) } });
  until(() => latest(world(), 'bryn')?.status === 'stalled', needsStone);
  assert.ok(!world().places![camp].history.some(line => line.kind === 'stalled'));
});

// ---------------------------------------------------------------- bug 2: a repaired ruin is back in use

test('a repair that restores a ruin brings it back into use, so status, condition and history agree (v7); v6 left it "abandoned"', () => {
  for (const [profile, restored] of [[undefined, true], [v6, false]] as const) {
    const { world, play, until, scenes } = game('ruin2-' + restored, profile);
    // The camp fell into ruin (as Ari's wood store did in year 22).
    const ruin = scenes.at(-1)!.state.places![camp];
    ruin.status = 'abandoned';
    ruin.condition = 0;
    ruin.history.push({ year: 0, season: 0, kind: 'abandoned', text: 'Fell into ruin', threads: [] });
    play({ bryn: { initiative: terms({ verb: 'repair', object: 'our riverside camp', people: ['bryn'], place: camp }) } });
    until(() => ['succeeded', 'partial'].includes(latest(world(), 'bryn')?.status ?? ''), () => ok(ruling()));
    const place = world().places![camp];
    assert.ok(place.condition > 0, "the repair raised the condition");
    if (restored) {
      assert.ok(['in_use', 'damaged'].includes(place.status), 'and the place stands again: ' + place.status);
      assert.match(place.history.findLast(line => line.kind === 'repaired')!.text, /^Restored from ruin by Bryn/);
    } else assert.equal(place.status, 'abandoned', 'v6 replays the old record');
  }
});

// ---------------------------------------------------------------- bug 1: open projects close with their site

test('a stalled build closes, with a line, when its site is abandoned by decision (v7); v6 left it stalled', () => {
  for (const [profile, closes] of [[undefined, true], [v6, false]] as const) {
    const { world, play, until } = game('close-' + closes, profile);
    play({ bryn: { initiative: terms({ verb: 'build', object: 'a stone tower', people: ['bryn'], zone: 'clearing' }) } });
    until(() => latest(world(), 'bryn')?.status === 'stalled', needsStone);
    const build = latest(world(), 'bryn');
    play({ bryn: { initiative: terms({ verb: 'abandon', object: 'the stone tower', people: ['bryn'], place: build.place }) } });
    until(() => world().places![build.place!].status === 'abandoned', undefined, 6);
    until(() => world().settlement!.clock.season !== world().settlement!.clock.season, undefined, 4); // finish the season
    const record = world().settlementProjects![build.id];
    assert.equal(world().places![build.place!].status, 'abandoned');
    if (closes) {
      assert.equal(record.status, 'abandoned', 'the build is closed, so views and forks no longer offer it');
      assert.match(world().places![build.place!].history.at(-1)!.text, /^Closed with the site: "a stone tower" can no longer go ahead$/);
    } else assert.equal(record.status, 'stalled');
  }
});

test('an infeasible project that is not the site’s own build leaves a planned site standing (v7); a repair of a site that never stood is refused', () => {
  for (const [profile, kept] of [[undefined, true], [v6, false]] as const) {
    const { world, play, until } = game('infeasible-' + kept, profile);
    play({ bryn: { initiative: terms({ verb: 'build', object: 'a stone tower', people: ['bryn'], zone: 'clearing' }) } });
    until(() => latest(world(), 'bryn')?.status === 'stalled', needsStone);
    const build = latest(world(), 'bryn');
    play({ bryn: { initiative: terms({ verb: 'repurpose', object: 'a lookout', people: ['bryn'], place: build.place }) } });
    until(() => latest(world(), 'bryn').id !== build.id && latest(world(), 'bryn').status === 'infeasible', () => ok(ruling({ feasible: false, reason: 'Nothing stands there yet.' })));
    const site = world().places![build.place!];
    if (kept) {
      assert.equal(site.status, 'planned', 'the site waits on its own build');
      assert.equal(world().settlementProjects![build.id].status, 'stalled');
      assert.match(site.history.at(-1)!.text, /^Ruled infeasible: Nothing stands there yet\./);
      // And a repair of the planned site never reaches the world: there is nothing there to repair.
      const before = projectsOf(world(), 'bryn').length;
      play({ bryn: { initiative: terms({ verb: 'repair', object: 'the stone tower', people: ['bryn'], place: build.place }) } });
      assert.equal(projectsOf(world(), 'bryn').length, before);
      assert.ok(world().people!.bryn.memory.feedback.some(item => /has never stood, so there is nothing there to repair yet/.test(item.text)));
    } else {
      assert.equal(site.status, 'abandoned', 'v6 replays the old record: the infeasible repurpose abandoned the site');
      assert.equal(world().settlementProjects![build.id].status, 'stalled', '...and left its build stalled');
    }
  }
});

// ---------------------------------------------------------------- bug 4: one "abandoned site" moment per site

test('two stalled projects on one site make one "abandoned site" moment, and both close (v7)', () => {
  for (const [profile, moments] of [[undefined, 1], [v6, 2]] as const) {
    const { world, play, until, events, scenes } = game('two-on-one-' + moments, profile);
    play({ bryn: { initiative: terms({ verb: 'build', object: 'a stone tower', people: ['bryn'], zone: 'clearing' }) } });
    until(() => latest(world(), 'bryn')?.status === 'stalled', needsStone);
    const build = latest(world(), 'bryn');
    // A second stalled project on the same site, stalled the same season (as two repairs of one planned site were live).
    const second: SettlementProject = { ...structuredClone(build), id: build.id + 'b', verb: 'repurpose', object: 'a lookout' };
    scenes.at(-1)!.state.settlementProjects![second.id] = second;
    until(() => world().settlementProjects![build.id].status !== 'stalled');
    const site = build.place!;
    assert.equal(events().filter(event => event.moment?.kind === 'abandon' && event.moment.record === site).length, moments);
    assert.equal(world().settlementProjects![second.id].status, 'abandoned');
  }
});

// ---------------------------------------------------------------- bug 3: beats

const person = (patch: Partial<Person> & Pick<Person, 'id' | 'name'>) => patch as Person;
function thread(patch: Partial<Thread> & Pick<Thread, 'id' | 'topic'>, verb: ActionTerms['verb'], extra: Partial<ActionTerms> = {}): Thread {
  const at = patch.opened ?? { year: 5, season: 1 };
  return { kind: 'action', tier: 'routine', status: 'agreed', proposer: 'ari', parties: ['ari', 'bryn'], awaiting: [], responses: {}, rounds: 1, reopenings: { era: 0, count: 0 }, reopen: [],
    places: [], opened: at, closed: at, charge: 0, recent: [], messageCount: 2, produced: {},
    revisions: [{ n: 1, by: patch.proposer ?? 'ari', terms: terms({ verb, object: patch.topic, people: patch.parties ?? ['ari', 'bryn'], ...extra }), year: at.year, season: at.season }], ...patch };
}
function withRecords(threads: Thread[], dead?: { id: string; year: number }) {
  const world = structuredClone(game('beats').world());
  if (dead) Object.assign(world.people![dead.id], { alive: false, died: dead.year });
  world.threads = Object.fromEntries(threads.map(item => [item.id, item]));
  return world;
}

test('a custom founded as someone died is a ritual for that death only when it speaks of the death, the dead or mourning', () => {
  const name = game('names').world().people!.cato.name;
  const checkIn = thread({ id: 'thread:1:1', topic: 'yearly high-ground check-in', opened: { year: 22, season: 3 } }, 'found_custom', { wording: 'Once each year the households meet to say whether they still share the high ground.' });
  assert.equal(detectBeats(withRecords([checkIn], { id: 'cato', year: 22 })).filter(beat => beat.kind === 'ritual_death').length, 0, 'a land check-in is not a ritual for the dead');
  const named = thread({ id: 'thread:1:2', topic: 'a fire on the high ground each autumn', opened: { year: 22, season: 3 } }, 'found_custom', { wording: 'Each autumn we light a fire for ' + name + '.' });
  const mourning = thread({ id: 'thread:1:3', topic: 'a season of mourning', opened: { year: 22, season: 3 } }, 'found_custom', { wording: 'When one of us dies, the households rest from work for a day.' });
  const beats = detectBeats(withRecords([checkIn, named, mourning], { id: 'cato', year: 22 })).filter(beat => beat.kind === 'ritual_death');
  assert.deepEqual(beats.map(beat => beat.records[0]).sort(), ['thread:1:2', 'thread:1:3']);
  assert.ok(beats.every(beat => beat.people.includes('cato')));
  // A name inside another word is not a mention ("Cato" in "Catori").
  const partial = thread({ id: 'thread:1:4', topic: 'the ' + name + 'ri path walk', opened: { year: 22, season: 3 } }, 'found_custom');
  assert.equal(detectBeats(withRecords([partial], { id: 'cato', year: 22 })).filter(beat => beat.kind === 'ritual_death').length, 0);
});

test('the trade-network beat keeps the date and id of the trade that formed it as more trades join', () => {
  const trade = (id: string, proposer: string, year: number) => thread({ id, topic: 'open trade ' + id, proposer, parties: [proposer, 'cato'], opened: { year, season: 1 } }, 'open_trade');
  const early = [trade('thread:2:1', 'ari', 2), trade('thread:3:1', 'bryn', 3)];
  const network = (threads: Thread[]) => detectBeats(withRecords(threads)).find(beat => beat.kind === 'trade_network')!;
  const first = network(early), grown = network([...early, trade('thread:9:1', 'ari', 9), trade('thread:14:1', 'dara', 14)]);
  assert.equal(first.year, 3);
  assert.equal(grown.year, 3, 'not re-dated to the latest trade');
  assert.equal(grown.id, first.id, 'one story on the timeline as it grows');
  assert.match(grown.summary, /^4 trade ventures by 3 households/);
  assert.equal(grown.records.length, 4);
});

// ---------------------------------------------------------------- bug 5: era highlights rank by consequence

test('era highlights rank threads by what they changed, households involved and opposition, not by talk', () => {
  const base = game('eras').world();
  const store = Object.values(base.places!)[0];
  const trades = Array.from({ length: 8 }, (_, index) => thread({ id: 'thread:' + (index + 1) + ':1', topic: 'open trade food for timber ' + index, tier: 'consequential', rounds: 6, messageCount: 30, charge: 8,
    parties: ['ari', 'bryn'], opened: { year: index % 5, season: 1 } }, 'open_trade'));
  const ruleThread = thread({ id: 'thread:20:1', topic: 'who may draw from the store', tier: 'contested', rounds: 2, parties: ['ari', 'bryn', 'cato', 'dara'],
    responses: { bryn: 'decline', cato: 'counter', dara: 'accept' }, produced: { rule: 'rule:20:1' }, opened: { year: 3, season: 2 } }, 'set_rule');
  const seat = thread({ id: 'thread:21:1', topic: 'Cato takes the fourth seat', parties: ['cato', 'dara', 'ari'], opened: { year: 4, season: 0 } }, 'take_role', { seat: 'seat-4' });
  const world = withRecords([...trades, ruleThread, seat]);
  world.settlementRules!['rule:20:1'] = { id: 'rule:20:1', kind: 'access', text: 'Only the builders draw from the store', terms: null, parties: ['ari', 'bryn', 'cato', 'dara'], places: [store.id], zone: null,
    start: 3, end: null, thread: 'thread:20:1', revisions: [{ year: 3, season: 2, thread: 'thread:20:1', text: 'Only the builders draw from the store' }] } as never;
  assert.ok(threadConsequence(world, ruleThread) > threadConsequence(world, trades[0]), 'a contested rule among four households outranks a long two-household trade');
  assert.ok(threadConsequence(world, seat) > threadConsequence(world, trades[0]), 'a seat taken outranks a trade');
  const { highlights } = eraHighlights(world, 0);
  const threadsShown = highlights.filter(item => item.kind === 'thread').map(item => item.record);
  assert.equal(threadsShown[0], 'thread:20:1', 'the contested rule leads the threads');
  assert.ok(threadsShown.indexOf('thread:21:1') < threadsShown.indexOf('thread:1:1'), 'the seat ranks above the trades');
  // A place is not ranked by how many threads later touched it (the wood store with twenty repair threads led its era).
  const touched = structuredClone(world);
  const target = touched.places![store.id];
  target.history = [...target.history, ...Array.from({ length: 20 }, (_, index) => ({ year: 1, season: 0, kind: 'repaired' as const, text: 'Repaired', threads: ['thread:repair:' + index] }))];
  const rank = (w: World) => eraHighlights(w, 0).highlights.find(item => item.record === store.id)?.significance;
  assert.equal(rank(touched), rank(world));
});

// ---------------------------------------------------------------- E31: subsistence first; shortfalls one line per kind

test('subsistence first: a [timber most, food some] plan on a household with no food still eats; the reserve is counted and shown (v7); v6 went short', () => {
  for (const [profile, fed] of [[undefined, true], [v6, false]] as const) {
    const { world, play, scenes } = game('subsistence-' + fed, profile);
    const house = scenes.at(-1)!.state.households!['h-cato'];
    house.stocks.food = 0;
    house.labour = [{ target: 'timber', share: 'most' }, { target: 'food', share: 'some' }];
    const plan = allocateLabour(world(), world().households!['h-cato'], handsOf(world(), world().households!['h-cato']));
    if (fed) {
      assert.ok((plan.subsistence ?? 0) > 0, 'hands go to food first');
      assert.ok((plan.resources.timber ?? 0) > 0, 'the plan still places the rest');
      // Wave 12 (v14) renames the fact `subsistenceHands` (tests/settlement-w12-causes.test.ts).
      const view = residentView(world(), { id: 'probe', person: 'cato' } as never) as unknown as { household: { handsToFoodFirst?: number; subsistenceHands?: number } };
      assert.equal(view.household.subsistenceHands ?? view.household.handsToFoodFirst, plan.subsistence, 'the household sees the hands that go to food first, as a fact');
    } else assert.equal(plan.subsistence, undefined);
    const start = world().settlement!.counters.seasons;
    for (let index = 0; index < 8 && world().settlement!.counters.seasons === start; index++) play();
    // Which seasons the household went short in (winter's wild food cannot feed it from two workers whatever the plan;
    // the reserve covers each coming season less what is held, the plan decides any stockpile).
    let season = '';
    const short: string[] = [];
    for (const event of scenes.slice(1).flatMap(scene => scene.events as WorldEvent[])) {
      const name = /^Season: (\w+) of year/.exec(event.title)?.[1];
      if (name) season = name;
      if (event.title === "Shortage: Cato's household") short.push(season);
    }
    if (fed) {
      assert.deepEqual(short.filter(item => item !== 'winter'), [], 'nobody went short in a season the land can feed them');
      assert.ok((world().settlement!.fallbacks?.E31?.fired ?? 0) >= 1, 'E31 counted when it changed the allocation');
    } else assert.ok(short.includes('spring'), 'v6 replays the old plan: the household went short in spring');
  }
});

test('shortfalls are one line per kind with counts, food first when short (v7); v6 kept one line per item', () => {
  // Profile v7: from v8 on, the stall line adds the facts about what it waits on (tests/settlement-w6-facts.test.ts).
  for (const [profile, lines] of [[{ id: 'default', version: String(wave5ProfileVersion) }, 2], [v6, 4]] as const) {
    const base = game('shortfalls-' + lines, profile).world();
    const world = structuredClone(base);
    const house = world.households!['h-ari'];
    house.unmet = .5;
    for (const index of [1, 2, 3]) world.settlementProjects!['project:9:' + index] = { id: 'project:9:' + index, verb: 'build', object: 'a reed store ' + index, sponsor: 'ari', people: ['ari'], terms: terms({ verb: 'build', object: 'a reed store', people: ['ari'] }),
      thread: null, status: 'stalled', key: 'k', ruling: null, rejections: 0, place: null, remaining: 0, started: null, finished: null, roll: null, outcome: null,
      stall: { reason: 'waiting on reeds', waitingOn: ['reeds'], since: { year: 0, season: 0 }, touched: { year: 0, season: 0 } } } as SettlementProject;
    const shortfalls = householdShortfalls(world, 'h-ari');
    assert.equal(shortfalls.length, lines);
    assert.equal(shortfalls[0].kind, 'food', 'the food line leads when the household is short');
    if (lines === 2) assert.equal(shortfalls[1].detail, '3 stalled projects: 3 waiting on reeds.');
  }
});
