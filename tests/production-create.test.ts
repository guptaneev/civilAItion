import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import { blankDraft, capIssue, capLimits, draftFromScenario, draftIssues, draftReady, durationRange, editFounder, estimateRun, founderChange, founderEdit, founderIssues, keyLooksRight,
  moneyRange, suggestedRaise, visitorSetup, yearsCovered } from '../apps/viewer/create.ts';
import { developerFlag, parseRoute } from '../apps/viewer/router.ts';
import { cleanFounder } from '../apps/viewer/settlement.ts';
import { founderProfileSchema, settlementSetupSchema } from '../packages/contracts/settlement.ts';
import type { FounderProfile } from '../packages/contracts/settlement.ts';
import { scenarios } from '../packages/scenarios/settlement-scenarios.ts';
import { defaultFounders } from '../packages/sim/settlement.ts';
import { sentinel } from './fixtures/responses.ts';
import { settlementTransport } from './fixtures/settlement.ts';

// "Start your own" (#/create): the cost and time estimates, the founder form's checks (which must agree with the server's
// own schemas), the setup it sends, and the fork-a-founder change.

const river = scenarios.find(item => item.id === 'riverbank')!;
const founder = (patch: Partial<FounderProfile> = {}): FounderProfile => ({ ...structuredClone(river.setup.founders[0]), ...patch });

test('estimates scale the measured century ($12-18, 35-45 minutes) by years, and say how far a cap goes', () => {
  const century = estimateRun(100);
  assert.deepEqual(century.minutes, { low: 35, high: 45 });
  assert.deepEqual(century.dollars, { low: 12.01, high: 18.05 }, 'a century plus the founding world call');
  const quarter = estimateRun(25);
  assert.deepEqual(quarter.dollars, { low: 3.01, high: 4.55 });
  assert.deepEqual(quarter.minutes, { low: 9, high: 11 });
  assert.equal(quarter.terrain, null);
  const described = estimateRun(50, { describedTerrain: true });
  assert.deepEqual(described.dollars, { low: 6.02, high: 9.1 }, 'a described terrain adds one more world call');
  assert.ok(described.terrain);
  assert.deepEqual(estimateRun(100, { founding: false }).dollars, { low: 12, high: 18 }, 'a fork makes no founding call');
  assert.equal(moneyRange(quarter.dollars), '$3.01–$4.55');
  assert.equal(durationRange(quarter.minutes), 'about 9–11 minutes');
  assert.equal(durationRange({ low: 105, high: 135 }), 'about 1.8–2.3 hours');
  // The default $2 cap covers 10 to 16 years; $25 covers a whole 100-year run at the low rate, not at the high one.
  assert.deepEqual(yearsCovered(2, 25), { low: 10, high: 16 });
  assert.deepEqual(yearsCovered(25, 100), { low: 100, high: 100 });
  assert.deepEqual(yearsCovered(15, 100), { low: 83, high: 100 });
  assert.deepEqual(yearsCovered(0.01, 25), { low: 0, high: 0 });
});

test('the cap follows the server: its default and maximum, a minimum, and a raise that covers the rest of the run', () => {
  const limits = capLimits({ spendCap: 2_000_000, maxSpendCap: 50_000_000 });
  assert.deepEqual(limits, { defaultDollars: 2, maxDollars: 50, minDollars: 0.1 });
  assert.equal(capIssue(2, limits), null);
  assert.match(capIssue(51, limits)!, /at most \$50\.00/);
  assert.match(capIssue(0.05, limits)!, /at least \$0\.10/);
  assert.match(capIssue(Number.NaN, limits)!, /Enter a dollar amount/);
  assert.equal(capLimits(null).maxDollars, 100, 'a local server keeps the per-run maximum');
  assert.equal(suggestedRaise(2, 15, limits), 5, '$2 plus 15 years at $0.18');
  assert.equal(suggestedRaise(2, 0, limits), 3, 'always at least a dollar more');
  assert.equal(suggestedRaise(45, 100, limits), 50, 'never above the server maximum');
});

test('the key check matches what the server accepts, and never needs to see more than the shape', () => {
  assert.ok(keyLooksRight(sentinel));
  assert.ok(keyLooksRight('  sk-abcdefgh12  '));
  assert.equal(keyLooksRight('sk-short'), false);
  assert.equal(keyLooksRight('pk-abcdefghijkl'), false);
  assert.equal(keyLooksRight(sentinel + ' x'), false, 'no spaces inside');
  assert.equal(keyLooksRight(sentinel + '\r\nx'), false);
});

