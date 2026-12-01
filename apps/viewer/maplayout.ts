import type { BuildingStyle, FieldPlot } from './play.ts';
import { hashText } from './play.ts';

/**
 * Where the map draws each place (display only; the recorded positions are never changed). The engine sets places on a
 * spiral round their zone's centre without knowing how big each is drawn, so a large store and its neighbour can share
 * ground. Here every place gets a round footprint from how it is drawn, and places are settled one at a time in a fixed
 * order (built places by the year they were built, then sites by id): each keeps its recorded spot when that is free,
 * else takes the nearest free spot on a deterministic spiral round it. A place's spot depends only on places settled
 * before it, so building something new never moves what already stood. Worked fields beside food stores are settled
 * with their store. Walkers route around the footprints and are pushed out of them.
 */

export type Footprint = { id: string; x: number; z: number; r: number; family: string;
  /** People walk around it (a building); fields, footpaths and plots are walked over. */
  solid: boolean };
export type LayoutPlace = { id: string; position: [number, number]; status: string; archetype: string; built?: number | null; name?: string;
  kind?: { name: string; description: string } | null };
export type Layout = {
  positions: Map<string, [number, number]>;
  footprints: Footprint[];
  fields: FieldPlot[];
  /** Recorded position of each place, to move people and banners drawn round it by the same amount. */
  recorded: Map<string, [number, number]>;
};

/** Footprint radius by render family, in units of the style's size (styledModel's widths and depths, half the diagonal). */
const familyRadius: Record<string, number> = {
  dwelling: .82, hall: 1.25, store: .78, workshop: .92, shrine: .66, water: .74, field: 1, wall: 1.12, dock: .95, path: .4,
};
/** Clear ground kept between two footprints. */
export const footprintGap = .3;
export const footprintRadius = (style: Pick<BuildingStyle, 'family' | 'size'>) => (familyRadius[style.family] ?? .85) * style.size;

/** The river's north bank (scene3d.ts riverBank), repeated so this module needs no three.js. */
const riverBank = (x: number) => 12 + 2.8 * Math.sin((x + 6) * 0.14) - x * 0.12;
const tile = { x0: -32, x1: 38, z0: -28, z1: 24 };
const onLand = (x: number, z: number, r: number) => x - r > tile.x0 && x + r < tile.x1 && z - r > tile.z0 && z + r < riverBank(x) - .6;

const idOrder = (id: string) => {
  const match = /^place:(\d+):(\d+)$/.exec(id);
  if (match) return [1, Number(match[1]), Number(match[2])] as const;
  return [0, 0, 0] as const; // founding camps and other named places come first.
};
/** The fixed order places are settled in: built places by build year, then sites not yet built; ties by creation (id). */
export function settleOrder<T extends Pick<LayoutPlace, 'id' | 'built'>>(places: T[]): T[] {
  return [...places].sort((a, b) => {
    const ab = a.built ?? null, bb = b.built ?? null;
    if ((ab === null) !== (bb === null)) return ab === null ? 1 : -1;
    if (ab !== null && bb !== null && ab !== bb) return ab - bb;
    const ka = idOrder(a.id), kb = idOrder(b.id);
    return ka[0] - kb[0] || ka[1] - kb[1] || ka[2] - kb[2] || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  });
}
const overlaps = (x: number, z: number, r: number, list: Footprint[], gap = footprintGap) =>
  list.some(other => Math.hypot(other.x - x, other.z - z) < other.r + r + gap - 1e-6);
/**
 * The nearest free spot to (x, z) for a footprint of radius r: (x, z) itself when free, else the first free point on
 * rings of growing radius (start angle from the id, so neighbours do not all slide the same way). Null when nothing is
 * free within `reach`.
 */
