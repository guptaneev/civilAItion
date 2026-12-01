// Family tree layout (pure; no DOM). Turns the people list into family units (a person with their partners), hangs each
// unit under the unit of the parents it was born to, and places the units in generation rows with a tidy-tree (contour)
// layout, so no two cards overlap however many people there are. FamilyTree.tsx draws the result.
import type { PersonId, PersonSummary } from '../../packages/contracts/settlement.ts';

/** How a seat holder and an heir are badged (plain words; "seat" is not used on the public pages). */
export const SPEAKS = 'speaks for the family';
export const NEXT = 'next to speak for the family';

/** Optional fields a newer people read may carry (see docs/v4-requests.md, Polish). */
export type TreePerson = PersonSummary & { partner?: PersonId | null; origin?: string | null; arrived?: number | null };

export const ARRIVAL_ROOM = 160, NODE_W = 136, NODE_H = 48, GHOST_W = 84, MEMBER_GAP = 22, SIBLING_GAP = 18, ROOT_GAP = 56, ROW_H = 112, PAD = 24;

export type UnitKind = 'founding' | 'arrival' | 'family';
export type FamilyUnit = {
  id: string; kind: UnitKind; members: PersonId[]; household: string;
  /** The unit this one hangs under (the unit of the anchor's parents); null for a root. */
  host: string | null;
  /** Children in drawing order: units hosted here, and stubs for people drawn with their partner's family elsewhere. */
  children: ({ kind: 'unit'; unit: string } | { kind: 'ghost'; person: PersonId; unit: string })[];
  row: number;
};
export type Model = { people: Map<PersonId, TreePerson>; units: Map<string, FamilyUnit>; unitOf: Map<PersonId, string>; roots: string[]; partners: Map<PersonId, PersonId[]> };

const sortKey = (a: TreePerson, b: TreePerson) => a.born - b.born || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** Row labels: Founders, Their children, Grandchildren, Great-grandchildren, then "Generation 5" onwards. */
export function rowLabel(row: number) {
  return ['Founders', 'Their children', 'Grandchildren', 'Great-grandchildren'][row] ?? 'Generation ' + (row + 1);
}

/**
 * Who was present at the founding, and in which household. Uses `origin` when the read has it; otherwise people with no
 * recorded parents, born before year 1, in a household that is not an arrivals household and was there at the founding.
 */
function origins(list: TreePerson[]): Map<PersonId, string> {
  const out = new Map<PersonId, string>();
  if (list.some(person => 'origin' in person)) {
    for (const person of list) if (person.origin) out.set(person.id, person.origin);
    return out;
  }
  const founding = new Set(list.filter(person => !person.parents.length && person.born <= 0 && (person.generation ?? 1) === 1 && !/arrival/.test(person.household)).map(person => person.household));
  for (const person of list) if (!person.parents.length && person.born <= 0 && founding.has(person.household)) out.set(person.id, person.household);
  return out;
}

/** True for someone who came from beyond the settlement: no parents here and not present at the founding. */
export function isNewcomer(person: TreePerson, model: Pick<Model, 'people'>, origin?: Map<PersonId, string>) {
  if (person.arrived != null) return true;
  if (person.parents.some(parent => model.people.has(parent))) return false;
  if ('origin' in person) return !person.origin;
  return !(origin ?? origins([...model.people.values()])).has(person.id);
}

