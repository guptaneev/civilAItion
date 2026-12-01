// Family tree layout (apps/viewer/family-layout.ts): no overlapping cards, each person drawn once, children one row below
// the family they were born to, founders on the top row, and collapsing a branch hides exactly its descendants.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { descendantCount, familyModel, hostChain, layoutTree, lifeLine, overlaps, personFacts, rowLabel } from '../apps/viewer/family-layout.ts';
import type { TreePerson } from '../apps/viewer/family-layout.ts';

type Slim = Omit<TreePerson, 'roles' | 'values' | 'temperament' | 'skills'>;
const fixture = JSON.parse(readFileSync(new URL('./fixtures/people/curated-people.json', import.meta.url), 'utf8')) as { runs: Record<string, Slim[]> };
const full = (list: Slim[]): TreePerson[] => list.map(person => ({ roles: [], values: [], temperament: '', skills: [], ...person }));
const runs = Object.entries(fixture.runs).map(([name, list]) => [name, full(list)] as const);
const strip = (list: TreePerson[]) => list.map(({ partner: _p, origin: _o, arrived: _a, ...rest }) => rest as TreePerson);

for (const [name, people] of runs) {
  for (const [variant, list] of [['with partner/origin', people], ['older read without them', strip(people)]] as const) {
    test(`family tree ${name} (${variant}): no overlaps, everyone once, children a row below their family`, () => {
      const layout = layoutTree(list);
      assert.equal(overlaps(layout.nodes), false, 'cards overlap');
      const real = layout.nodes.filter(node => node.kind === 'person');
      assert.equal(real.length, list.length, 'everyone is drawn');
      assert.equal(new Set(real.map(node => node.person)).size, list.length, 'no one is drawn twice');
      const rowOf = new Map(real.map(node => [node.person, node.row]));
      // Every stub points at someone drawn elsewhere.
      for (const ghost of layout.nodes.filter(node => node.kind === 'ghost')) assert.ok(rowOf.has(ghost.person));
      // A unit hosted under another sits exactly one row below it.
      const { model } = layout;
      for (const unit of model.units.values()) if (unit.host) assert.equal(unit.row, model.units.get(unit.host)!.row + 1, unit.id);
      // Founders (present at the founding, no parents, first generation) are on the top row.
      for (const person of people) if (person.origin && !person.parents.length && person.generation === 1) assert.equal(rowOf.get(person.id), 0, person.name);
      // Someone drawn under their own parents' family sits one row below the parent who anchors it.
      for (const person of list) {
        const unit = model.units.get(model.unitOf.get(person.id)!)!;
        if (unit.members[0] === person.id && unit.host && person.parents.length) assert.equal(rowOf.get(person.id), rowOf.get(person.parents[0])! + 1, person.name);
      }
      assert.ok(layout.width > 0 && layout.height > 0);
      assert.equal(layout.rows[0].label, 'Founders');
    });
  }
}

test('family tree: four founding households are the first roots', () => {
  for (const [name, people] of runs) {
    const model = familyModel(people);
    const founding = model.roots.filter(id => model.units.get(id)!.kind === 'founding');
    assert.equal(founding.length, 4, name);
    assert.deepEqual(model.roots.slice(0, 4), founding, name);
  }
});

test('family tree: newcomer households enter as their own roots; collapsing hides exactly the descendants', () => {
  const [, people] = runs.find(([name]) => name === 'divided-founders-100')!;
  const model = familyModel(people);
  const arrivals = model.roots.filter(id => model.units.get(id)!.kind === 'arrival');
  assert.ok(arrivals.length >= 1, 'the Divided Founders take in newcomer households');
  const open = layoutTree(people);
  const root = [...model.roots].sort((a, b) => descendantCount(model, b) - descendantCount(model, a))[0], hidden = descendantCount(model, root);
  assert.ok(hidden > 0);
  const closed = layoutTree(people, new Set([root]));
  assert.equal(closed.nodes.filter(node => node.kind === 'person').length, open.nodes.filter(node => node.kind === 'person').length - hidden);
  assert.equal(closed.units.find(unit => unit.id === root)!.hidden, hidden);
  assert.equal(overlaps(closed.nodes), false);
  // The way down to a great-grandchild passes through each collapsed family above them.
  const deep = people.find(person => person.generation >= 4)!;
  assert.ok(hostChain(model, deep.id).length >= 2);
});

test('family tree: labels, life lines and the person card', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 6].map(rowLabel), ['Founders', 'Their children', 'Grandchildren', 'Great-grandchildren', 'Generation 5', 'Generation 7']);
  const base = { roles: [] as string[], values: [] as string[], temperament: '', skills: [], heirTo: [], seat: null, household: 'h', householdName: 'H', children: [] as string[], generation: 1 };
  assert.equal(lifeLine({ ...base, id: 'a', name: 'A', born: 3, age: 50, alive: false, died: 53, parents: [] }), 'b. 3 – d. 53');
  assert.equal(lifeLine({ ...base, id: 'a', name: 'A', born: 3, age: 20, alive: false, died: null, left: 23, parents: [] }), 'b. 3 · left 23');
  assert.equal(lifeLine({ ...base, id: 'a', name: 'A', born: 3, age: 20, alive: true, died: null, parents: [] }), 'b. 3 · age 20');
  const [, people] = runs.find(([name]) => name === 'river-bend-100')!;
  const model = familyModel(people);
  const child = people.find(person => person.parents.length === 2)!;
  const facts = personFacts(model, child.parents[0]);
  assert.ok(facts.children.some(item => item.id === child.id));
  assert.ok(facts.partners.some(item => item.id === child.parents[1]));
});

test('family tree: a synthetic 80-person, 4-generation family lays out without overlaps', () => {
  const list: TreePerson[] = [];
  const add = (id: string, born: number, generation: number, parents: string[], household: string, origin: string | null = null, partner: string | null = null) =>
    list.push({ id, name: id, born, age: 0, alive: true, died: null, generation, household, householdName: household, seat: null, roles: [], values: [], temperament: '', skills: [],
      parents, children: [], heirTo: [], origin, partner, arrived: null });
  let n = 0;
  for (let h = 0; h < 4; h++) { add('f' + h + 'a', -30, 1, [], 'h' + h, 'h' + h, 'f' + h + 'b'); add('f' + h + 'b', -28, 1, [], 'h' + h, 'h' + h, 'f' + h + 'a'); }
  let couples: [string, string, number][] = [0, 1, 2, 3].map(h => ['f' + h + 'a', 'f' + h + 'b', 1]);
  while (list.length < 80) {
    const next: [string, string, number][] = [];
    for (const [a, b, generation] of couples) for (let k = 0; k < 2 && list.length < 80; k++) {
      const child = 'p' + n++, spouse = 'm' + n++;
      add(child, generation * 25 + k, generation + 1, [a, b], list.find(p => p.id === a)!.household, null, spouse);
      add(spouse, generation * 25 + k, 1, [], list.find(p => p.id === a)!.household, null, child);
      next.push([child, spouse, generation + 1]);
    }
    couples = next;
  }
  const layout = layoutTree(list);
  assert.equal(overlaps(layout.nodes), false);
  assert.equal(layout.nodes.filter(node => node.kind === 'person').length, list.length);
  assert.equal(layout.rows.length, 4);
});
