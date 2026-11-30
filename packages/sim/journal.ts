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
    const entries = Object.entries(after[key] ?? {}).filter(([id, value]) => JSON.stringify(from[id]) !== JSON.stringify(value));
    if (entries.length) Object.assign(change, { [key]: Object.fromEntries(entries) });
  }
  return change;
}
type Meta = { category: Category; title: string; detail: string; person?: string; links?: string[]; actor?: Resident; audience?: Resident[]; subject?: string; causes?: string[]; assessment?: WorldInterpretationRecord; snapshot?: WorldEvent['snapshot']; moment?: WorldEvent['moment'] };
export class Journal {
  world: World;
  events: WorldEvent[] = [];
  scene: number;

  constructor(world: World, scene: number) { this.world = world; this.scene = scene; }

  emit(meta: Meta, apply?: (draft: World) => void) {
    const draft = structuredClone(this.world);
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