/** Family units, their hosts and children, and generation rows. */
export function familyModel(list: TreePerson[], householdOrder: string[] = []): Model {
  const people = new Map(list.map(person => [person.id, person]));
  const parentsOf = (person: TreePerson) => person.parents.filter(parent => people.has(parent));
  const origin = origins(list);
  // Partner links: the recorded partner, and everyone who had a child together.
  const partners = new Map<PersonId, PersonId[]>();
  const link = (a: PersonId, b: PersonId) => {
    if (a === b || !people.has(a) || !people.has(b)) return;
    for (const [x, y] of [[a, b], [b, a]]) { const set = partners.get(x) ?? []; if (!set.includes(y)) set.push(y); partners.set(x, set); }
  };
  for (const person of list) {
    if (person.partner) link(person.id, person.partner);
    const parents = parentsOf(person);
    for (let i = 1; i < parents.length; i++) link(parents[0], parents[i]);
  }
  // Units: connected partner groups; the adults of one founding household also share a unit.
  const parent = new Map(list.map(person => [person.id, person.id]));
  const find = (id: PersonId): PersonId => { let at = id; while (parent.get(at) !== at) at = parent.get(at)!; parent.set(id, at); return at; };
  const union = (a: PersonId, b: PersonId) => { const x = find(a), y = find(b); if (x !== y) parent.set(y, x); };
  for (const [a, set] of partners) for (const b of set) union(a, b);
  const foundingAdult = (person: TreePerson) => origin.has(person.id) && !parentsOf(person).length && (person.generation ?? 1) === 1;
  const foundingHead = new Map<string, PersonId>();
  for (const person of [...list].sort(sortKey)) if (foundingAdult(person)) {
    const head = foundingHead.get(origin.get(person.id)!);
    if (head) union(head, person.id); else foundingHead.set(origin.get(person.id)!, person.id);
  }
  const groups = new Map<PersonId, PersonId[]>();
  for (const person of [...list].sort(sortKey)) { const root = find(person.id); groups.set(root, [...(groups.get(root) ?? []), person.id]); }
  const unitOf = new Map<PersonId, string>();
  const units = new Map<string, FamilyUnit>();
  for (const members of groups.values()) {
    const id = 'u:' + members[0];
    for (const member of members) unitOf.set(member, id);
    units.set(id, { id, kind: 'family', members, household: people.get(members[0])!.household, host: null, children: [], row: 0 });
  }
  // Founding roots, one per founding household (in the order the households were listed).
  const foundingRoot = new Map<string, string>();
  for (const [house, head] of foundingHead) { const unit = units.get(unitOf.get(head)!)!; if (!foundingRoot.has(house)) foundingRoot.set(house, unit.id); unit.kind = 'founding'; unit.household = house; }
  /** The unit a person was raised in: their parents' unit, or for a child present at the founding, that household's founders. */
  const birthUnit = (person: TreePerson): string | null => {
    const parents = parentsOf(person);
    if (parents.length) return unitOf.get(parents[0]) ?? null;
    if (origin.has(person.id) && (person.generation ?? 1) > 1) return foundingRoot.get(origin.get(person.id)!) ?? null;
    return null;
  };
  // Hosts: the anchor is the member raised here whose household the unit's children mostly share, else the eldest.
  const ghosts: { person: PersonId; at: string; unit: string }[] = [];
  for (const unit of units.values()) {
    if (unit.kind === 'founding') {
      // A child of another founding household who partnered into this one is drawn here, with a stub at home.
      for (const id of unit.members) { const home = birthUnit(people.get(id)!); if (home && home !== unit.id) ghosts.push({ person: id, at: home, unit: unit.id }); }
      continue;
    }
    const raised = unit.members.map(id => people.get(id)!).filter(person => { const home = birthUnit(person); return home && home !== unit.id; });
    if (!raised.length) { unit.kind = 'arrival'; continue; }
    const kids = list.filter(person => parentsOf(person).some(p => unit.members.includes(p)));
    const tally = new Map<string, number>();
    for (const kid of kids) tally.set(kid.household, (tally.get(kid.household) ?? 0) + 1);
    const score = (person: TreePerson) => (tally.get(person.household) ?? 0) + (unit.members.every(id => people.get(id)!.household === person.household) ? .5 : 0);
    const anchor = [...raised].sort((a, b) => score(b) - score(a) || sortKey(a, b))[0];
    unit.host = birthUnit(anchor);
    unit.household = anchor.household;
    unit.members = [anchor.id, ...unit.members.filter(id => id !== anchor.id)];
    for (const other of raised) if (other.id !== anchor.id) ghosts.push({ person: other.id, at: birthUnit(other)!, unit: unit.id });
  }
  // Break any cycle (it would take someone marrying into their own ancestry): the unit closing the loop becomes a root.
  for (const unit of units.values()) {
    const seen = new Set<string>([unit.id]);
    for (let at = unit.host; at; at = units.get(at)?.host ?? null) { if (seen.has(at)) { unit.host = null; unit.kind = 'arrival'; break; } seen.add(at); }
  }
  const bornOf = (unit: FamilyUnit) => people.get(unit.members[0])!.born;
  for (const unit of units.values()) if (unit.host) units.get(unit.host)!.children.push({ kind: 'unit', unit: unit.id });
  for (const ghost of ghosts) if (ghost.at !== ghost.unit && units.has(ghost.at)) units.get(ghost.at)!.children.push({ kind: 'ghost', person: ghost.person, unit: ghost.unit });
  // Children in birth order, grouped by which couple of the unit they were born to.
  for (const unit of units.values()) {
    const coupleIndex = (child: FamilyUnit['children'][number]) => {
      const person = people.get(child.kind === 'ghost' ? child.person : units.get(child.unit)!.members[0])!;
      const parents = parentsOf(person);
      const other = parents.find(p => p !== unit.members[0] && unit.members.includes(p));
      return other ? unit.members.indexOf(other) : 0;
    };
    const born = (child: FamilyUnit['children'][number]) => child.kind === 'ghost' ? people.get(child.person)!.born : bornOf(units.get(child.unit)!);
    unit.children.sort((a, b) => coupleIndex(a) - coupleIndex(b) || born(a) - born(b));
  }
  // Rows: founders at 0, each child unit one below its host; a newcomer household joins the row of people born nearest its time.
  const rank = (house: string) => { const i = householdOrder.indexOf(house); return i < 0 ? householdOrder.length : i; };
  const founding = [...foundingRoot.entries()].sort((a, b) => rank(a[0]) - rank(b[0])).map(([, id]) => id);
  const extra = [...units.values()].filter(unit => !unit.host && !founding.includes(unit.id) && unit.kind === 'founding');
  const setRows = (id: string, row: number) => { const unit = units.get(id)!; unit.row = row; for (const child of unit.children) if (child.kind === 'unit') setRows(child.unit, row + 1); };
  for (const id of [...founding, ...extra.map(unit => unit.id)]) setRows(id, 0);
  const rowBorn = new Map<number, number[]>();
  for (const unit of units.values()) if (unit.kind !== 'arrival' || unit.host) for (const id of unit.members) {
    if (unitOf.get(id) && units.get(unitOf.get(id)!)!.host !== null || unit.kind === 'founding') rowBorn.set(unit.row, [...(rowBorn.get(unit.row) ?? []), people.get(id)!.born]);
  }
  const median = (values: number[]) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(sorted.length / 2)]; };
  const arrivals = [...units.values()].filter(unit => !unit.host && unit.kind === 'arrival').sort((a, b) => bornOf(a) - bornOf(b));
  for (const unit of arrivals) {
    const born = median(unit.members.map(id => people.get(id)!.born));
    let best = 0, gap = Infinity;
    for (const [row, values] of rowBorn) { const d = Math.abs(median(values) - born); if (d < gap) { gap = d; best = row; } }
    setRows(unit.id, best);
  }
  const roots = [...founding, ...extra.map(unit => unit.id), ...arrivals.map(unit => unit.id)];
  return { people, units, unitOf, roots, partners };
}