export function freeSpot(x: number, z: number, r: number, placed: Footprint[], seed: number, options: { reach?: number; land?: boolean } = {}): [number, number] | null {
  const land = options.land !== false, reach = options.reach ?? 9;
  const ok = (px: number, pz: number) => !overlaps(px, pz, r, placed) && (!land || onLand(px, pz, r) || !onLand(x, z, r));
  if (ok(x, z)) return [x, z];
  const start = (seed % 360) / 360 * Math.PI * 2;
  for (let ring = 1; ring * .3 <= reach; ring++) {
    const radius = ring * .3, count = Math.max(8, Math.ceil(radius * Math.PI * 2 / .35));
    for (let n = 0; n < count; n++) {
      // Alternate sides so the search is symmetric: 0, +1, -1, +2, -2...
      const step = Math.ceil(n / 2) * (n % 2 ? 1 : -1);
      const angle = start + step * Math.PI * 2 / count;
      const px = x + Math.cos(angle) * radius, pz = z + Math.sin(angle) * radius;
      if (ok(px, pz)) return [Math.round(px * 100) / 100, Math.round(pz * 100) / 100];
    }
  }
  return null;
}
const foodStore = (place: LayoutPlace) => place.archetype === 'store' && /food|grain|harvest/i.test((place.kind?.name ?? '') + ' ' + (place.kind?.description ?? '') + ' ' + (place.name ?? ''));
const standingNow = (status: string) => status === 'in_use' || status === 'damaged' || status === 'repurposed';

/** Settles every drawn place (and the field beside each standing food store) so no two footprints intersect. */
export function settlementLayout(places: LayoutPlace[], styles: Map<string, Pick<BuildingStyle, 'family' | 'size'>>): Layout {
  const positions = new Map<string, [number, number]>(), footprints: Footprint[] = [], fields: FieldPlot[] = [];
  const recorded = new Map(places.map(place => [place.id, place.position] as [string, [number, number]]));
  for (const place of settleOrder(places)) {
    const style = styles.get(place.id) ?? { family: place.archetype, size: 1 };
    const r = footprintRadius(style), seed = hashText(place.id);
    const [x, z] = place.position;
    const spot = freeSpot(x, z, r, footprints, seed, { land: place.archetype !== 'dock' }) ?? [x, z];
    positions.set(place.id, spot);
    footprints.push({ id: place.id, x: spot[0], z: spot[1], r, family: style.family, solid: style.family !== 'field' && style.family !== 'path' });
    if (!standingNow(place.status) || !foodStore(place)) continue;
    // Its worked field: one of four sides of the store (the first free, starting from the id's), else the nearest free spot.
    const width = 2.2 + (seed % 3) * .4, depth = 1.5, fieldR = Math.hypot(width, depth) / 2;
    const away = r + fieldR + footprintGap + .05;
    let at: [number, number] | null = null;
    for (let side = 0; side < 4 && !at; side++) {
      const angle = ((seed + side) % 4) * Math.PI / 2 + .3;
      const fx = spot[0] + Math.cos(angle) * away, fz = spot[1] + Math.sin(angle) * away;
      if (!overlaps(fx, fz, fieldR, footprints) && onLand(fx, fz, fieldR)) at = [fx, fz];
    }
    at ??= freeSpot(spot[0], spot[1] - away, fieldR, footprints, seed + 7, { reach: 6 });
    if (!at) continue;
    const plot: FieldPlot = { id: place.id, x: at[0], z: at[1], width, depth, angle: (seed % 7) * .2, rows: 4 };
    fields.push(plot);
    footprints.push({ id: 'field:' + place.id, x: at[0], z: at[1], r: fieldR, family: 'field', solid: false });
  }
  return { positions, footprints, fields, recorded };
}

/** Pushes a point out of every solid footprint, keeping `clearance` from its edge (a few passes, for crowded corners). */
export function pushOut(x: number, z: number, footprints: Footprint[], clearance = .3): [number, number] {
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (const foot of footprints) {
      if (!foot.solid) continue;
      const dx = x - foot.x, dz = z - foot.z, d = Math.hypot(dx, dz), need = foot.r + clearance;
      if (d >= need) continue;
      // Straight out from the centre; from the very centre, toward the door side (+z).
      const ux = d > 1e-6 ? dx / d : 0, uz = d > 1e-6 ? dz / d : 1;
      x = foot.x + ux * need; z = foot.z + uz * need; moved = true;
    }
    if (!moved) break;
  }
  return [x, z];
}
/**
 * Moves a point drawn round a recorded place (a villager at a door, a household banner) by as much as that place moved,
 * then out of any footprint. The place is the nearest recorded one within `near`.
 */
