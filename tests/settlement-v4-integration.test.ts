import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import { founderProfileSchema, residentTurnSchema, worldRulingProviderSchema } from '../packages/contracts/settlement.ts';
import type { ActionTerms, ResidentTurn, SettlementInput, WorldRuling, WorldTurn } from '../packages/contracts/settlement.ts';
import { baseline, compareReplays, runScene } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import type { Ctx } from '../packages/sim/settlement-core.ts';
import { execute, moverTakings } from '../packages/sim/settlement-actions.ts';
import { affectedParties, initialTier } from '../packages/sim/settlement-threads.ts';
import { moveFallbackResources, shareFraction } from '../packages/sim/settlement-laws.ts';

// Integration of wave 1 (rules '4'): open resources (E1), what movers take (E6), trade with a counterparty (E12),
// teaching ruled by the world (P9), and the explicit role fields that keep live turns off keyword matching (A9).

const empty: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const setup = { years: 25, hazard: 'calm' as const, founders: defaultFounders };
const ctxOf = (world: World, number = 1): Ctx => ({ journal: new Journal(world, number), frozen: world, number, input: { kind: 'round', turns: {}, rulings: {} } });
const flat: WorldRuling = { feasible: true, reason: 'Within reach.', objectClass: 'thing', archetype: 'hall', seasons: 2, cost: { stocks: [], labor: 1 },
  odds: { success: 100, partial: 0, failure: 0 }, capacity: 0, effects: [], risks: [] };
const scripted = <T>(value: T) => ({ value, attempts: [], source: 'scripted' as const });

type Script = { turns?: Record<string, Partial<ResidentTurn>>; ruling?: (key: string, world: World) => WorldRuling | undefined; worldTurn?: (world: World) => WorldTurn };
function game(seed: string) {
  const scenes: Scene[] = [baseline(initialSettlement(seed, setup))];
  const world = () => scenes.at(-1)!.state;
  const play = (script: Script = {}): SettlementInput['kind'] => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    if (script.turns && plan.kind === 'season' && scenes.length < 300) { play({ ruling: script.ruling, worldTurn: script.worldTurn }); return play(script); }
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, scripted({ ...empty, ...script.turns?.[turn.person] })])) }
      : { kind: 'season', turns: {}, rulings: Object.fromEntries(plan.rulings.flatMap(request => { const value = script.ruling?.(request.key, previous.state); return value ? [[request.key, scripted(value)]] : []; })),
        ...(plan.worldTurn ? { worldTurn: scripted(script.worldTurn?.(previous.state) ?? { events: [], note: '' }) } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return plan.kind;
  };
  return { scenes, world, play };
}
const feedbackOf = (world: World, person: string) => world.people![person].memory.feedback.map(item => item.text).join(' ');

test('E1: resources are open: any codex id passes the schemas, and the engine checks ids against the run\'s codex', () => {
  assert.equal(founderProfileSchema.safeParse({ ...defaultFounders[0], stocks: { charcoal: 3, food: 5 } }).success, true);
  assert.equal(worldRulingProviderSchema.safeParse({ ...flat, kind: null, newKind: null, newResources: null, newTechniques: null, cost: { stocks: [{ stock: 'charcoal', amount: 2 }], labor: 1 } }).success, true);
  const turn = residentTurnSchema.parse({ ...empty, initiative: { ...terms({ verb: 'build', object: 'a kiln', people: ['ari'], zone: 'clearing' }), offer: { stock: 'charcoal', share: 'some' } } });
  assert.equal(turn.initiative!.offer!.stock, 'charcoal');
  // Founding keeps only the terrain's resources: a founder's stock of something this terrain has never heard of is dropped.
  const world = initialSettlement('open-1', { ...setup, founders: defaultFounders.map((founder, index) => index ? founder : { ...founder, stocks: { charcoal: 3, food: 5 } }) });
  assert.equal(world.households!['h-ari'].stocks.food, 5);
  assert.equal(world.households!['h-ari'].stocks.charcoal, undefined);
  assert.deepEqual(Object.keys(world.households!['h-ari'].stocks).sort(), Object.keys(world.codexResources!).sort());
  // An offer of a resource the codex lacks is refused with feedback, never acted on.
  const { world: now, play } = game('open-2');
  play({ turns: { ari: { initiative: { ...terms({ verb: 'build', object: 'a kiln', people: ['ari'], zone: 'clearing' }), offer: { stock: 'charcoal', share: 'some' } } } } });
  assert.match(feedbackOf(now(), 'ari'), /Unknown resource charcoal/);
});