export type LaidNode = { id: string; kind: 'person' | 'ghost'; person: PersonId; unit: string; x: number; y: number; w: number; h: number; row: number };
export type LaidLine = { kind: 'marriage' | 'household' | 'descent' | 'ghost' | 'arrival'; d: string };
export type LaidUnit = { id: string; kind: UnitKind; x: number; y: number; w: number; row: number; collapsed: boolean; hidden: number; hasChildren: boolean; household: string };
export type Layout = { nodes: LaidNode[]; lines: LaidLine[]; units: LaidUnit[]; rows: { row: number; y: number; label: string }[]; width: number; height: number; model: Model };

type Shape = { top: number; left: number[]; right: number[] };
const unitWidth = (unit: FamilyUnit) => unit.members.length * NODE_W + (unit.members.length - 1) * MEMBER_GAP;

/** Everyone in the units below `id` (people only, not stubs). */
export function descendantCount(model: Model, id: string): number {
  let count = 0;
  for (const child of model.units.get(id)!.children) if (child.kind === 'unit') count += model.units.get(child.unit)!.members.length + descendantCount(model, child.unit);
  return count;
}

/** The units above a person's own unit, nearest first (to open collapsed branches on the way to them). */
export function hostChain(model: Model, person: PersonId): string[] {
  const out: string[] = [];
  for (let at = model.units.get(model.unitOf.get(person) ?? '')?.host ?? null; at; at = model.units.get(at)?.host ?? null) out.push(at);
  return out;
}

