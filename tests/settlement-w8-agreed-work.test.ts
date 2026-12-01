import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { ActionTerms, ResidentTurn, SettlementInput, SettlementProject, WorldRuling } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { foodPerPerson, householdBufferSeasons, shareFraction, wave7ProfileVersion, wave8ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { agreedWork, allocateLabour, handsOf, subsistenceReserve } from '../packages/sim/settlement-economy.ts';
import { stallResourceFacts } from '../packages/sim/settlement-needs.ts';
import { residentView } from '../packages/sim/settlement-views.ts';

// Wave 8 (E37, profile v10). Live century (v8): 120 planned buildings were never built, almost all stalled on reeds or
// stone while households held 40 to 130 wood and no reeds for decades. Their view said "waiting on 6 reeds; reeds are
// found at the riverbank; 0 of your 3 hands gather reeds", and no labour plan ever put a hand there. E33 resumes an agreed
// project once its builders hold the cost; nothing put hands on the cost. E37: after subsistence (E31), a share (some) of
// the hands left goes to the material an agreed project of the household waits on, oldest stall first.

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const ruling = (patch: Partial<WorldRuling> = {}): WorldRuling => ({ feasible: true, reason: 'Within reach.', objectClass: 'thing', archetype: 'workshop',
  seasons: 1, cost: { stocks: [], labor: 1 }, odds: { success: 100, partial: 0, failure: 0 }, capacity: 0, effects: [], risks: [], kind: null, newKind: null, newResources: null, ...patch });
const v9 = { id: 'default', version: String(wave7ProfileVersion) };

function game(seed: string, profile?: { id: string; version: string }, edit?: (world: World) => void) {
  const first = initialSettlement(seed, { years: 12, hazard: 'calm', founders: defaultFounders, startingStocks: { food: 30, timber: 40, stone: 0, reeds: 0, clay: 5, tools: 2 }, ...(profile ? { profile } : {}) });
  edit?.(first);
  const scenes: Scene[] = [baseline(first)];
  const world = () => scenes.at(-1)!.state;
  const play = (): Scene => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: empty, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: {}, ...(plan.worldTurn ? { worldTurn: { value: { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return scenes.at(-1)!;
  };
  const seasons = () => world().settlement!.counters.seasons;
  return { scenes, world, play, seasons };
}
const project = (id: string, patch: Partial<SettlementProject> & Pick<SettlementProject, 'sponsor' | 'object'>): SettlementProject => ({ id, verb: 'build', people: [patch.sponsor],
  terms: terms({ verb: 'build', object: patch.object, people: [patch.sponsor] }), thread: null, status: 'stalled', key: 'k:' + id, ruling: null, rejections: 0, place: null, remaining: 0,
  started: null, finished: null, roll: null, outcome: null, ...patch });
/** A build its household agreed that stalled waiting on reeds, on a planned site. */
function stalledBuild(world: World, id: string, sponsor: string, reeds: number, since = { year: 0, season: 0 }) {
  const house = world.people![sponsor].household;
  const camp = Object.values(world.places!).find(place => place.owners.some(owner => owner.id === house))!;
  const site = 'place:' + id.split(':')[1];
  world.places![site] = { ...structuredClone(camp), id: site, name: 'Reed hall ' + id, purpose: 'a reed-roofed hall', status: 'planned', condition: 0, capacity: 0, built: null, holdings: {},
    builders: [], maintainers: [], project: id, history: [{ year: 0, season: 0, kind: 'planned', text: 'Planned', threads: [] }] };
  world.settlementProjects![id] = project(id, { sponsor, object: 'a reed-roofed hall ' + id, place: site,
    ruling: { source: 'scripted', ruling: ruling({ cost: { stocks: [{ stock: 'reeds', amount: reeds }, { stock: 'timber', amount: 4 }], labor: 2 } }), adjusted: { success: 100, partial: 0, failure: 0 } },
    stall: { reason: 'waiting on reeds', waitingOn: ['reeds'], since, touched: since } });
}
/**
 * As in the live century: Cato's household holds plenty of wood and few reeds, plans [timber most, food some], and its
 * agreed hall waits on 6 reeds (4 missing). The world wrote a riverbank where one worker gathers 3 reeds a season in the
 * warm seasons (at the founding codex's 1 to 1.5, a quarter of two hands does not gather the hall's reeds within the
 * run's twelve years).
 */
const catoStalled = (world: World) => {
  const cato = world.households!['h-cato'];
  cato.stocks = { ...cato.stocks, timber: 90, reeds: 2 };
  world.codexResources!.reeds.wild = [3, 3, 3, 0];
  cato.labour = [{ target: 'timber', share: 'most' }, { target: 'food', share: 'some' }];
  stalledBuild(world, 'project:hall', 'cato', 6);
};

// ---------------------------------------------------------------- the profile

test('profile v10 is current, has the same text as v9, and v9 is archived verbatim (the change is versioned, the text is not)', () => {
  // Wave 9 moved the current profile to v11 (tests/settlement-w9-society.test.ts); v10 stays archived as default@10.json.
  assert.ok(Number(defaultProfileRef.version) >= wave8ProfileVersion);
  assert.equal(JSON.parse(readFileSync(new URL('../packages/scenarios/profiles/default@10.json', import.meta.url), 'utf8')).version, '10');
  assert.equal(JSON.parse(readFileSync(new URL('../packages/scenarios/profiles/default@9.json', import.meta.url), 'utf8')).version, '9');
  const now = loadProfile('default', String(wave8ProfileVersion)), before = loadProfile('default', String(wave7ProfileVersion));
  for (const field of ['residentInstructions', 'worldRulingInstructions', 'worldTurnInstructions', 'narratorInstructions', 'traitDescriptions'] as const) assert.deepEqual(now[field], before[field], field);
});

// ---------------------------------------------------------------- E37: agreed work draws hands

test('a household with a reeds-stalled agreed build and a [timber most, food some] plan puts some of its hands on reeds, and the build resumes and completes (v10)', () => {
  const { world, play, scenes } = game('agreed-work', undefined, catoStalled);
  const house = () => world().households!['h-cato'];
  const hands = handsOf(world(), house());
  const reserve = subsistenceReserve(world(), house(), hands);
  const work = agreedWork(world(), house(), hands - (reserve?.hands ?? 0))!;
  assert.equal(work.project, 'project:hall');
  assert.equal(work.resource, 'reeds');
  assert.equal(work.target, 'reeds');
  assert.ok(work.hands > 0 && work.hands <= (hands - (reserve?.hands ?? 0)) * shareFraction.some + 1e-9, 'a bounded share (some) of the hands left after subsistence');
  const plan = allocateLabour(world(), house(), hands);
  assert.equal(plan.resources.reeds, work.hands, 'its hands gather reeds though its plan names none');
  assert.ok((plan.resources.timber ?? 0) > 0, 'the plan still places the rest');
  // The household sees it as a fact, and the stall line counts those hands.
  const view = residentView(world(), { id: 'v', person: 'cato', seat: 'seat-3', reasons: [] }).household as unknown as { handsToAgreedProjects: { hands: number; project: string; waitingOn: string; work: string } | null };
  assert.deepEqual(view.handsToAgreedProjects, { hands: work.hands, project: 'a reed-roofed hall project:hall', waitingOn: 'reeds', work: 'gathering ' + world().codexResources!.reeds.name });
  assert.equal(stallResourceFacts(world(), 'h-cato')[0].gathering, work.hands);
  assert.doesNotMatch(JSON.stringify(view.handsToAgreedProjects), /recommend|suggest|should|advice/i, 'facts only');

  const start = world().settlement!.counters.seasons;
  for (let guard = 0; guard < 400 && !['succeeded', 'partial', 'failed', 'abandoned'].includes(world().settlementProjects!['project:hall'].status); guard++) play();
  const hall = world().settlementProjects!['project:hall'];
  assert.equal(hall.status, 'succeeded', 'it completed');
  const took = world().settlement!.counters.seasons - start;
  assert.ok(took <= 12, 'within a few seasons: ' + took);
  assert.equal(world().places!['place:hall'].status, 'in_use', 'the hall stands');
  assert.ok(world().places!['place:hall'].history.some(line => line.kind === 'resumed' && /^Resumed: materials now in hand; /.test(line.text)), 'E33 resumed it');
  assert.ok(!scenes.flatMap(scene => scene.events).some(event => event.title.startsWith('World ruling: a reed-roofed hall')), 'the same ruling: no new world call');
  const fallbacks = world().settlement!.fallbacks!.E37;
  assert.ok(fallbacks && fallbacks.fired > 0 && fallbacks.fired < fallbacks.outcomes, 'counted when it changed an allocation: ' + JSON.stringify(fallbacks));
  // Food stays covered: nobody in the household went short while its hands worked toward the hall.
  for (const scene of scenes) assert.ok(!scene.state.households!['h-cato'].unmet, 'no unmet food in scene ' + scene.number);
  assert.equal(compareReplays(scenes).valid, true, 'replay verifies');
});

test('E37 draws on food security, never on food: no hand goes to agreed work while the household holds less than its two-season buffer', () => {
  const { world } = game('agreed-work-food', undefined, world => {
    catoStalled(world);
    world.households!['h-cato'].labour = [{ target: 'timber', share: 'all' }];
  });
  const house = world().households!['h-cato'];
  const hands = handsOf(world(), house);
  const eating = house.members.filter(id => world().people![id].alive).length * foodPerPerson;
  // Just under two seasons of eating: E31 has nothing to reserve (a season is held), and E37 does not fire.
  house.stocks.food = eating * householdBufferSeasons - .5;
  assert.equal(subsistenceReserve(world(), house, hands), null);
  assert.equal(allocateLabour(world(), house, hands).agreed, undefined, 'below the buffer');
  house.stocks.food = 0;
  const short = allocateLabour(world(), house, hands);
  assert.ok((short.subsistence ?? 0) > 0 && short.agreed === undefined, 'short of food: E31 only');
  house.stocks.food = eating * householdBufferSeasons;
  const secure = allocateLabour(world(), house, hands);
  assert.ok(secure.agreed && secure.agreed.hands <= hands * shareFraction.some + 1e-9, 'with the buffer held, a share (some) of the hands goes to reeds');
});

test('upkeep paid in part leaves the stock held toward the oldest agreed stalled project (v10); on v9 upkeep takes it', () => {
  const setup = (world: World) => {
    catoStalled(world);
    world.households!['h-cato'].stocks.reeds = 5;
    world.households!['h-cato'].labour = [{ target: 'food', share: 'all' }];
    world.codexResources!.reeds.wild = [0, 0, 0, 0];
  };
  for (const [profile, expectKept] of [[undefined, true], [v9, false]] as const) {
    const { world, play, scenes } = game('agreed-keep-' + (profile ? 'v9' : 'v10'), profile, setup);
    for (let guard = 0; guard < 40 && world().settlement!.clock.year < 1; guard++) play();
    const reeds = world().households!['h-cato'].stocks.reeds;
    const camp = Object.values(world().places!).find(place => place.id === 'place:camp:h-cato')!;
    if (expectKept) {
      assert.ok(reeds > 4, 'the 5 reeds gathered for the hall were not spent on the camp: ' + reeds);
      assert.ok(camp.history.some(line => line.kind === 'lapsed'), 'the camp\'s upkeep lapsed instead');
    } else assert.ok(reeds < 4.5, 'v9: upkeep took a reed: ' + reeds);
    assert.equal(compareReplays(scenes).valid, true, 'replay verifies');
  }
});

test('E37 is skipped when the plan already puts that many hands on the missing material, and serves the oldest stall first', () => {
  const { world } = game('agreed-work-skip', undefined, world => {
    catoStalled(world);
    world.households!['h-cato'].labour = [{ target: 'reeds', share: 'most' }, { target: 'food', share: 'all' }];
  });
  const house = world().households!['h-cato'];
  const plan = allocateLabour(world(), house, handsOf(world(), house));
  assert.equal(plan.agreed, undefined, 'its own plan already gathers reeds');
  const { world: two } = game('agreed-work-oldest', undefined, world => {
    catoStalled(world);
    world.households!['h-cato'].stocks.stone = 0;
    // A newer stall on stone, and the hall (on reeds) stalled earlier: reeds first, though the stone project sorts first by id.
    world.settlementProjects!['project:hall'].stall = { reason: 'waiting on reeds', waitingOn: ['reeds'], since: { year: 0, season: 0 }, touched: { year: 0, season: 0 } };
    stalledBuild(world, 'project:aaa', 'cato', 0, { year: 0, season: 1 });
    world.settlementProjects!['project:aaa'].ruling!.ruling.cost.stocks = [{ stock: 'stone', amount: 5 }];
    world.settlementProjects!['project:aaa'].stall!.waitingOn = ['stone'];
    world.settlementProjects!['project:aaa'].stall!.reason = 'waiting on stone';
  });
  const cato = two().households!['h-cato'];
  assert.equal(allocateLabour(two(), cato, handsOf(two(), cato)).agreed?.project, 'project:hall');
});

test('runs recorded on profile v9 keep the v9 allocation: no hand goes to reeds and the build never resumes', () => {
  const { world, play, scenes } = game('agreed-work-v9', v9, catoStalled);
  const house = world().households!['h-cato'];
  const plan = allocateLabour(world(), house, handsOf(world(), house));
  assert.equal(plan.resources.reeds ?? 0, 0);
  assert.equal(plan.agreed, undefined);
  assert.ok(!('handsToAgreedProjects' in residentView(world(), { id: 'v', person: 'cato', seat: 'seat-3', reasons: [] }).household));
  for (let guard = 0; guard < 60 && world().settlementProjects!['project:hall'].status === 'stalled'; guard++) play();
  assert.equal(world().settlementProjects!['project:hall'].status, 'abandoned', 'E19 gave it up');
  assert.equal(world().places!['place:hall'].status, 'abandoned');
  assert.equal(world().settlement!.fallbacks!.E37, undefined, 'never counted before v10');
  assert.equal(compareReplays(scenes).valid, true, 'replay verifies');
});
