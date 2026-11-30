// Structural patches between JSON trees, for storing a run's scene states as keyframes plus per-scene changes.
//
// A patch is either `{ v: value }` (replace the whole value) or `{ o: { key: patch }, d?: [keys] }` (edit a plain
// object: patch or add the keys in `o`, delete the keys in `d`). Patches work on the JSON view of a value, so applying
// one to the parsed previous state gives exactly what `JSON.parse(JSON.stringify(next))` would, key order included:
// an object whose key order would not come out the same is replaced whole rather than edited.

export type Patch = { v: unknown } | { o: Record<string, Patch>; d?: string[] };

const plain = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};
/** The keys JSON keeps (undefined values are dropped). */
const present = (value: Record<string, unknown>) => Object.keys(value).filter(key => value[key] !== undefined);
const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/** The patch that turns `a` into `b`, or undefined when their JSON is the same. */
export function diff(a: unknown, b: unknown): Patch | undefined {
  if (a === b) return undefined;
  if (!plain(a) || !plain(b)) return same(a, b) ? undefined : { v: b };
  const from = present(a), to = present(b);
  if (to.includes('__proto__') || from.includes('__proto__')) return same(a, b) ? undefined : { v: b };
  const target = new Set(to), source = new Set(from);
  // Applying keeps the previous order and appends new keys, so the edit is exact only when that order is b's order.
  const order = [...from.filter(key => target.has(key)), ...to.filter(key => !source.has(key))];
  if (order.length !== to.length || order.some((key, index) => key !== to[index])) return { v: b };
  const o: Record<string, Patch> = {};
  for (const key of to) {
    const patch = source.has(key) ? diff(a[key], b[key]) : { v: b[key] };
    if (patch) o[key] = patch;
  }
  const d = from.filter(key => !target.has(key));
  if (!d.length && !Object.keys(o).length) return undefined;
  return d.length ? { o, d } : { o };
}

/** `a` with `patch` applied. Unchanged parts are shared with `a`, not copied. */
export function apply(a: unknown, patch: Patch | undefined): unknown {
  if (!patch) return a;
  if ('v' in patch) return patch.v;
  if (!plain(a)) throw new Error('A stored scene patch does not fit its previous state.');
  const removed = new Set(patch.d ?? []), out: Record<string, unknown> = {};
  for (const key of Object.keys(a)) if (!removed.has(key)) out[key] = Object.hasOwn(patch.o, key) ? apply(a[key], patch.o[key]) : a[key];
  for (const key of Object.keys(patch.o)) if (!Object.hasOwn(a, key)) {
    const item = patch.o[key];
    if (!('v' in item)) throw new Error('A stored scene patch edits a key its previous state lacks.');
    out[key] = item.v;
  }
  return out;
}

/**
 * `b` with every part whose JSON equals the same part of `a` replaced by `a`'s object, so consecutive full states
 * read from storage share memory. `b` must be freshly parsed: it is edited in place.
 */
export function share<T>(a: unknown, b: T): T {
  if (a === b) return b;
  if (!plain(a) || !plain(b)) return (same(a, b) ? a : b) as T;
  const from = Object.keys(a), to = Object.keys(b);
  let all = from.length === to.length;
  for (const [index, key] of to.entries()) {
    if (!Object.hasOwn(a, key)) { all = false; continue; }
    const value = share(a[key], b[key]);
    (b as Record<string, unknown>)[key] = value;
    if (value !== a[key] || from[index] !== key) all = false;
  }
  return (all ? a : b) as T;
}
