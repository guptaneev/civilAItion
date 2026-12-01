import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Scene, World } from '../packages/contracts/index.ts';
import { residentTurnSchema, verbs } from '../packages/contracts/settlement.ts';
import type { ActionTerms, ResidentTurn, SettlementInput } from '../packages/contracts/settlement.ts';
import { effortMax, providerSchema } from '../packages/agency/provider.ts';
import { baseline, runScene } from '../packages/sim/index.ts';
import { Journal } from '../packages/sim/journal.ts';
import { defaultFounders, initialSettlement, prepareSettlement } from '../packages/sim/settlement.ts';
import type { Ctx } from '../packages/sim/settlement.ts';
import * as laws from '../packages/sim/settlement-laws.ts';
import { labourOptions, visibleKinds } from '../packages/sim/settlement-needs.ts';
import { residentEffort } from '../packages/sim/settlement-people.ts';
import { defaultProfileRef, loadProfile, verbOrder } from '../packages/sim/settlement-profiles.ts';
import { setLabour, voiceFor } from '../packages/sim/settlement-threads.ts';
import { residentView } from '../packages/sim/settlement-views.ts';

// Stream B, wave 2 (docs/v4-wave2.md): nothing a resident is shown invites a default or reads as a menu; every mechanism
// gets the same few words; the verbs come in a per-call seeded order; the household voice sets its labour plan; no
// engine regex judges an action too small; default founders differ across life domains; each resident has a recorded
// reasoning effort of their own.

const root = new URL('../', import.meta.url);
const profileText = (file: string) => JSON.parse(readFileSync(new URL('packages/scenarios/profiles/' + file, root), 'utf8')).residentInstructions as string;
const current = () => loadProfile(defaultProfileRef.id, defaultProfileRef.version);
const empty = (): ResidentTurn => ({ replies: [], initiative: null, messages: [], social: null, note: null, handover: null });
const terms = (patch: Partial<ActionTerms> & Pick<ActionTerms, 'verb' | 'object' | 'people'>): ActionTerms => ({ zone: null, place: null, offer: null, rule: null, ...patch });
const ctxOf = (world: World): Ctx => ({ journal: new Journal(world, 1), frozen: world, number: 1, input: { kind: 'round', turns: {}, rulings: {} } });

function game(seed: string) {
  const scenes: Scene[] = [baseline(initialSettlement(seed, { years: 25, hazard: 'calm', founders: defaultFounders }))];
  const world = () => scenes.at(-1)!.state;
  const play = (turns: Record<string, Partial<ResidentTurn>> = {}) => {
    const previous = scenes.at(-1)!;
    const plan = prepareSettlement(previous.state, scenes.length);
    const input: SettlementInput = plan.kind === 'round'
      ? { kind: 'round', rulings: {}, turns: Object.fromEntries(plan.turns.map(turn => [turn.id, { value: { ...empty(), ...turns[turn.person] }, attempts: [], source: 'scripted' as const }])) }
      : { kind: 'season', turns: {}, rulings: {}, ...(plan.worldTurn ? { worldTurn: { value: { events: [], note: '' }, attempts: [], source: 'scripted' as const } } : {}) };
    scenes.push(runScene(previous.state, scenes.length, { decisions: [], rulings: {}, routines: false, settlement: input }).scene);
    return plan;
  };
  return { world, play };
}

// ---------------------------------------------------------------- the profile (H3, M3)

