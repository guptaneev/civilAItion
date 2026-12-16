import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { ActionTerms } from '../packages/contracts/settlement.ts';
import { compareReplays } from '../packages/sim/index.ts';
import { defaultFounders, initialSettlement } from '../packages/sim/settlement.ts';
import { wave16ProfileVersion } from '../packages/sim/settlement-laws.ts';
import { defaultProfileRef, loadProfile } from '../packages/sim/settlement-profiles.ts';
import { dropUnresolved, unresolvedFact } from '../packages/sim/settlement-threads.ts';
import { feedbackLines, fuzzRun, unresolved } from './fixtures/settlement-fuzz-agents.ts';

// Wave 16 (profile v18): ids the model supplies that do not resolve. Three live centuries (curated riverbank v16, divided
// founders 2 v17, terraced bank 2 v17) crashed with TypeErrors on records naming people or places that are not there.
// Root cause, read from the live databases (.data/curated/*.sqlite, read only):
// 1. Competing claims (G7, `detectConflicts`) opened their claim thread on the claimants' raw terms, before `cleanTerms`:
//    "people": ["Kais", "Selyr"] (names typed for ids), "place": "clearing" (a zone typed as a place). When the thread was
//    agreed, the build or claim ran on those terms: project.people held ids that never resolved, and claimPlace,
//    finishProject's built-by line and remember() threw. The divided founders 2 crash (scene 451) and both riverbank
//    crashes came through this path; it is the only way an unknown person reached a thread or a project in the live runs.
// 2. `cleanTerms` refused unknown people but carried keeper, heir, owners and shares unread: 132 to 139 revisions per
//    century named a household id as keeper ("keeper": "h-maren") and 26 to 86 a name ("Rafe"); four heirs were names.
//    The engine's readers of those fields already checked them, so they misled nobody but never told the resident either.
// 3. Threads stay open for seasons; people they name die or leave before they are carried out (every run has a few).
// v18 cleans at the source (A19, A20); every run, older ones included, reads an id that does not resolve as absent
// wherever a lookup used to throw (crash guards; recorded runs replay unchanged).

const root = new URL('../', import.meta.url);

test('v17 is archived verbatim; v18 changes only the description', () => {
  assert.ok(Number(defaultProfileRef.version) >= wave16ProfileVersion, 'v18 or later is current (v19 from wave 17)');
  const head = execFileSync('git', ['show', '93cda2e:packages/scenarios/profiles/default.json'], { cwd: root, encoding: 'utf8' });
  assert.equal(JSON.parse(head).version, '17');
  assert.equal(readFileSync(new URL('packages/scenarios/profiles/default@17.json', root), 'utf8'), head);
  const now = loadProfile('default', '18'), before = loadProfile('default', '17');
  for (const field of ['residentInstructions', 'worldRulingInstructions', 'worldTurnInstructions', 'narratorInstructions', 'compilerInstructions', 'terrainInstructions', 'foundingInstructions', 'traitDescriptions', 'residentVariety'] as const)
    assert.deepEqual(now[field], before[field], field + ' is unchanged');
  assert.match(now.description, /wave 16/);
});

test('A19: ids that do not resolve are left out of terms with a fact; ids that resolve are kept as written', () => {
  const world = initialSettlement('w16-drop', { years: 40, hazard: 'calm', founders: defaultFounders });
  const [house, other] = Object.keys(world.households!).sort();
  const me = world.households![house].members[0], them = world.households![other].members[0];
  world.people![them].alive = false;
  const named = world.people![me].name;
  const terms: ActionTerms = { verb: 'build', object: 'a shared shelter', people: [me, named, them, other, 'place:9:9'], zone: null, place: null, offer: null, rule: null,
    keeper: house, heir: named, owners: [{ kind: 'household', id: house }, { kind: 'household', id: me }, { kind: 'person', id: 'nobody' }], shares: [{ household: house, parts: 2 }, { household: 'h-none', parts: 1 }] };
  const { terms: kept, facts } = dropUnresolved(world, me, terms);
  assert.deepEqual(kept.people, [me]);
  assert.equal(kept.keeper, null);
  assert.equal(kept.heir, null);
  assert.deepEqual(kept.owners, [{ kind: 'household', id: house }]);
  assert.deepEqual(kept.shares, [{ household: house, parts: 2 }]);
  assert.equal(facts.length, 9, facts.join(' | '));
  assert.match(unresolvedFact(world, named), new RegExp('no one here has the id ' + named + ' \\(' + named + '’s id is ' + me + '\\)'));
  assert.match(unresolvedFact(world, them), /is no longer living here/);
  assert.equal(unresolvedFact(world, other), other + ' is a household, not a person');
  // Terms that name only what resolves come back unchanged.
  const clean: ActionTerms = { ...terms, people: [me], keeper: me, heir: null, owners: [{ kind: 'household', id: house }], shares: null };
  assert.deepEqual(dropUnresolved(world, me, clean), { terms: clean, facts: [] });
});

test('fuzz (v18, 60 years): careless ids in every field never stop a run, are cleaned at the source, and replay exactly', () => {
  const scenes = fuzzRun('w16-fuzz-v18', 'divided-founders', 60, { id: 'default', version: '18' }, 3);
  const world = scenes.at(-1)!.state;
  assert.equal(world.settlement!.profile!.version, '18');
  assert.equal(world.settlement!.clock.year, 60, 'the run reached its horizon');
  assert.deepEqual(unresolved(world), { threads: 0, claims: 0, projects: 0 }, 'no thread or project names an id that does not resolve');
  assert.ok(Object.values(world.threads!).some(thread => thread.kind === 'claim'), 'competing claims were opened (on cleaned terms)');
  assert.ok(feedbackLines(scenes, /^Left out of your terms: /) > 20, 'residents were told what was left out');
  assert.ok(feedbackLines(scenes, /no one here has the id .*’s id is /) > 0, 'a name typed for an id is answered with the id');
  assert.ok(Object.values(world.people!).filter(person => person.alive).length > 5);
  assert.equal(compareReplays(scenes).valid, true);
});
