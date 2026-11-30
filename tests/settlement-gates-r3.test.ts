import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import type { CallResult, ResidentTurn, SettlementInput, SettlementSetup, WorldRuling, WorldTurn } from '../packages/contracts/settlement.ts';
import * as r3 from '../packages/sim/settlement-r3/index.ts';
import { failedGates, silentStalls, societyGates } from './evals/settlement-gates.ts';
import type { Gate } from './evals/settlement-gates.ts';

// Stream G: the gates must bite on the OLD behavior. This plays the frozen rules '3' engine for 50 years with residents
// that behave like last night's live runs (anchored on the prompt's only example), and asserts the society gates FAIL.
// Under the old gates (traceability, cost, shortage) this run passed.

const saved = JSON.parse(readFileSync(new URL('./fixtures/settlement-r3-saves.json', import.meta.url), 'utf8')) as { study: { run: { seed: string; settlement: SettlementSetup } } };
const scripted = <T>(value: T): CallResult<T> => ({ value, attempts: [], source: 'scripted' });
const hash = (text: string) => [...text].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) >>> 0, 7);
type View = ReturnType<typeof r3.residentView>;

/** Last night's residents: every initiative a variant of the prompt's one example; agree to everything. */
function anchoredResident(view: View): ResidentTurn {
  const turn: ResidentTurn = { replies: [], initiative: null, messages: [], social: null, note: null, handover: null };
  for (const thread of view.threads.filter(item => item.awaitingYou)) turn.replies.push({ thread: thread.id, kind: 'accept', text: 'Agreed.', terms: null });
  if (!view.you.seat) return turn;
  const mine = view.threads.some(thread => thread.current.by === view.you.id);
  if (mine) return turn;
  const salt = hash(view.you.id + view.when.year + view.when.season);
  const store = view.places.find(place => place.archetype === 'store' && place.status === 'damaged');
  const objects = ['a raised grain store', 'a raised grain store by the river', 'another raised grain store', 'a terrace grain store', 'a raised grain store on the high ground'];
  turn.initiative = store && salt % 3 === 0
    ? { verb: 'repair', object: 'the raised grain store', people: [view.you.id], zone: null, place: store.id, offer: null, rule: null }
    : { verb: 'build', object: objects[salt % objects.length], people: [view.you.id], zone: view.zones[salt % view.zones.length].id, place: null, offer: null, rule: null };
  return turn;
}
const storeRuling: WorldRuling = { feasible: true, reason: 'Timber and stone are at hand.', objectClass: 'store', archetype: 'store', seasons: 2,
  cost: { stocks: [{ stock: 'timber', amount: 2 }, { stock: 'stone', amount: 2 }], labor: 3 }, odds: { success: 62, partial: 28, failure: 10 }, capacity: 40,
  effects: [{ kind: 'storage', target: 'self', stock: 'food', amount: 40, seasons: null }], risks: [{ hazard: 'fire', note: 'Dry thatch.' }] };
const quiet: WorldTurn = { events: [], note: 'A quiet stretch.' };

function playR3(seed: string, years: number): Scene[] {
  const setup: SettlementSetup = { ...saved.study.run.settlement, years, narrator: false };
  const first = r3.initialSettlement(seed, setup);
  const scenes: Scene[] = [{ number: 0, minute: first.minute, hash: '', state: first, events: [], input: { decisions: [], rulings: {}, routines: false } }];
  while (!r3.settlementComplete(scenes.at(-1)!.state) && scenes.length < 6000) {
    const world: World = scenes.at(-1)!.state, number = scenes.length;
    const plan = r3.prepareSettlement(world, number);
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, scripted(anchoredResident(r3.residentView(world, turn)))])) }
      : { kind: 'season', turns: {}, rulings: Object.fromEntries(plan.rulings.map(request => [request.key, scripted(storeRuling)])), ...(plan.worldTurn ? { worldTurn: scripted(quiet) } : {}) };
    scenes.push(r3.runSettlement(world, number, input));
  }
  return scenes;
}

test('the society gates FAIL the frozen rules 3 engine played the way last night\'s live runs played it', () => {
  const runs = [saved.study.run.seed, 'r3-other'].map(seed => {
    const scenes = playR3(seed, 50);
    return { label: 'rules 3 ' + seed, seed, arm: 'baseline' as const, world: scenes.at(-1)!.state, scenes, corpus: [r3.residentTurnInstructions] };
  });
  const world = runs[0].world;
  assert.ok(world.settlement!.clock.year >= 50, 'the run reached year 50');
  const gates: Record<string, Gate> = societyGates(runs);
  const show = (name: string) => name + ': ' + JSON.stringify(gates[name]).slice(0, 500);
  assert.equal(gates.diversity.pass, false, show('diversity'));
  assert.equal(gates.noPromptEcho.pass, false, show('noPromptEcho'));
  assert.match(gates.noPromptEcho.note ?? '', /grain store/);
  // Ghost plans: projects stall for want of stone and the rules 3 engine writes no stall line on the place.
  assert.ok(silentStalls(world).length > 0, 'the old engine leaves ghost plans: ' + JSON.stringify(Object.values(world.places ?? {}).map(place => place.status)));
  assert.equal(gates.noSilentStalls.pass, false, show('noSilentStalls'));
  for (const name of ['residentProduction', 'institutionsMatter', 'divergence', 'economySane', 'citesOwnValues']) assert.equal(gates[name].pass, false, show(name));
  assert.ok(failedGates(gates).length >= 8, failedGates(gates).join(', '));
});