test('the current resident prompt invites no default: ownership, keeper and shares are what the parties agree (H3)', () => {
  const text = current().residentInstructions;
  assert.doesNotMatch(text, /default/i, 'no sentence names a default');
  assert.doesNotMatch(text, /leave (these|them) null[^.]*appl/i);
  assert.doesNotMatch(text, /sponsor'?s household (owns|keeps)|divides evenly/i, 'no fallback regime is described');
  assert.match(text, /whatever the parties agree/);
  // The old sentence is still in the archived v3 (old runs replay it verbatim).
  assert.match(profileText('default@3.json'), /the world's default then applies/);
});

/** What each mechanism's text is, clause by clause (a clause naming several mechanisms is split among them). */
const mechanisms: Record<string, RegExp> = {
  succession: /succession|\bheirs?\b|next holder|holder dies|handover\b(?! you received)/i,
  rules: /\brules?\b(?! on)|custom|institution/i,
  building: /\bowners?\b|\bkeeper\b|keeps it up|\bbuil(d|t)/i,
  labour: /labour|working hands/i,
  trade: /\btrade\b|outsiders/i,
};
function mechanismText(text: string) {
  const clauses = text.split(/[.;:\n]\s*/).filter(Boolean);
  return Object.fromEntries(Object.entries(mechanisms).map(([name, pattern]) => [name, Math.round(clauses.filter(clause => pattern.test(clause))
    .reduce((sum, clause) => sum + clause.length / Object.values(mechanisms).filter(other => other.test(clause)).length, 0))]));
}
const balanced = (sizes: Record<string, number>) => {
  const present = Object.values(sizes).filter(size => size > 0);
  return Math.max(...present) <= 2.5 * Math.min(...present);
};

test('no single mechanism gets disproportionately more instruction text than the others (M3)', () => {
  const text = current().residentInstructions;
  const sizes = mechanismText(text);
  assert.ok(balanced(sizes), 'mechanism text is balanced: ' + JSON.stringify(sizes));
  for (const name of ['succession', 'rules', 'building']) assert.ok(sizes[name] > 0, name + ' is described at all');
  assert.ok(Math.max(sizes.succession, sizes.rules, sizes.building) <= 1.5 * Math.min(sizes.succession, sizes.rules, sizes.building), 'succession, rules and building get about the same words');
  assert.ok(text.split(/[.;:\n]/).filter(clause => /succession/i.test(clause)).length <= 1, 'succession is named once, in the schema description, never a paragraph of its own');
  // The check bites: v3, with its succession paragraph and its ownership-default sentence, fails it.
  assert.equal(balanced(mechanismText(profileText('default@3.json'))), false);
});

test('the verbs are not listed in the instructions; each view lists them in a per-call order drawn from the seed (M3)', () => {
  const text = current().residentInstructions;
  assert.doesNotMatch(text, /build, repair, abandon/, 'no fixed verb list with build first');
  const world = initialSettlement('verbs', { years: 25, hazard: 'calm', founders: defaultFounders });
  const a = verbOrder(world, 's1:turn:ari'), again = verbOrder(world, 's1:turn:ari'), b = verbOrder(world, 's1:turn:bryn');
  assert.deepEqual(a, again, 'deterministic for one call: replay sees the same list');
  assert.deepEqual([...a].sort(), [...verbs].sort(), 'a permutation of the plumbing list');
  assert.notDeepEqual(a, b, 'another call gets another order');
  const firsts = new Set(Array.from({ length: 40 }, (_, index) => verbOrder(world, 'call-' + index)[0]));
  assert.ok(firsts.size >= 8, 'many different verbs come first across calls (' + firsts.size + ')');
  const other = initialSettlement('verbs-2', { years: 25, hazard: 'calm', founders: defaultFounders });
  assert.notDeepEqual(verbOrder(other, 's1:turn:ari'), a, 'another seed, another order');
  assert.deepEqual(residentView(world, { id: 's1:turn:ari', person: 'ari', seat: 'seat-1', reasons: [] }).verbs, a, 'the view carries the order');
});

test('the social message and everything but replies are optional, and the labour field is described neutrally', () => {
  const text = current().residentInstructions;
  assert.match(text, /Everything else is optional: [^.]*a social message/);
  assert.match(text, /labour plan \(labour\) is where its working hands go/);
  assert.doesNotMatch(text, /labour[^.]*(should|must|first|best)/i);
  const schema = providerSchema('resident_turn') as { required: string[] };
  assert.ok(schema.required.includes('labour'), 'the strict provider schema carries labour (nullable)');
  assert.equal(residentTurnSchema.safeParse({ ...empty(), labour: [{ target: 'x', share: 'half' }] }).success, false);
  assert.equal(residentTurnSchema.safeParse(empty()).success, true, 'older turns without the field still parse');
});

// ---------------------------------------------------------------- the view (H4)

test('the resident view has no full codex: only the kinds the person can see, and labour targets as plain ids (H4)', () => {
  const world = initialSettlement('view', { years: 25, hazard: 'calm', founders: defaultFounders });
  // A kind that stands nowhere near Ari's household and that nobody of it uses.
  const far = Object.values(world.settlement!.zones).find(zone => zone.id !== world.households!['h-ari'].zone && !Object.values(world.households!).some(house => house.zone === zone.id));
  world.codexKinds!['kind:far'] = { ...Object.values(world.codexKinds!)[0], id: 'kind:far', name: 'far kind' };
  if (far) world.places!['place:far'] = { ...Object.values(world.places!)[0], id: 'place:far', name: 'far place', kind: 'kind:far', zone: far.id, owners: [{ kind: 'household', id: 'h-bryn' }], builders: ['bryn'], maintainers: [] };
  const view = residentView(world, { id: 'v', person: 'ari', seat: 'seat-1', reasons: [] });
  assert.ok(!('codex' in view), 'no codex digest');
  assert.deepEqual(view.kinds.map(kind => kind.id).sort(), visibleKinds(world, 'ari').map(kind => kind.id).sort().slice(0, laws.viewCaps.kinds));
  if (far) assert.ok(!view.kinds.some(kind => kind.id === 'kind:far'), 'a far kind nobody of the household uses is not shown');
  // Wave 11 (E31, profile v13): the land food target comes first, the rest in labourOptions' order.
  const options = labourOptions(world, 'h-ari').map(item => item.target);
  assert.deepEqual(view.household.labourTargets.map(item => item.target), ['food', ...options.filter(id => id !== 'food')].slice(0, laws.viewCaps.labourTargets));
  // Wave 3 (W3-economy): each target carries what one worker there yields this season as a plain fact, nothing that ranks or advises.
  for (const item of view.household.labourTargets) assert.ok(Object.keys(item).every(key => ['name', 'target', 'perWorkerThisSeason', 'handsNow', 'leftInLand', 'regrowsPerSeason', 'zones', 'workers', 'takesPerSeason',
    // Wave 6 (E32, profile v8): what the household holds of a resource and what its own stalled projects need of it.
    'heldNow', 'yourStalledProjectsNeed',
    // Wave 10 (V3, profile v12): what the household's places take of a resource a year in upkeep.
    'yourUpkeepPerYear',
    // Wave 11 (E31, profile v13): what one worker gathers of food in each season.
    'perWorkerBySeason'].includes(key)), 'targets and facts only, nothing that ranks or advises');
  assert.doesNotMatch(JSON.stringify(view), /recommend|suggest|should|advice/i);
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 40_000);
  assert.equal(view.household.youSpeakForIt, true);
  assert.equal(typeof view.household.shelter, 'number', 'the household’s own state, not food and shelter shortfalls only');
});

// ---------------------------------------------------------------- the turn (H2 labour, M2)

test('the labour field sets the plan for the resident’s own household when they hold its voice; [] clears it', () => {
  const { world, play } = game('labour');
  const target = labourOptions(world(), 'h-ari')[0]?.target ?? 'food';
  play({ ari: { labour: [{ target, share: 'most' }] } });
  assert.deepEqual(world().households!['h-ari'].labour, [{ target, share: 'most' }]);
  // Tam lives in Ari's household but does not speak for it (day-0 constitution): recorded as feedback only.
  assert.equal(voiceFor(world(), 'tam'), 'ari');
  const ctx = ctxOf(world());
  setLabour(ctx, 'tam', [{ target, share: 'all' }]);
  assert.deepEqual(ctx.journal.world.households!['h-ari'].labour, [{ target, share: 'most' }], 'not the voice: the plan is unchanged');
  assert.match(ctx.journal.world.people!.tam.memory.feedback.at(-1)!.text, /labour plan is set by the person who speaks for it/);
  setLabour(ctx, 'ari', []);
  assert.equal(ctx.journal.world.households!['h-ari'].labour, undefined, 'an empty list clears the plan (the day-0 default applies again)');
});

test('no too-small regex: the engine never judges an initiative too small (M2)', () => {
  assert.equal('tooSmallPattern' in laws, false);
  assert.equal('tooSmallExemptVerbs' in laws, false);
  const source = readFileSync(new URL('packages/sim/settlement-threads.ts', root), 'utf8');
  assert.doesNotMatch(source, /tooSmall\s*\(|tooSmallPattern/);
  const { world, play } = game('steps');
  play({ ari: { initiative: terms({ verb: 'build', object: 'stone steps down to the gathering ground', people: ['ari'], zone: world().households!['h-ari'].zone }) } });
  assert.equal(world().settlement!.counters.tooSmall, 0);
  assert.ok(Object.values(world().settlementProjects!).some(project => project.sponsor === 'ari'), 'the initiative went ahead to the world');
});

// ---------------------------------------------------------------- founders (L1) and per-person variety (L4)

test('default founders’ values span many life domains, are values (not objects or food), and each has a voice', () => {
  const values = defaultFounders.flatMap(founder => founder.values);
  assert.ok(defaultFounders.every(founder => founder.values.length >= 2), 'two values each');
  assert.equal(new Set(values).size, values.length, 'no two founders share a value');
  assert.ok(!values.some(value => /\b(food|feed|feeding|fed|hunger|hungry|grain|eat|harvest|store)\b/i.test(value)), 'not food-centred');
  // Domains: each founder's values sit in different parts of life (kinship, fairness, craft, freedom, belief, beauty, memory, standing).
  const domains: Record<string, RegExp> = { kinship: /children|family|line/, fairness: /say|fair|owed/, craft: /craft|master/, freedom: /bound|free/, belief: /rites|songs|sacred/,
    beauty: /beauty/, memory: /remember|dead/, word: /promise/, standing: /stand higher/ };
  const covered = Object.entries(domains).filter(([, pattern]) => values.some(value => pattern.test(value))).map(([name]) => name);
  assert.ok(covered.length >= 6, 'values span at least six life domains: ' + covered.join(', '));
  const voices = defaultFounders.map(founder => founder.traits?.voice);
  assert.ok(voices.every(Boolean) && new Set(voices).size === voices.length, 'each founder speaks in a voice of their own');
  assert.ok(current().traitDescriptions.voice, 'the profile describes the voice trait');
});

test('each resident has a reasoning effort of their own: drawn by seed from profile data, recorded at their first turn (L4)', () => {
  // Wave 3 (W3-gates): live, medium-effort residents took 3-4 times as long as low ones (p50 10 s against 3 s) and all of
  // the 33 incomplete or timed-out resident calls were theirs, so the current profile (v5) keeps everyone at low. The
  // draw itself is checked on v4, the last profile that varied effort.
  assert.deepEqual(current().residentVariety?.efforts, ['low'], 'the current profile runs every resident at low effort');
  const varied = { id: 'default', version: '4' };
  const variety = loadProfile(varied.id, varied.version).residentVariety?.efforts ?? [];
  assert.ok(variety.length >= 2, 'profile v4 varies effort');
  const seen = new Set<string>();
  for (let index = 0; index < 12; index++) {
    const world = initialSettlement('effort-' + index, { years: 25, hazard: 'calm', founders: defaultFounders, profile: varied });
    for (const person of ['ari', 'bryn', 'cato', 'dara']) { const effort = residentEffort(world, person); assert.ok(variety.includes(effort)); assert.equal(residentEffort(world, person), effort); seen.add(effort); }
  }
  assert.deepEqual([...seen].sort(), [...new Set(variety)].sort(), 'every effort in the profile is drawn for someone');
  const { world, play } = game('effort-record');
  const before = residentEffort(world(), 'ari');
  play();
  assert.equal(world().people!.ari.agency?.style?.effort, before, 'recorded on the person, equal to the draw the call used');
  // A run on the v3 profile (no variety) keeps everyone at low and records nothing.
  const old = initialSettlement('effort-v3', { years: 25, hazard: 'calm', founders: defaultFounders, profile: { id: 'default', version: '3' } });
  assert.equal(residentEffort(old, 'ari'), 'low');
  // A medium-effort call gets the reasoning budget again on top of its output cap.
  assert.ok(effortMax('resident_turn', 'medium') > effortMax('resident_turn', 'low'));
});
