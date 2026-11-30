import type { Category, Change, Chronicle, Resident, World, WorldEvent, WorldInterpretationRecord } from '../contracts/index.ts';
import { digest } from '../scenarios/index.ts';

import { reduce, registers } from './reducer.ts';
export { reduce } from './reducer.ts';

const scalars = ['minute', 'schedule', 'weather', 'blocked', 'opportunities', 'totals', 'unavailable', 'chronicle', 'settlement'] as const;
function difference(before: World, after: World): Change {
  const change: Change = {};
  for (const key of scalars) {
    if (key === 'chronicle' && before.chronicle?.society && after.chronicle?.society) {
      const from = before.chronicle, to = after.chronicle;
      const patch: NonNullable<Change['chronicleDelta']> = {};
      const values = ['year', 'generation', 'population', 'interimReviews', 'reserves', 'society', 'totalShortage', 'shortageYears', 'collapseYear'] as const;
      for (const field of values) if (JSON.stringify(from[field]) !== JSON.stringify(to[field])) Object.assign(patch, { [field]: to[field] });
      for (const field of ['infrastructure', 'practices'] as const) {
        const prior: Record<string, Chronicle[typeof field][string]> = from[field];
        const entries = Object.entries(to[field]).filter(([id, item]) => JSON.stringify(prior[id]) !== JSON.stringify(item));
        if (entries.length) Object.assign(patch, { [field]: Object.fromEntries(entries) });
      }
      if (to.correspondence.length > from.correspondence.length) patch.correspondence = to.correspondence.slice(from.correspondence.length);
      if (Object.keys(patch).length) change.chronicleDelta = patch;
      continue;
    }
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) Object.assign(change, { [key]: after[key] });
  }
  for (const key of registers) {
    const from: Record<string, unknown> = before[key] ?? {};
    const to: Record<string, unknown> = after[key] ? targets.get(after[key] as object) ?? after[key] as Record<string, unknown> : {};
    // An entry the draft never touched is the very same object as before, so it is unchanged.
    const entries = Object.entries(to).filter(([id, value]) => value !== from[id] && JSON.stringify(from[id]) !== JSON.stringify(value));
    if (entries.length) Object.assign(change, { [key]: Object.fromEntries(entries) });
  }
  return change;
}
/** Raw copies behind the lazily cloned register drafts. */
const targets = new WeakMap<object, Record<string, unknown>>();
/**
 * A draft of a register: a shallow copy whose entries are deep-cloned the first time they are read, so an event pays
 * only for the records it touches. Mutating a draft entry never reaches the world it was drafted from.
 */
function lazyRegister(source: Record<string, unknown>) {
  const copy: Record<string, unknown> = { ...source };
  const fresh = new Set<string>();
  const proxy = new Proxy(copy, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);
      if (typeof key !== 'string' || fresh.has(key) || !Object.hasOwn(target, key) || value === null || typeof value !== 'object') return value;
      const cloned = structuredClone(value);
      target[key] = cloned;
      fresh.add(key);
      return cloned;
    },
    set(target, key, value) { if (typeof key === 'string') fresh.add(key); target[key as string] = value; return true; },
  });
  targets.set(proxy, copy);
  return proxy;
}
function draftOf(world: World): World {
  const lazy = new Set<string>(registers);
  const draft = structuredClone(Object.fromEntries(Object.entries(world).filter(([key]) => !lazy.has(key)))) as World;
  for (const key of registers) if (world[key]) Object.assign(draft, { [key]: lazyRegister(world[key] as Record<string, unknown>) });
  return draft;
}
type Meta = { category: Category; title: string; detail: string; person?: string; links?: string[]; actor?: Resident; audience?: Resident[]; subject?: string; causes?: string[]; assessment?: WorldInterpretationRecord; snapshot?: WorldEvent['snapshot']; moment?: WorldEvent['moment'] };
export class Journal {
  world: World;
  events: WorldEvent[] = [];
  scene: number;

  constructor(world: World, scene: number) { this.world = world; this.scene = scene; }

  emit(meta: Meta, apply?: (draft: World) => void) {
    const draft = draftOf(this.world);
    apply?.(draft);
    const event = { ...meta, id: 's' + this.scene + ':e' + (this.events.length + 1), scene: this.scene, minute: draft.minute, causes: meta.causes ?? [], change: difference(this.world, draft) };
    this.world = reduce(this.world, event);
    this.events.push(event);
    return event;
  }
}

export function worldHash(world: World) {
  return digest({
    ...world,
    decisions: Object.fromEntries(Object.entries(world.decisions).map(([id, { attempts: _attempts, ...decision }]) => [id, decision])),
  });
}
