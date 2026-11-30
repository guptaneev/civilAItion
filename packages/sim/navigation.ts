import type { Point, Resident, World } from '../contracts/index.ts';

export const slotOffset = (slot: number): [number, number] =>
  [[-1.4, -0.9], [1.4, -0.9], [-1.4, 1.2], [1.4, 1.2]][slot] as [number, number];
export const atSlot = (point: Point, slot: number): Point => {
  const [x, z] = slotOffset(slot);
  return [point[0] + x, point[1], point[2] + z];
};
export function openSlot(world: World, site: string, except?: Resident): number {
  if (!world.sites[site]) return -1;
  const used = new Set<number>();
  for (const actor of Object.values(world.actors)) {
    if (actor.id !== except && actor.site === site) used.add(actor.slot);
    if (actor.id !== except && actor.route?.to === site) used.add(actor.route.slot);
  }
  for (const project of Object.values(world.projects)) {
    if (project.site === site && project.stage !== 'proposed' && project.stage !== 'removed') used.add(project.slot);
  }
  for (let slot = 0; slot < world.sites[site].capacity; slot++) if (!used.has(slot)) return slot;
  return -1;
}
export function findRoute(world: World, from: string, to: string): { minutes: number; points: Point[] } | null {
  if (!world.sites[to] || world.blocked.includes(to)) return null;
  const routes = new Map([[from, { minutes: 0, points: [world.sites[from].point] }]]);
  const visited = new Set<string>();
  while (routes.size > visited.size) {
    const [site, path] = [...routes].filter(([id]) => !visited.has(id)).sort((a, b) => a[1].minutes - b[1].minutes || a[0].localeCompare(b[0]))[0];
    if (site === to) return path;
    visited.add(site);
    for (const edge of world.paths) {
      const next = edge.from === site ? edge.to : edge.to === site ? edge.from : null;
      if (!next || visited.has(next) || world.blocked.includes(next)) continue;
      const minutes = path.minutes + edge.minutes;
      if (minutes >= (routes.get(next)?.minutes ?? Infinity)) continue;
      const points = edge.from === site ? edge.points : [...edge.points].reverse();
      routes.set(next, { minutes, points: [...path.points, ...points.slice(1)] });
    }
  }
  return null;
}
export function routePoint(points: Point[], fraction: number): Point {
  if (points.length === 1 || fraction <= 0) return points[0];
  if (fraction >= 1) return points[points.length - 1];
  const lengths = points.slice(1).map((b, index) => {
    const a = points[index]; return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  });
  let distance = Math.max(0, Math.min(1, fraction)) * lengths.reduce((a, b) => a + b, 0);
  for (let index = 0; index < lengths.length; index++) {
    const span = lengths[index];
    if (distance <= span && span > 0) {
      const a = points[index], b = points[index + 1], t = distance / span;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    }
    distance -= span;
  }
  return points[points.length - 1];
}