test('E6: movers take what their terms name from the household they leave; silent terms fall back to a per-head share', () => {
  const world = initialSettlement('move-1', setup);
  const ari = world.households!['h-ari'];
  assert.equal(ari.members.length, 2);
  // Silent terms: Tam takes half of each fallback resource (one of two members).
  const silent = terms({ verb: 'move_household', object: 'a household of my own', people: ['tam'], zone: 'terrace' });
  assert.deepEqual(moverTakings(world, 'h-ari', ['tam'], silent), Object.fromEntries(moveFallbackResources.map(id => [id, Math.round((ari.stocks[id] ?? 0) / 2 * 100) / 100])));
  const ctx = ctxOf(world);
  execute(ctx, 'tam', silent, null);
  const after = ctx.journal.world;
  const house = Object.values(after.households!).find(item => item.members.includes('tam'))!;
  assert.notEqual(house.id, 'h-ari');
  assert.equal(house.home, null, 'no shelter until the household builds or is offered one');
  assert.deepEqual(Object.keys(house.stocks).sort(), Object.keys(world.codexResources!).sort(), 'every codex resource, not a fixed six');
  for (const id of moveFallbackResources) assert.equal(Math.round((house.stocks[id] + after.households!['h-ari'].stocks[id]) * 100) / 100, ari.stocks[id], 'nothing is created or lost');
  // Explicit terms: the move takes what the offer names, and only that; the household's seat holder must consent.
  const named = { ...silent, offer: { stock: 'timber', share: 'most' as const } };
  assert.deepEqual(moverTakings(world, 'h-ari', ['tam'], named), { timber: Math.round(ari.stocks.timber * shareFraction.most * 100) / 100 });
  assert.deepEqual(affectedParties(world, 'tam', named), ['ari'], 'taking household stocks needs its voice');
  assert.deepEqual(affectedParties(world, 'tam', silent), [], 'leaving with a per-head share is their own affair');
});

test('E12: a trade needs a counterparty: another household on agreed terms, or outsiders the world brought', () => {
  // Between households: the sponsor gives its offer and receives its want, as a share of what each side holds.
  const world = initialSettlement('trade-1', setup);
  const deal = { ...terms({ verb: 'open_trade', object: 'timber for grain', people: ['ari', 'bryn'] }), offer: { stock: 'timber', share: 'some' as const }, want: { stock: 'food', share: 'some' as const } };
  assert.deepEqual(affectedParties(world, 'ari', deal), ['bryn'], 'the other household consents');
  const ctx = ctxOf(world);
  execute(ctx, 'ari', deal, null);
  const after = ctx.journal.world;
  const gave = Math.round(world.households!['h-ari'].stocks.timber * shareFraction.some * 100) / 100, got = Math.round(world.households!['h-bryn'].stocks.food * shareFraction.some * 100) / 100;
  assert.equal(after.households!['h-ari'].stocks.timber, Math.round((world.households!['h-ari'].stocks.timber - gave) * 100) / 100);
  assert.equal(after.households!['h-bryn'].stocks.timber, Math.round((world.households!['h-bryn'].stocks.timber + gave) * 100) / 100);
  assert.equal(after.households!['h-ari'].stocks.food, Math.round((world.households!['h-ari'].stocks.food + got) * 100) / 100);
  assert.equal(Object.keys(after.settlementProjects!).length, 0, 'a household trade never asks the world for a ruling');

  // With no one to trade with, the initiative is refused with feedback.
  const { world: now, play } = game('trade-2');
  const alone = { ...terms({ verb: 'open_trade', object: 'trade', people: ['ari'] }), offer: { stock: 'timber', share: 'some' as const }, want: { stock: 'tools', share: 'some' as const } };
  play({ turns: { ari: { initiative: alone } } });
  assert.match(feedbackOf(now(), 'ari'), /no one to trade with/);

  // Outsiders: a world event brings traders with wants and offers; the ruling may bring in only what they offer.
  const visit: WorldTurn = { events: [{ kind: 'caravan', zone: null, severity: 1, text: 'A caravan arrives.', reach: 'none', damage: null, effects: null, arrivals: null,
    trade: { wants: ['timber'], offers: ['tools'], seasons: 4 } }], note: '' };
  const market = game('trade-3');
  for (let i = 0; i < 10 && !market.world().settlement!.economy!.outsiders?.length; i++) market.play({ worldTurn: () => visit });
  assert.deepEqual(market.world().settlement!.economy!.outsiders!.map(item => [item.wants, item.offers]), [[['timber'], ['tools']]]);
  assert.ok(market.world().settlement!.wakes.some(item => item.kind === 'arrival' && /want timber and offer tools/.test(item.reason)));
  const before = market.world().households!['h-ari'].stocks;
  const fair: WorldRuling = { ...flat, effects: [{ kind: 'stock', target: null, stock: 'tools', amount: 2, seasons: null }, { kind: 'stock', target: null, stock: 'timber', amount: -1, seasons: null }] };
  const greedy: WorldRuling = { ...flat, effects: [{ kind: 'stock', target: null, stock: 'stone', amount: 2, seasons: null }] };
  let ruling = greedy;
  const rejected = () => market.scenes.flatMap(scene => scene.events).some(event => event.title === 'Ruling rejected by the validator' && /do not offer stone/.test(event.detail));
  // One rejection (two would stall the site, E17), then a ruling that keeps to the outsiders' terms.
  for (let i = 0; i < 12 && !rejected(); i++) market.play(i === 0 ? { turns: { ari: { initiative: alone } }, ruling: () => ruling } : { ruling: () => ruling });
  assert.ok(rejected(), 'a ruling that brings what the outsiders do not offer is rejected');
  ruling = fair;
  for (let i = 0; i < 16 && !Object.values(market.world().settlementProjects!).some(item => item.status === 'succeeded'); i++) market.play({ ruling: () => ruling });
  const done = Object.values(market.world().settlementProjects!).find(item => item.status === 'succeeded');
  assert.ok(done, 'the trade with the outsiders went through once the ruling kept to their wants and offers');
  assert.ok(market.world().households!['h-ari'].stocks.tools > before.tools, 'the tools the outsiders offered came in');
  assert.equal(compareReplays(market.scenes).valid, true);
});