test('founder checks use the server schema plus the form shape (two values, one or two skills)', () => {
  for (const scenario of scenarios) for (const item of scenario.setup.founders) assert.deepEqual(founderIssues(item), [], scenario.id + ' ' + item.name);
  assert.deepEqual(founderIssues(founder({ name: '   ' })), ['Every founder needs a name.']);
  assert.deepEqual(founderIssues(founder({ age: 12 })), ['Age must be a whole number from 16 to 80.']);
  assert.deepEqual(founderIssues(founder({ age: 30.5 })), ['Age must be a whole number from 16 to 80.']);
  assert.deepEqual(founderIssues(founder({ values: ['a', 'b', 'c'] })), ['Choose at most 2 values.']);
  assert.deepEqual(founderIssues(founder({ values: ['x'.repeat(81)] })), ['Value 1 is too long (80 characters at most).']);
  assert.deepEqual(founderIssues(founder({ skills: [] })), ['Give at least one skill.']);
  assert.deepEqual(founderIssues(founder({ skills: [{ name: '  ', level: 2 }] })), ['Give at least one skill.'], 'a blank skill row is dropped, as the server would');
  assert.deepEqual(founderIssues(founder({ skills: [{ name: 'a', level: 1 }, { name: 'b', level: 1 }, { name: 'c', level: 1 }] })), ['Choose at most 2 skills.']);
  assert.deepEqual(founderIssues(founder({ skills: [{ name: 'masonry', level: 1 }, { name: 'Masonry', level: 2 }] })), ['Each skill appears once.']);
  assert.deepEqual(founderIssues(founder({ skills: [{ name: 'masonry', level: 7 }] })), ['Skill 1 level must be from 1 to 5.']);
  assert.deepEqual(founderIssues(founder({ household: { name: '', members: [] } })), ['Household needs a name.']);
  assert.deepEqual(founderIssues(founder({ household: { name: 'H', members: [{ name: 'Kid', age: 90 }] } })), ['Member 1 age must be from 0 to 80.']);
  assert.deepEqual(founderIssues(founder({ temperament: 't'.repeat(121) })), ['Temperament is too long (120 characters at most).']);
  // Agreement with the server: whatever the form accepts, the server's founder schema accepts too.
  const samples = [founder(), founder({ name: ' Ari ', values: [' a ', ''], skills: [{ name: ' x ', level: 3 }, { name: '', level: 1 }] }), ...defaultFounders.map(item => ({ ...item, values: item.values.slice(0, 2) }))];
  for (const sample of samples) {
    assert.deepEqual(founderIssues(sample), []);
    assert.ok(founderProfileSchema.safeParse(cleanFounder(sample)).success);
  }
});

test('a world draft: a starter or a blank one, a household that follows its founder, and a setup the server schema accepts', () => {
  const draft = draftFromScenario(river, 50);
  assert.equal(draft.years, 50);
  assert.equal(draft.terrain, 'river-bend');
  const issues = draftIssues(draft, 2);
  assert.ok(draftReady(issues), JSON.stringify(issues));
  const setup = visitorSetup(draft, 2.5);
  assert.ok(settlementSetupSchema.safeParse(setup).success);
  assert.equal(setup.spendCap, 2_500_000);
  assert.equal(setup.narrator, true);
  assert.equal(setup.terrain, 'river-bend');
  assert.equal(setup.scenario, 'riverbank');
  assert.equal(setup.terrainPrompt, undefined);
  // Described land: the prompt replaces the preset; an empty description is an issue.
  const described = { ...draft, terrainMode: 'describe' as const, terrainPrompt: '' };
  assert.deepEqual(draftIssues(described, 2).world, ['Describe the land in one line, or pick a terrain.']);
  const prompted = visitorSetup({ ...described, terrainPrompt: '  a cold lake shore  ' }, 2);
  assert.equal(prompted.terrainPrompt, 'a cold lake shore');
  assert.equal(prompted.terrain, undefined);
  // Names must differ; a horizon outside 25/50/100 is refused.
  const twins = editFounder(draft, 1, { name: 'Ari' });
  assert.deepEqual(draftIssues(twins, 2).world, ['Give each founder a different name.']);
  assert.deepEqual(draftIssues({ ...draft, years: 70 as never }, 2).world, ['Choose 25, 50 or 100 years.']);
  // A household named after its founder follows a rename; one with its own name keeps it.
  const renamed = editFounder(draft, 0, { name: 'Oona' });
  assert.equal(renamed.founders[0].household.name, "Oona's household");
  const own = editFounder(editFounder(draft, 0, { household: { name: 'The Mill', members: [] } }), 0, { name: 'Oona' });
  assert.equal(own.founders[0].household.name, 'The Mill');
  // A blank world: four seats, every one needing a name and a skill, the stocks kept.
  const blank = blankDraft(defaultFounders, 'open-plain');
  assert.equal(blank.founders.length, 4);
  const blankIssues = draftIssues(blank, 2);
  assert.equal(draftReady(blankIssues), false);
  for (const list of blankIssues.founders) assert.deepEqual(list, ['Give at least one skill.', 'Every founder needs a name.', 'Household needs a name.']);
  let filled = blank;
  ['Ona', 'Pim', 'Quill', 'Rue'].forEach((name, n) => { filled = editFounder(filled, n, { name, skills: [{ name: 'weaving', level: 2 }] }); });
  assert.ok(draftReady(draftIssues(filled, 2)), JSON.stringify(draftIssues(filled, 2)));
  assert.equal(filled.founders[3].household.name, "Rue's household");
});