/** Positions for every visible card and line. `collapsed` holds unit ids whose branches are folded away. */
export function layoutTree(list: TreePerson[], collapsed: ReadonlySet<string> = new Set(), householdOrder: string[] = []): Layout {
  const model = familyModel(list, householdOrder);
  const offsets = new Map<string, number>();
  const ghostOffsets = new Map<string, number>();
  const shapes = new Map<string, Shape>();
  const merge = (into: Shape, add: Shape, shift: number) => {
    for (let i = 0; i < add.left.length; i++) {
      const row = add.top + i, at = row - into.top;
      if (at >= 0 && at < into.left.length && into.left[at] !== undefined) {
        into.left[at] = Math.min(into.left[at], add.left[i] + shift); into.right[at] = Math.max(into.right[at], add.right[i] + shift);
      } else {
        while (row < into.top) { into.top--; into.left.unshift(undefined as unknown as number); into.right.unshift(undefined as unknown as number); }
        const k = row - into.top;
        into.left[k] = add.left[i] + shift; into.right[k] = add.right[i] + shift;
      }
    }
  };
  /** Offset for `add` so it sits at least `gap` right of `placed` on every shared row. */
  const fit = (placed: Shape, add: Shape, gap: number) => {
    let need = -Infinity;
    for (let i = 0; i < add.left.length; i++) {
      const k = add.top + i - placed.top;
      if (k >= 0 && k < placed.right.length && placed.right[k] !== undefined) need = Math.max(need, placed.right[k] + gap - add.left[i]);
    }
    return need === -Infinity ? null : need;
  };
  const shapeOf = (id: string): Shape => {
    const unit = model.units.get(id)!;
    const half = unitWidth(unit) / 2;
    // A newcomer household keeps room on its right for the arrow and "came from outside".
    const own: Shape = { top: unit.row, left: [-half], right: [half + (unit.kind === 'arrival' && !unit.host ? ARRIVAL_ROOM : 0)] };
    if (collapsed.has(id) || !unit.children.length) { shapes.set(id, own); return own; }
    const kids = unit.children.map(child => child.kind === 'unit' ? shapeOf(child.unit) : { top: unit.row + 1, left: [-GHOST_W / 2], right: [GHOST_W / 2] });
    const placed: Shape = { top: kids[0].top, left: [...kids[0].left], right: [...kids[0].right] };
    const at = [0];
    for (let i = 1; i < kids.length; i++) {
      const offset = fit(placed, kids[i], SIBLING_GAP) ?? at[i - 1] + SIBLING_GAP;
      at.push(offset); merge(placed, kids[i], offset);
    }
    const mid = (at[0] + at[at.length - 1]) / 2;
    unit.children.forEach((child, i) => { if (child.kind === 'unit') offsets.set(child.unit, at[i] - mid); else ghostOffsets.set(id + '>' + child.person, at[i] - mid); });
    const shape: Shape = { top: own.top, left: [...own.left], right: [...own.right] };
    merge(shape, placed, -mid);
    shapes.set(id, shape);
    return shape;
  };
  // Roots side by side, each as far left as the rows allow.
  const forest: Shape = { top: 0, left: [], right: [] };
  const rootAt = new Map<string, number>();
  let last = 0;
  for (const id of model.roots) {
    const shape = shapeOf(id);
    const offset = forest.left.length ? fit(forest, shape, ROOT_GAP) ?? last : 0;
    rootAt.set(id, offset); last = offset; merge(forest, shape, offset);
  }
  let minX = Infinity, maxX = -Infinity;
  forest.left.forEach((value, i) => { if (value !== undefined) { minX = Math.min(minX, value); maxX = Math.max(maxX, forest.right[i]); } });
  if (minX === Infinity) { minX = 0; maxX = 0; }
  const shiftX = PAD - minX;
  const topRow = Math.min(0, forest.top);
  const rowY = (row: number) => PAD + 28 + (row - topRow) * ROW_H;
  const nodes: LaidNode[] = [], lines: LaidLine[] = [], laidUnits: LaidUnit[] = [];
  const memberX = new Map<PersonId, number>();
  const draw = (id: string, center: number) => {
    const unit = model.units.get(id)!;
    const w = unitWidth(unit), left = center - w / 2, y = rowY(unit.row);
    unit.members.forEach((person, i) => {
      const x = left + i * (NODE_W + MEMBER_GAP);
      nodes.push({ id: person, kind: 'person', person, unit: id, x, y, w: NODE_W, h: NODE_H, row: unit.row });
      memberX.set(person, x + NODE_W / 2);
    });
    // Marriage lines between each couple in the unit (adjacent cards share a short line; others arc above).
    const seen = new Set<string>();
    for (const a of unit.members) for (const b of model.partners.get(a) ?? []) {
      if (!unit.members.includes(b)) continue;
      const key = [a, b].sort().join('+'); if (seen.has(key)) continue; seen.add(key);
      const ia = unit.members.indexOf(a), ib = unit.members.indexOf(b), lo = Math.min(ia, ib), hi = Math.max(ia, ib);
      const x1 = left + lo * (NODE_W + MEMBER_GAP) + NODE_W, x2 = left + hi * (NODE_W + MEMBER_GAP), my = y + NODE_H / 2;
      lines.push({ kind: 'marriage', d: hi - lo === 1 ? `M${x1},${my}H${x2}` : `M${x1 - NODE_W / 2},${y}V${y - 8}H${x2 + NODE_W / 2}V${y}` });
    }
    // Founders of one household who were not partners (siblings, or a couple with no recorded partnership) share a dotted line.
    if (unit.kind !== 'family') for (let i = 1; i < unit.members.length; i++) {
      const a = unit.members[i - 1], b = unit.members[i];
      if ((model.partners.get(a) ?? []).includes(b)) continue;
      const x1 = left + (i - 1) * (NODE_W + MEMBER_GAP) + NODE_W, x2 = x1 + MEMBER_GAP, my = y + NODE_H / 2;
      lines.push({ kind: 'household', d: `M${x1},${my}H${x2}` });
    }
    if (unit.kind === 'arrival' && !unit.host) lines.push({ kind: 'arrival', d: `M${left + w + 44},${y + NODE_H / 2}H${left + w + 6}` });
    const hidden = collapsed.has(id) ? descendantCount(model, id) : 0;
    laidUnits.push({ id, kind: unit.kind, x: left, y, w, row: unit.row, collapsed: collapsed.has(id), hidden, hasChildren: unit.children.length > 0, household: unit.household });
    if (collapsed.has(id) || !unit.children.length) return;
    // Descent: from each couple's midpoint down to a bar over that couple's children.
    const childY = rowY(unit.row + 1), barY = childY - 22;
    const groups = new Map<string, number[]>();
    for (const child of unit.children) {
      let cx: number, person: TreePerson;
      if (child.kind === 'unit') {
        cx = center + offsets.get(child.unit)!;
        draw(child.unit, cx);
        person = model.people.get(model.units.get(child.unit)!.members[0])!;
        cx = memberX.get(person.id)!;
      } else {
        cx = center + ghostOffsets.get(id + '>' + child.person)!;
        nodes.push({ id: 'ghost:' + id + ':' + child.person, kind: 'ghost', person: child.person, unit: child.unit, x: cx - GHOST_W / 2, y: childY, w: GHOST_W, h: NODE_H - 12, row: unit.row + 1 });
        person = model.people.get(child.person)!;
      }
      const parents = person.parents.filter(p => unit.members.includes(p));
      const from = parents.length >= 2 ? (memberX.get(parents[0])! + memberX.get(parents[1])!) / 2
        : parents.length === 1 ? memberX.get(parents[0])! : center;
      const key = (parents.length >= 2 || !parents.length && unit.members.length > 1 && unit.members.length % 2 === 0 ? 'c' : 's') + from;
      groups.set(key, [...(groups.get(key) ?? []), cx]);
      if (child.kind === 'ghost') lines.push({ kind: 'ghost', d: `M${cx},${barY}V${childY}` });
      else lines.push({ kind: 'descent', d: `M${cx},${barY}V${childY}` });
    }
    for (const [key, xs] of groups) {
      const from = Number(key.slice(1)), lo = Math.min(from, ...xs), hi = Math.max(from, ...xs);
      const startY = key[0] === 'c' ? y + NODE_H / 2 : y + NODE_H;
      lines.push({ kind: 'descent', d: `M${from},${startY}V${barY}` + (hi > lo ? `M${lo},${barY}H${hi}` : '') });
    }
  };
  for (const id of model.roots) draw(id, rootAt.get(id)! + shiftX);
  const rowsUsed = [...new Set(nodes.map(node => node.row))].sort((a, b) => a - b);
  return {
    nodes, lines, units: laidUnits, model,
    rows: rowsUsed.map(row => ({ row, y: rowY(row), label: rowLabel(row) })),
    width: maxX - minX + PAD * 2 + 50, height: rowY((rowsUsed[rowsUsed.length - 1] ?? 0) + 1) - ROW_H + NODE_H + PAD + 30,
  };
}

