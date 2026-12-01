import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { World } from '../packages/contracts/index.ts';
import type { SettlementSetup } from '../packages/contracts/settlement.ts';
import { playScripted, scripts } from '../packages/scenarios/grain-store.ts';
import { scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { Journal } from '../packages/sim/journal.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { w } from '../packages/sim/settlement-core.ts';
import { defaultFounders, initialSettlement } from '../packages/sim/settlement.ts';
import { departure, lawPartneringV17, partnersBeyond, wave15ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { crowdedForBirth, housing, newPerson, pairSingles, roomElsewhere, yearEnd } from '../packages/sim/settlement-people.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { Store } from '../packages/store/index.ts';
import { runSettlementStudy } from './evals/settlement-study.ts';

// Wave 15 (profile v17): demographic collapse. The curated v16 centuries (.data/curated/terraced-bank.sqlite and
// divided-founders.sqlite, read only) fell from 10 founders to 5 and to 1 with food adequate in most years. Root causes:
// 1. Crowding for a birth (P2/P11) was "more people than shelter" with camps for 3 or 4, so a couple with two children
//    and a grandparent, or any household whose camp had fallen to ruin, bore at 35% of the base: 37 of the divided
//    founders' 43 couple-years and 45 of the terraced bank's 104 were crowded.
// 2. Crowding drove young adults away while other households had room (terraced bank: Tobin's household lived 24 years in
//    a ruined camp and lost 4 young adults while Hale's and Sefa's camps had 2 or 3 places spare), and it parted couples
//    (divided founders: all 4 crowding departures left a partner of child-bearing age behind).
// 3. A closed population of ten runs out of partners: of the fertile-age years adults spent single, 82 of 139 (terraced
//    bank) and 94 of 129 (divided founders) had nobody in the settlement they could pair with; the world sent no newcomers
//    in either run, and P10's cross-household pool opened only at 21.

const v16 = { id: 'default', version: '16' };
const root = new URL('../', import.meta.url);
const ctxOf = (world: World): Ctx => ({ journal: new Journal(world, 1), frozen: world, number: 1, input: { kind: 'season', turns: {}, rulings: {} } });
const setupOf = (profile = defaultProfileRef): SettlementSetup => ({ years: 40, hazard: 'calm', founders: defaultFounders, profile });
const living = (world: World, house: string) => world.households![house].members.filter(id => world.people![id]?.alive);
/** Adds a person of `age` to `house` (no parents, generation 2 so they are nobody's founding kin unless they share an origin). */
function add(world: World, id: string, house: string, age: number, partner?: string) {
  world.people![id] = { ...newPerson(id, id, world.settlement!.clock.year - age, house, null, undefined, 2), origin: 'elsewhere:' + id, ...(partner ? { agency: { partner, partnerBy: 'law' as const } } : {}) };
  world.households![house].members.push(id);
}
/** Ruins every shelter a household owns, so it has none. */
const unhouse = (world: World, house: string) => {
  for (const place of Object.values(world.places!)) if (place.owners.some(owner => owner.id === house)) { place.status = 'abandoned'; place.condition = 0; }
};

test('profile v17 is current; v16 is archived verbatim; v17 states the people rules as facts', () => {
  assert.ok(Number(defaultProfileRef.version) >= wave15ProfileVersion, 'v17 or later is current (v18 from wave 16)');
  const head = execFileSync('git', ['show', 'a0e4926:packages/scenarios/profiles/default.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(JSON.parse(head).version, '16');
  assert.equal(readFileSync(new URL('packages/scenarios/profiles/default@16.json', root), 'utf8'), head);
  const now = loadProfile('default', '17'), before = loadProfile('default', '16');
  for (const field of ['worldRulingInstructions', 'worldTurnInstructions', 'narratorInstructions', 'compilerInstructions', 'terrainInstructions', 'foundingInstructions', 'traitDescriptions', 'residentVariety'] as const)
    assert.deepEqual(now[field], before[field], field + ' is unchanged');
  assert.match(now.residentInstructions, /moves in with a household that has room before leaving the settlement, and crowding never parts partners/);
  assert.match(now.residentInstructions, /for a year as adults are paired/);
});

test('P2/P11 (v17): a household is too crowded for a birth only past its shelter plus the P5 margin; v16 counted one over', () => {
  for (const [profile, crowdedAtOneOver] of [[v16, true], [defaultProfileRef, false]] as const) {
    const world = initialSettlement('w15-crowd', setupOf(profile));
    const house = Object.keys(world.households!).sort()[0];
    const shelter = housing(world, house);
    let n = 0;
    while (living(world, house).length < shelter + 1) add(world, 'kid' + n++, house, 4);
    assert.equal(crowdedForBirth(world, house), crowdedAtOneOver, 'one over shelter, profile ' + profile.version);
    while (living(world, house).length < shelter + departure.crowdMargin + 1) add(world, 'kid' + n++, house, 4);
    assert.equal(crowdedForBirth(world, house), true, 'past the margin, profile ' + profile.version);
  }
});

test('P16/P17 (v17): crowding moves a young adult to the household with room instead of driving them away, and never parts partners', () => {
  let lodged = 0, left = 0, partedV17 = 0, leftV16 = 0;
  for (let index = 0; index < 40; index++) {
    for (const profile of [v16, defaultProfileRef]) {
      const world = initialSettlement('w15-room-' + index, setupOf(profile));
      const [crowded, roomy] = Object.keys(world.households!).sort();
      unhouse(world, crowded);
      // Three single young adults and one couple in a household with no shelter left; another household has room.
      for (const id of ['ya', 'yb', 'yc']) add(world, id, crowded, 17);
      add(world, 'pa', crowded, 25, 'pb'); add(world, 'pb', crowded, 24, 'pa');
      for (const id of Object.keys(world.households!)) if (id !== crowded && id !== roomy) unhouse(world, id);
      // Room enough for everyone who might be moved in one year.
      for (const place of Object.values(world.places!)) if (place.owners.some(owner => owner.id === roomy) && place.status !== 'abandoned') place.capacity = 20;
      assert.ok(housing(world, roomy) - living(world, roomy).length >= 5, 'the other household has room');
      assert.equal(roomElsewhere(world, crowded), roomy);
      const ctx = ctxOf(world);
      yearEnd(ctx, world.settlement!.clock.year);
      const after = w(ctx);
      const events = ctx.journal.events;
      if (profile === v16) { leftV16 += events.filter(event => /left the settlement/.test(event.title) && /no room at home/.test(event.detail)).length; continue; }
      lodged += events.filter(event => / moved in with /.test(event.title)).length;
      left += events.filter(event => /left the settlement/.test(event.title) && /no room at home/.test(event.detail)).length;
      partedV17 += ['pa', 'pb'].filter(id => after.people![id].left != null || after.people![id].household !== crowded).length;
      for (const event of events.filter(item => / moved in with /.test(item.title))) {
        const who = after.people![event.subject!];
        assert.equal(who.household, roomy, 'moved to the household with room');
        assert.ok(after.households![roomy].members.includes(who.id) && !after.households![crowded].members.includes(who.id));
        assert.ok(after.settlement!.wakes.some(wake => wake.person === who.id && wake.kind === 'arrival'), 'the person is told');
      }
    }
  }
  assert.ok(leftV16 > 0, 'v16: crowding drove people away while another household had room (' + leftV16 + ')');
  assert.ok(lodged > 0, 'v17: some moved in where there was room (' + lodged + ')');
  assert.equal(left, 0, 'v17: nobody left while a household had room');
  assert.equal(partedV17, 0, 'v17: crowding never moved or drove away a partner');
});

test('P16 (v17): with no room anywhere, crowding still drives someone away', () => {
  let left = 0;
  for (let index = 0; index < 40 && !left; index++) {
    const world = initialSettlement('w15-noroom-' + index, setupOf());
    for (const id of Object.keys(world.households!)) unhouse(world, id);
    const house = Object.keys(world.households!).sort()[0];
    for (const id of ['ya', 'yb', 'yc', 'yd']) add(world, id, house, 17);
    assert.equal(roomElsewhere(world, house), null);
    const ctx = ctxOf(world);
    yearEnd(ctx, world.settlement!.clock.year);
    left += ctx.journal.events.filter(event => /left the settlement/.test(event.title) && /no room at home/.test(event.detail)).length;
  }
  assert.ok(left > 0);
});

test('P10 (v17): the cross-household pool opens after one year as an adult of child-bearing age', () => {
  assert.equal(lawPartneringV17.singleYears, 1);
  const pairedAt = (profile: typeof v16) => {
    for (let index = 0; index < 30; index++) {
      const world = initialSettlement('w15-pair-' + index, setupOf(profile));
      for (const person of Object.values(world.people!)) person.born = world.settlement!.clock.year - 60;
      const [a, b] = Object.keys(world.households!).sort();
      add(world, 'xa', a, 19); add(world, 'xb', b, 19);
      const ctx = ctxOf(world);
      pairSingles(ctx, world.settlement!.clock.year);
      if (w(ctx).people!.xa.agency?.partner === 'xb') return true;
    }
    return false;
  };
  assert.equal(pairedAt(v16), false, 'v16: nobody of 19 is in the cross-household pool');
  assert.equal(pairedAt(defaultProfileRef), true, 'v17: two single 19-year-olds of different households may pair');
});

test('P18 (v17): a single adult with nobody here to pair with is joined by a partner from beyond; never while a partner is possible here', () => {
  const run = (profile: typeof v16, rival: boolean) => {
    const world = initialSettlement('w15-beyond', setupOf(profile));
    const house = Object.keys(world.households!).sort()[0];
    // Every founder is partnered already or too old, so the lone single adult has nobody (unless a rival single lives here).
    for (const person of Object.values(world.people!)) person.born = world.settlement!.clock.year - 60;
    add(world, 'solo', house, 25);
    if (rival) add(world, 'rival', Object.keys(world.households!).sort()[1], 27);
    let current = world;
    for (let year = 0; year < 30; year++) {
      current.settlement!.clock.year = year;
      if (rival) { current.people!.rival.agency = { ...current.people!.rival.agency, asked: 'solo' }; }
      const ctx = ctxOf(current);
      pairSingles(ctx, year);
      current = w(ctx);
      if (current.people!.solo.agency?.partner) return { world: current, year };
    }
    return { world: current, year: null };
  };
  const found = run(defaultProfileRef, false);
  assert.notEqual(found.year, null, 'a partner came within 30 years');
  const partner = found.world.people![found.world.people!.solo.agency!.partner!];
  assert.equal(partner.agency?.partner, 'solo');
  assert.equal(partner.household, found.world.people!.solo.household, 'the newcomer lives in the person’s household');
  assert.ok(Math.abs((found.world.settlement!.clock.year - partner.born) - (found.world.settlement!.clock.year - found.world.people!.solo.born)) <= partnersBeyond.ageSpread);
  assert.ok(found.world.settlement!.fallbacks!.P18.fired >= 1);
  assert.ok(found.world.settlement!.wakes.some(wake => wake.person === partner.id && wake.kind === 'arrival'), 'the newcomer has a turn');
  assert.equal(run(v16, false).year, null, 'v16: no partner from beyond');
  assert.equal(run(defaultProfileRef, true).year, null, 'v17: someone here could pair (an ask is pending), so nobody comes from beyond');
});

// ---------------------------------------------------------------- centuries

const century = (id: string, seed: string, profile = defaultProfileRef) => {
  const scenario = scenarios.find(item => item.id === id)!;
  const scenes = playScripted(seed, { ...scenario.setup, script: 'quiet', profile }, scripts.quiet);
  const world = scenes.at(-1)!.state;
  return { founders: Object.values(scenes[0].state.people!).filter(person => person.alive).length, alive: Object.values(world.people!).filter(person => person.alive).length, year: world.settlement!.clock.year, ...world.settlement!.demography! };
};

test('quiet scripted centuries of the curated scenarios: v16 collapses as the live runs did; v17 keeps the founders\' number with plausible births', () => {
  // Quiet residents do nothing at all (no keeping, no building): every camp falls to ruin, the hardest case.
  for (const id of ['terraced-bank', 'divided-founders']) {
    const seeds = ['p1', 'p2', 'p3'];
    const before = seeds.map(seed => century(id, seed, v16)), after = seeds.map(seed => century(id, seed));
    const founders = after[0].founders;
    assert.equal(founders, 10);
    console.log(id + ' v16: ' + JSON.stringify(before) + '\n' + id + ' v17: ' + JSON.stringify(after));
    assert.ok(before.every(item => item.alive < founders / 2), id + ': v16 collapses');
    assert.ok(after.every(item => item.year === 100));
    const median = [...after].sort((a, b) => a.alive - b.alive)[1];
    assert.ok(median.alive >= founders, id + ': the median v17 century keeps the founders\' number: ' + median.alive);
    assert.ok(after.every(item => item.alive > founders / 2), id + ': no v17 century collapses');
    for (const item of after) assert.ok(item.births >= 20 && item.births <= 80, 'plausible births: ' + item.births);
  }
});

test('chatty centuries of the curated scenarios (world founding, residents who build and keep) persist and grow on v17', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'civil-w15-'));
  try {
    for (const id of ['terraced-bank', 'divided-founders']) {
      const database = join(dir, id + '.sqlite');
      // Pinned to v17 (the default moved to v18 in wave 16, which changes no people rule).
      const result = await runSettlementStudy({ seeds: [id + '-w15'], years: 100, maxDollars: 20, repeats: 1, variantSeat: null, scenario: id, live: false, parallel: false, narrator: false, agents: 'chatty', database, verify: false, found: true, profile: '17' });
      const store = new Store(database, { readOnly: true });
      try {
        const run = store.list()[0];
        const last = store.sceneIndex(run.id, 1e9).at(-1)!.number;
        const world = store.scene(run.id, last)!.state;
        const alive = Object.values(world.people!).filter(person => person.alive).length;
        const founders = Object.values(store.scene(run.id, 0)!.state.people!).filter(person => person.alive).length;
        const demography = world.settlement!.demography!;
        console.log(id + ' chatty v17: alive ' + alive + ' ' + JSON.stringify(demography));
        assert.equal(world.settlement!.profile!.version, '17');
        assert.equal(world.settlement!.clock.year, 100);
        assert.ok(alive >= founders, id + ': keeps at least the founders\' number: ' + alive);
        assert.ok(demography.births >= 30, id + ': births ' + demography.births);
        assert.ok(demography.departures <= demography.births / 3, id + ': departures stay a minor flow: ' + demography.departures);
        // A larger living population makes more resident calls; the money stays inside the governor's bounds.
        const paced = result.runs[0];
        console.log(id + ' chatty v17: ' + paced.residentCallsPerYear + ' resident calls a year, $' + paced.spend + ', projected $' + paced.projectedCenturyAtLiveRate);
        for (const envelope of paced.envelopes) assert.ok(envelope.within, 'era ' + envelope.era + ' within its envelope');
        assert.equal(paced.pools.headroom, 0);
        assert.ok(paced.spend <= 18 && paced.projectedCenturyAtLiveRate <= 16, 'within the $18 allocation and the $16 projection: $' + paced.spend);
      } finally { store.close(); }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