test('fork a founder: only what changed is sent, a dropped skill goes at level 0, and bad edits are explained', () => {
  const person = { id: 'ari', name: 'Ari', values: ['security', 'promises'], temperament: 'careful', skills: [{ name: 'carpentry', level: 2 }] };
  const edit = founderEdit(person);
  assert.deepEqual(founderChange(person, edit), { ok: false, issues: ['Change something about this founder first.'] });
  const changed = founderChange(person, { ...edit, name: 'Ash', temperament: 'reckless', skills: [{ name: 'Trading', level: 3 }] });
  assert.ok(changed.ok);
  assert.deepEqual(changed.change, { kind: 'founder', person: 'ari', name: 'Ash', temperament: 'reckless', skills: [{ name: 'trading', level: 3 }, { name: 'carpentry', level: 0 }] });
  const traits = founderChange(person, { ...edit, traits: 'risk: drawn to the untried' });
  assert.ok(traits.ok && traits.change.traits?.risk === 'drawn to the untried');
  assert.deepEqual(founderChange(person, { ...edit, name: '' }), { ok: false, issues: ['Every founder needs a name.'] });
  assert.deepEqual(founderChange(person, { ...edit, skills: [] }), { ok: false, issues: ['Give at least one skill.'] });
  assert.deepEqual(founderChange(person, { ...edit, traits: 'no colon here' }), { ok: false, issues: ['Write traits one per line, as "trait: how they are".'] });
});

test('routes: #/create, and the developer flag from the query or the hash', () => {
  assert.deepEqual(parseRoute('#/create'), { page: 'create' });
  assert.deepEqual(parseRoute('#/create?x=1'), { page: 'create' });
  assert.equal(developerFlag('?dev=1', '#/'), true);
  assert.equal(developerFlag('', '#/studio?dev=1'), true);
  assert.equal(developerFlag('', '#/run/x?year=2'), false);
});

test('the setup the form builds is accepted by a public server, founded on the visitor key alone', async () => {
  const origin = 'https://civil.test', host = 'civil.test';
  const auth: (string | null)[] = [];
  const inner = settlementTransport();
  const server = buildServer({ database: ':memory:', public: { origin }, transport: async (url, init) => { auth.push(new Headers(init?.headers).get('authorization')); return inner(url, init); } });
  try {
    const session = (await server.app.inject({ url: '/api/v1/session', headers: { host } })).json() as { token: string; spend: { spendCap: number; maxSpendCap: number } };
    assert.deepEqual(capLimits(session.spend), { defaultDollars: 2, maxDollars: 50, minDollars: 0.1 });
    const post = (route: string, payload: object) => server.app.inject({ method: 'POST', url: '/api/v1' + route, headers: { host, origin, 'x-civil-session': session.token, 'content-type': 'application/json' },
      payload: { commandId: randomUUID(), ...payload } });
    assert.equal((await post('/provider/connect', { secret: sentinel, verify: false, spendCap: 3_000_000 })).statusCode, 200);
    assert.equal((await post('/provider/test', {})).json().result.state, 'ready');
    const created = await post('/saves', { label: 'River Bend, 25 years', seed: 'visit-1', mode: 'live', variant: 'riverbank', policy: 'selective', cap: 10_000, engine: 'settlement-v1',
      settlement: visitorSetup(draftFromScenario(river, 25), 3) });
    assert.equal(created.statusCode, 200, created.body);
    const run = created.json().result as { id: string; spendCap: number; settlement: { years: number; narrator: boolean } };
    assert.equal(run.spendCap, 3_000_000);
    assert.equal(run.settlement.years, 25);
    assert.ok(auth.length >= 2 && auth.every(value => value === 'Bearer ' + sentinel));
    assert.equal(created.body.includes(sentinel), false);
  } finally { await server.app.close(); }
});