/** True when any two cards overlap (used by the tests). */
export function overlaps(nodes: Pick<LaidNode, 'x' | 'y' | 'w' | 'h'>[]): boolean {
  const sorted = [...nodes].sort((a, b) => a.y - b.y || a.x - b.x);
  for (let i = 0; i < sorted.length; i++) for (let j = i + 1; j < sorted.length; j++) {
    const a = sorted[i], b = sorted[j];
    if (b.y >= a.y + a.h) break;
    if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) return true;
  }
  return false;
}

/** The facts the person card shows. */
export function personFacts(model: Model, id: PersonId) {
  const person = model.people.get(id)!;
  const name = (other: PersonId) => model.people.get(other)?.name ?? other;
  const parents = person.parents.filter(parent => model.people.has(parent));
  const children = [...model.people.values()].filter(other => other.parents.includes(id)).sort(sortKey);
  const partners = model.partners.get(id) ?? [];
  const learned = person.skills.filter(skill => skill.level > 0).map(skill => ({ skill: skill.name, level: skill.level, teacher: skill.teacher, teacherName: skill.teacherName ?? (skill.teacher ? name(skill.teacher) : null), year: skill.year }));
  return { person, parents: parents.map(p => ({ id: p, name: name(p) })), partners: partners.map(p => ({ id: p, name: name(p) })), children: children.map(c => ({ id: c.id, name: c.name })),
    learned, newcomer: isNewcomer(person, model) };
}

/** "b. 12 – d. 70", "b. 12 · age 40", "b. 12 · left 54". */
export function lifeLine(person: TreePerson) {
  const born = 'b. ' + person.born;
  if (person.died != null) return born + ' – d. ' + person.died;
  if (!person.alive) return born + ' · left' + (person.left != null ? ' ' + person.left : '');
  return born + ' · age ' + person.age;
}