export function shiftPoint(layout: Layout, x: number, z: number, clearance = .3, near = 3.2): [number, number] {
  let best: string | null = null, bestD = near;
  for (const [id, [rx, rz]] of layout.recorded) {
    if (!layout.positions.has(id)) continue;
    const d = Math.hypot(rx - x, rz - z);
    if (d < bestD) { bestD = d; best = id; }
  }
  if (best) {
    const [rx, rz] = layout.recorded.get(best)!, [px, pz] = layout.positions.get(best)!;
    x += px - rx; z += pz - rz;
  }
  return pushOut(x, z, layout.footprints, clearance);
}

const segmentDistance = (ax: number, az: number, bx: number, bz: number, cx: number, cz: number) => {
  const dx = bx - ax, dz = bz - az, length = dx * dx + dz * dz;
  const t = length < 1e-9 ? 0 : Math.max(0, Math.min(1, ((cx - ax) * dx + (cz - az) * dz) / length));
  return { d: Math.hypot(ax + dx * t - cx, az + dz * t - cz), t, qx: ax + dx * t, qz: az + dz * t };
};
/**
 * A walking route from a to b around the solid footprints: the straight line when it is clear, else a detour round the
 * first footprint in the way (on the side the line passes), then the same for each leg. Deterministic.
 */
export function routeAround(a: [number, number], b: [number, number], footprints: Footprint[], margin = .3, depth = 0): [number, number][] {
  if (depth > 6) return [a, b];
  let hit: { foot: Footprint; t: number; qx: number; qz: number } | null = null;
  for (const foot of footprints) {
    if (!foot.solid) continue;
    // A footprint holding an end point is the home or the work place itself: leaving or arriving crosses its edge.
    if (Math.hypot(a[0] - foot.x, a[1] - foot.z) < foot.r || Math.hypot(b[0] - foot.x, b[1] - foot.z) < foot.r) continue;
    const near = segmentDistance(a[0], a[1], b[0], b[1], foot.x, foot.z);
    if (near.d < foot.r + margin - 1e-6 && (!hit || near.t < hit.t)) hit = { foot, ...near };
  }
  if (!hit) return [a, b];
  const { foot } = hit;
  let ux = hit.qx - foot.x, uz = hit.qz - foot.z;
  const length = Math.hypot(ux, uz);
  if (length < 1e-6) { ux = -(b[1] - a[1]); uz = b[0] - a[0]; } // straight through the centre: go round the left.
  const norm = Math.hypot(ux, uz) || 1, out = foot.r + margin + .2;
  let detour: [number, number] = [foot.x + ux / norm * out, foot.z + uz / norm * out];
  // The other side when this one is blocked by a neighbour.
  if (overlaps(detour[0], detour[1], .1, footprints.filter(item => item.solid && item !== foot), 0)) {
    const other: [number, number] = [foot.x - ux / norm * out, foot.z - uz / norm * out];
    if (!overlaps(other[0], other[1], .1, footprints.filter(item => item.solid && item !== foot), 0)) detour = other;
  }
  const first = routeAround(a, detour, footprints, margin, depth + 1), second = routeAround(detour, b, footprints, margin, depth + 1);
  return [...first.slice(0, -1), ...second];
}
/** Length of a route. */
export const routeLength = (route: [number, number][]) => route.slice(1).reduce((sum, point, n) => sum + Math.hypot(point[0] - route[n][0], point[1] - route[n][1]), 0);
/**
 * The spot the k-th worker of a place stands at: a fan in front of it (+z, the side the doors face), just outside its
 * footprint, a row further out every seven workers, so workers of one place never stand on each other.
 */
export function workSpot(foot: Pick<Footprint, 'x' | 'z' | 'r'>, k: number): [number, number] {
  const row = Math.floor(k / 7), slot = k % 7;
  const angle = Math.PI / 2 + Math.ceil(slot / 2) * (slot % 2 ? 1 : -1) * .42;
  const radius = foot.r + .45 + row * .55;
  return [foot.x + Math.cos(angle) * radius, foot.z + Math.sin(angle) * radius];
}
