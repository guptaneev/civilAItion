import * as THREE from 'three';
import type { PlaceView } from './api.ts';
import type { BuildingStyle, DiffKind, HouseholdMarker } from './play.ts';
import { buildingStyle, fieldPlots, firstOfKinds, kindRoofs, settlementPaths, weathering } from './play.ts';
import { fieldObjects, householdObjects, pathObjects, styledPlaceObjects } from './terrain.ts';
import type { Emitter, Quality } from './scene3d.ts';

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
export function settlementProps(places: PlaceView[], options: { year: number; households: HouseholdMarker[]; styles?: Map<string, BuildingStyle>; diff?: Map<string, DiffKind>; quality?: Quality }) {
  const styles = options.styles ?? placeStyles(places, options.year);
  const firsts = firstOfKinds(places);
  const now = options.year;
  const group = styledPlaceObjects(places.map(place => ({ id: place.id, position: place.position, status: place.status, condition: place.condition, stalled: place.stalled,
    style: styles.get(place.id)!, wear: weathering(place.condition, typeof place.built === 'number' ? now - place.built : 0, place.status),
    invention: styles.get(place.id)!.invented && firsts.has(place.id) })),
  { ruled: new Set(places.filter(place => place.access).map(place => place.id)), diff: options.diff });
  const paths = settlementPaths(places, now), plots = fieldPlots(places);
  group.add(pathObjects(paths), fieldObjects(plots), householdObjects(options.households));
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
    ...places.filter(place => place.status !== 'planned').map(place => [place.position[0], place.position[1], place.archetype === 'hall' ? 3.4 : 2.6] as [number, number, number]),
    ...plots.map(plot => [plot.x, plot.z, 2.4] as [number, number, number]),
    ...paths.flatMap(path => {
      const steps = Math.ceil(Math.hypot(path.b[0] - path.a[0], path.b[1] - path.a[1]) / 2);
      return Array.from({ length: steps }, (_, n) => [path.a[0] + (path.b[0] - path.a[0]) * n / steps, path.a[1] + (path.b[1] - path.a[1]) * n / steps, 1.1 + path.wear] as [number, number, number]);
    }),
  ];
  return { group, smoke, cleared, paths, plots, styles, firsts };
}