test('P9: teaching is ruled by the world once per skill (time and level), capped at the teacher\'s level', () => {
  const { world, play, scenes } = game('teach-1');
  const asked: string[] = [];
  const ruling = (key: string) => { asked.push(key); return { ...flat, seasons: 1, effects: [{ kind: 'skill', target: null, stock: null, amount: 5, seasons: null }] }; };
  // Cato (farming 3) teaches Lio; the world says a learner reaches level 5, but no one learns past their teacher.
  play({ turns: { cato: { initiative: terms({ verb: 'teach', object: 'farming', people: ['cato', 'lio'] }) } }, ruling });
  for (let i = 0; i < 12 && !world().people!.lio.skills.farming; i++) play({ ruling });
  assert.equal(world().people!.lio.skills.farming?.level, world().people!.cato.skills.farming.level);
  assert.equal(world().people!.lio.skills.farming?.teacher, 'cato');
  assert.ok(asked.includes('teach|farming'));
  // The same skill again reuses the ruling (one world call per skill).
  const calls = asked.length;
  play({ turns: { cato: { initiative: terms({ verb: 'teach', object: 'Farming', people: ['cato', 'pell'] }) } }, ruling });
  for (let i = 0; i < 6; i++) play({ ruling });
  assert.equal(asked.length, calls, 'a cached teaching ruling is reused');
  // Someone without the skill cannot teach it.
  play({ turns: { ari: { initiative: terms({ verb: 'teach', object: 'herding', people: ['ari', 'tam'] }) } }, ruling });
  assert.match(feedbackOf(world(), 'ari'), /do not hold that skill/);
  assert.equal(compareReplays(scenes).valid, true);
});

test('A9: a live turn always carries the explicit role fields, so rules 4 never reads role words; only scripted legacy terms do', () => {
  const world = initialSettlement('roles-1', setup);
  const words = terms({ verb: 'take_role', object: 'take the empty seat as heir and successor', people: ['tam'] });
  // A live turn is parsed by the provider schema: absent fields become null, which is the explicit "no seat, no heir".
  const live = residentTurnSchema.parse({ ...empty, initiative: words }).initiative!;
  for (const field of ['owners', 'keeper', 'shares', 'heir', 'seat', 'wording', 'want'] as const) assert.equal(live[field], null, field);
  assert.notEqual(initialTier(world, 'tam', live, 'action'), 'contested', 'the words alone make nothing a seat claim');
  // Terms recorded without the fields (old scripts) still read the words, so those runs replay unchanged.
  assert.equal(initialTier(world, 'tam', words, 'action'), 'contested');
});
