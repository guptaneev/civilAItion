import * as THREE from 'three';
import type { PlaceView } from './api.ts';
import type { BuildingStyle, DiffKind, HouseholdMarker, Villager } from './play.ts';
import { buildingStyle, firstOfKinds, hashText, kindRoofs, settlementPaths, weathering } from './play.ts';
import type { Layout } from './maplayout.ts';
import { footprintRadius, pushOut, routeAround, settlementLayout, shiftPoint, workSpot } from './maplayout.ts';
import { fieldObjects, householdObjects, pathObjects, styledPlaceObjects } from './terrain.ts';
import type { Emitter, Quality, Walker } from './scene3d.ts';
const standing = (place: { status: string }) => place.status === 'in_use' || place.status === 'damaged' || place.status === 'repurposed';

/** Styles for every place at a year (a kind keeps one roof colour across the run). */
export function placeStyles(places: PlaceView[], year?: number) {
  const roofs = kindRoofs(places);
  return new Map<string, BuildingStyle>(places.map(place => [place.id, buildingStyle(place, year, roofs)]));
}

/**
 * The settlement's props at one year: places (styled buildings, ruins, sites, invention marks, rule flags, diff rings),
 * footpaths, worked fields and household banners, plus where smoke rises and which land is cleared. Shared by the map
 * and the gallery's cover renders, so a cover is the same picture the run page opens on.
 */
export function settlementProps(recorded: PlaceView[], options: { year: number; households: HouseholdMarker[]; styles?: Map<string, BuildingStyle>; diff?: Map<string, DiffKind>; quality?: Quality; layout?: Layout }) {
  const styles = options.styles ?? placeStyles(recorded, options.year);
  const firsts = firstOfKinds(recorded);
  const now = options.year;
  // Every place where the map draws it (footprints settled so no two intersect; see maplayout.ts).
  const layout = options.layout ?? settlementLayout(recorded, styles);
  const places = recorded.map(place => ({ ...place, position: layout.positions.get(place.id) ?? place.position }));
  const households = options.households.map(marker => { const [x, z] = shiftPoint(layout, marker.x, marker.z, .45); return { ...marker, x, z }; });
  const group = styledPlaceObjects(places.map(place => ({ id: place.id, position: place.position, status: place.status, condition: place.condition, stalled: place.stalled,
    style: styles.get(place.id)!, wear: weathering(place.condition, typeof place.built === 'number' ? now - place.built : 0, place.status),
    invention: styles.get(place.id)!.invented && firsts.has(place.id) })),
  { ruled: new Set(places.filter(place => place.access).map(place => place.id)), diff: options.diff });
  const paths = settlementPaths(places, now), plots = layout.fields;
  group.add(pathObjects(paths), fieldObjects(plots), householdObjects(households));
  // Smoke is drawn as particles: the old puff meshes mark where it rises.
  const smoke: Emitter[] = [];
  group.updateMatrixWorld(true);
  const at = new THREE.Vector3();
  group.traverse(object => {
    if (object.userData.spin && object.parent) object.parent.userData.live = true;
    if (typeof object.userData.smoke !== 'number') return;
    object.visible = false;
    if (object.userData.smoke === 0) { object.getWorldPosition(at); smoke.push({ kind: 'smoke', x: at.x, y: at.y - .2, z: at.z, count: options.quality === 'low' ? 5 : 9 }); }
  });
  group.traverse(object => { if (object instanceof THREE.Mesh) { object.castShadow = true; object.receiveShadow = true; } });
  // Land is cleared where the settlement stands (ruins included), along worn paths and where fields are worked.
  const cleared: [number, number, number][] = [
    ...places.filter(place => place.status !== 'planned').map(place => [place.position[0], place.position[1], Math.max(place.archetype === 'hall' ? 3.4 : 2.6, footprintRadius(styles.get(place.id)!) + 1.6)] as [number, number, number]),
    ...plots.map(plot => [plot.x, plot.z, 2.4] as [number, number, number]),
    ...paths.flatMap(path => {
      const steps = Math.ceil(Math.hypot(path.b[0] - path.a[0], path.b[1] - path.a[1]) / 2);
      return Array.from({ length: steps }, (_, n) => [path.a[0] + (path.b[0] - path.a[0]) * n / steps, path.a[1] + (path.b[1] - path.a[1]) * n / steps, 1.1 + path.wear] as [number, number, number]);
    }),
  ];
  return { group, smoke, cleared, paths, plots, styles, firsts, layout, households };
}

/**
 * Where each adult works: the nearest standing workplace their household owns, else the nearest one in the settlement.
 * Homes and work spots are where the map draws them (`layout`, footprints settled apart): a villager stands outside every
 * building, the workers of one place stand in a fan at its front, and each walks a route round the buildings between.
 */
export function walkersFor(villagers: Villager[], places: PlaceView[], layout?: Layout): Walker[] {
  const plan = layout ?? settlementLayout(places, placeStyles(places));
  const at = (place: PlaceView) => plan.positions.get(place.id) ?? place.position;
  const work = places.filter(place => standing(place) && place.archetype !== 'dwelling' && place.archetype !== 'path' && place.archetype !== 'wall');
  const crews = new Map<string, number>();
  return villagers.map(villager => {
    const home = shiftPoint(plan, villager.x, villager.z, .3);
    const near = (list: PlaceView[]) => list.map(place => ({ place, d: Math.hypot(at(place)[0] - home[0], at(place)[1] - home[1]) })).sort((a, b) => a.d - b.d || (a.place.id < b.place.id ? -1 : 1))[0];
    const own = near(work.filter(place => place.owners.some(owner => owner.id === villager.household)));
    const any = near(work);
    const target = villager.child || villager.elder ? null : own && own.d < 22 ? own.place : any && any.d < 14 ? any.place : null;
    let spot: [number, number] | null = null, route: [number, number][] | undefined;
    if (target) {
      const foot = plan.footprints.find(item => item.id === target.id) ?? { x: at(target)[0], z: at(target)[1], r: 1 };
      const k = crews.get(target.id) ?? 0;
      crews.set(target.id, k + 1);
      spot = pushOut(...workSpot(foot, k), plan.footprints, .3);
      route = routeAround(home, spot, plan.footprints);
    }
    return { id: villager.id, color: villager.color, child: villager.child, elder: villager.elder, home, work: spot, route, seed: hashText(villager.id) / 4294967296, place: target?.id };
  });
}

