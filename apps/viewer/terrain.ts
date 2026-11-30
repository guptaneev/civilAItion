import * as THREE from 'three';
import type { Actor, Point, Resident, World } from '../../packages/contracts/index.ts';
import type { Archetype, PlaceStatus } from '../../packages/contracts/settlement.ts';
import type { Variation } from './play.ts';
import { atSlot, routePoint } from '../../packages/sim/navigation.ts';

const palette = { land: 0x647456, hill: 0x788265, bank: 0x8e8c68, deep: 0x436c76, edge: 0x484e42, path: 0xb7a67a };
const river = (x: number) => 12 + 2.8 * Math.sin((x + 6) * 0.14) - x * 0.12;
export function ground(x: number, z: number) {
  if (z > river(x)) return -0.33;
  return Math.max(-0.3, Math.pow(Math.max(0, -z - 1), 1.35) * 0.039 + 0.13 * Math.sin(x * .27) - 0.22);
}
const material = (color: number | string) => new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: .96 });
function piece(group: THREE.Group, geometry: THREE.BufferGeometry, color: string | number, x: number, y: number, z: number) {
  const mesh = new THREE.Mesh(geometry, material(color));
  mesh.position.set(x, y, z); group.add(mesh);
  return mesh;
}
const random = (index: number) => ((Math.sin(index * 87.231 + 13.1) * 43071.759) % 1 + 1) % 1;

export function terrain(world: World) {
  const tile = new THREE.Group();
  const wide = world.variant === 'terraced' ? 29 : 25;
  const p: number[] = [], c: number[] = [];
  const triangle = (vertices: Point[], tint: number, brightness: number) => {
    const color = new THREE.Color(tint).multiplyScalar(brightness);
    for (const vertex of vertices) { p.push(...vertex); c.push(color.r, color.g, color.b); }
  };
  const steps = 16, rows = 13;
  const point = (i: number, j: number): Point => {
    const x = -wide + i / steps * wide * 2 + (i && i !== steps ? (random(i * 61 + j) - 0.5) * 1.2 : 0);
    const z = -17 + j / rows * 39 + (j && j !== rows ? (random(j * 43 + i) - 0.5) * 1.3 : 0);
    return [x, ground(x, z), z];
  };
  for (let i = 0; i < steps; i++) for (let j = 0; j < rows; j++) {
    const a = point(i, j), b = point(i, j + 1), d = point(i + 1, j), e = point(i + 1, j + 1);
    const faces = (i + j) % 2 ? [[a, b, d], [b, e, d]] : [[a, b, e], [a, e, d]];
    for (const [index, verts] of faces.entries()) {
      const x = verts.reduce((sum, v) => sum + v[0], 0) / 3, z = verts.reduce((sum, v) => sum + v[2], 0) / 3;
      const tint = z > river(x) + .5 ? palette.deep : z > river(x) - 1.7 ? palette.bank : z < -7 ? palette.hill : palette.land;
      triangle(verts, tint, .84 + .27 * random(i * 100 + j * 3 + index));
    }
  }
  for (const [start, along] of [[point(0, rows), Array.from({ length: steps + 1 }, (_, i) => point(i, rows))], [point(steps, 0), Array.from({ length: rows + 1 }, (_, j) => point(steps, j))]] as [Point, Point[]][]) {
    for (let i = 1; i < along.length; i++) {
      const a = along[i - 1], b = along[i];
      const bottom = (v: Point): Point => [v[0], -2.35, v[2]];
      const face = start[2] > 0 ? [a, bottom(a), b, bottom(a), bottom(b), b] : [a, b, bottom(a), bottom(a), b, bottom(b)];
      triangle(face.slice(0, 3), palette.edge, .85); triangle(face.slice(3), palette.edge, .77);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(p, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
  geometry.computeVertexNormals();
  tile.add(new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, flatShading: true, roughness: 1 })));

  const water: number[] = [];
  for (let x = -wide; x < wide; x += 1) {
    const b = Math.min(x + 1, wide);
    const a1 = river(x), b1 = river(b);
    water.push(x, -.20, a1, x, -.20, 22, b, -.20, b1, x, -.20, 22, b, -.20, 22, b, -.20, b1);
  }
  const surface = new THREE.BufferGeometry();
  surface.setAttribute('position', new THREE.Float32BufferAttribute(water, 3)); surface.computeVertexNormals();
  tile.add(new THREE.Mesh(surface, new THREE.MeshStandardMaterial({ color: 0x527c82, side: THREE.DoubleSide, flatShading: true, transparent: true, opacity: .84 })));
  // Short highlights keep the water legible without changing the terrain.
  const ripples = new THREE.Group();
  for (let i = 1; i < 32; i++) {
    const x = -wide + 2 + random(i) * (wide * 2 - 5), z = river(x) + 1 + random(i * 17) * (20 - river(x));
    const w = 0.6 + random(i * 3) * 2.4;
    const line = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(x, -.17, z), new THREE.Vector3(x + w, -.17, z + .15)]);
    ripples.add(new THREE.Line(line, new THREE.LineBasicMaterial({ color: i % 3 ? 0x86a6a5 : 0xb1bcac, transparent: true, opacity: .36 })));
  }
  tile.add(ripples);

  for (const path of world.paths) for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1], b = path.points[i], line = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(a[0], Math.max(a[1], ground(a[0], a[2])) + .12, a[2]), new THREE.Vector3(b[0], Math.max(b[1], ground(b[0], b[2])) + .12, b[2]),
    ]);
    tile.add(new THREE.Line(line, new THREE.LineBasicMaterial({ color: palette.path, transparent: true, opacity: .55 })));
  }
  for (const site of Object.values(world.sites)) {
    const [x, y, z] = site.point;
    piece(tile, new THREE.CylinderGeometry(1.35, 1.43, .09, 7), site.id === 'landing' ? 0x8d9786 : 0x93896a, x, Math.max(y, ground(x, z)) + .04, z);
  }
  for (let i = 3; i < 67; i++) {
    const x = (random(i * 11) - .5) * (wide * 2 - 4), z = (random(i * 37) - .58) * 32;
    const closest = Math.min(...Object.values(world.sites).map(site => Math.hypot(site.point[0] - x, site.point[2] - z)));
    const traversed = world.paths.some(path => path.points.slice(1).some((b, n) => {
      const a = path.points[n];
      const dx = b[0] - a[0], dz = b[2] - a[2], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz)));
      return Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z) < 1.8;
    }));
    if (z < -16.6 || closest < 3.2 || traversed || z > river(x) - 1.5 || (z > 4 && i % 3 !== 0)) continue;
    const y = ground(x, z), h = 1.15 + random(i * 31) * 2.6;
    piece(tile, new THREE.CylinderGeometry(.10, .21, h * .6, 5), 0x706a4e, x, y + h * .3, z);
    piece(tile, new THREE.ConeGeometry(h * .34, h, 5), [0x4d634d, 0x596e51, 0x697a54][i % 3], x, y + h * .78, z).rotation.y = i * 0.81;
    if (i % 4 === 0) piece(tile, new THREE.ConeGeometry(h * .28, h * .7, 5), 0x73865e, x, y + h, z).rotation.y = i;
  }
  return tile;
}

const stocks = { food: 0xba9257, water: 0x77a3ae, wood: 0xa77c52, reeds: 0xadb454, clay: 0xb28b6e };
export function objects(world: World) {
  const group = new THREE.Group();
  for (const lot of Object.values(world.lots)) if (lot.quantity && world.sites[lot.site]) {
    const [x, y, z] = world.sites[lot.site].point;
    for (let i = 0; i < Math.min(6, Math.ceil(lot.quantity / 10)); i++) {
      piece(group, new THREE.BoxGeometry(.7, .52, .58), stocks[lot.material], x + (i % 3 - 1) * .69, y + .28 + Math.floor(i / 3) * .54, z + .2).rotation.y = i * .1;
    }
  }
  for (const project of Object.values(world.projects)) {
    if (project.stage === 'removed' || project.stage === 'proposed') continue;
    const [x, y, z] = atSlot(world.sites[project.site].point, project.slot);
    const completed = project.stage === 'completed';
    const { width, depth } = project.footprint ?? { width: 1.42, depth: 1.45 };
    piece(group, new THREE.BoxGeometry(width, .23, depth), 0xb59152, x, y + .15, z);
    for (const dx of [.1 - width / 2, width / 2 - .1]) for (const dz of [.145 - depth / 2, depth / 2 - .145]) {
      piece(group, new THREE.BoxGeometry(.13, completed ? 1.3 : .83, .14), 0xba9864, x + dx, y + (completed ? .72 : .46), z + dz);
    }
    if (completed) piece(group, new THREE.BoxGeometry(width + .32, .22, depth + .26), 0xc4b36d, x, y + 1.42, z).rotation.x = -.14;
  }
  return group;
}
export function person(actor: Actor) {
  const group = new THREE.Group();
  group.userData.resident = actor.id;
  piece(group, new THREE.CylinderGeometry(.39, .48, .89, 6), actor.color, 0, .59, 0);
  piece(group, new THREE.IcosahedronGeometry(.31, 0), 0xe1c3a3, 0, 1.26, 0);
  for (const x of [-.16, .16]) piece(group, new THREE.BoxGeometry(.21, .30, .24), 0x3f4741, x, .15, .06);
  const pin = new THREE.Mesh(new THREE.RingGeometry(.48, .57, 16), new THREE.MeshBasicMaterial({ color: actor.color, transparent: true, opacity: .66, side: THREE.DoubleSide }));
  pin.rotation.x = -Math.PI / 2; pin.position.y = .016; group.add(pin);
  return group;
}
export function carriedSupplies(actor: Actor) {
  const group = new THREE.Group();
  const cargo = Object.entries(actor.carrying).filter((entry): entry is [keyof typeof stocks, number] => entry[1] > 0);
  for (const [index, [material, quantity]] of cargo.entries()) {
    piece(group, new THREE.BoxGeometry(.18 + Math.min(quantity, 8) * .027, .2, .24), stocks[material], .35, .28 + index * .23, -.32);
  }
  return group;
}

export function navigationOverlay(world: World) {
  const group = new THREE.Group();
  for (const site of Object.values(world.sites)) {
    for (let slot = 0; slot < site.capacity; slot++) {
      const [x, y, z] = atSlot(site.point, slot);
      const occupied = Object.values(world.actors).some(actor => actor.site === site.id && actor.slot === slot && !actor.route);
      const reserved = Object.values(world.actors).some(actor => actor.route?.to === site.id && actor.route.slot === slot);
      const build = Object.values(world.projects).some(project => project.site === site.id && project.slot === slot && ['working', 'completed'].includes(project.stage));
      const color = occupied ? 0x9adbb6 : reserved ? 0xf2b860 : build ? 0xc9b2ed : 0xa1a7a3;
      const ring = new THREE.Mesh(new THREE.RingGeometry(build ? .70 : .47, build ? .82 : .54, build ? 4 : 16),
        new THREE.MeshBasicMaterial({ color, side: THREE.DoubleSide, transparent: true, opacity: .92 }));
      ring.position.set(x, y + .08, z);
      ring.rotation.x = -Math.PI / 2;
      if (build) ring.rotation.z = Math.PI / 4;
      group.add(ring);
    }
  }
  for (const actor of Object.values(world.actors)) {
    if (!actor.route) continue;
    const points = actor.route.points.map(([x, y, z]) => new THREE.Vector3(x, y + .15, z));
    const geometry = new THREE.BufferGeometry().setFromPoints(points.slice(1).flatMap((point, index) => [points[index], point]));
    group.add(new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: actor.color, transparent: true, opacity: .92 })));
  }
  return group;
}

export function clearGroup(group: THREE.Object3D) {
  group.traverse(object => {
    if (object instanceof THREE.Mesh || object instanceof THREE.Line) {
      object.geometry.dispose();
      for (const item of Array.isArray(object.material) ? object.material : [object.material]) item.dispose();
    }
  });
  group.removeFromParent();
}
export function actorPosition(world: World, actorId: Resident, minute: number, historicActor?: Actor) {
  const actor = world.actors[actorId];
  const route = actor.route ?? (historicActor?.route?.to === actor.site ? historicActor.route : null);
  if (route) return routePoint(route.points, (minute - route.start) / (route.end - route.start));
  return atSlot(world.sites[actor.site].point, actor.slot);
}

/** The shared low-poly buildings: chronicle infrastructure and settlement-v1 places. */
function lowPoly(building: THREE.Group, kind: 'dwelling' | 'water' | 'store' | 'field', size: number, worn: boolean) {
  if (kind === 'dwelling') {
    piece(building, new THREE.BoxGeometry(size * 1.25, .78 * size, size), worn ? 0x8b8074 : 0xbca286, 0, .41 * size, 0);
    piece(building, new THREE.ConeGeometry(.88 * size, .52 * size, 4), worn ? 0x716653 : 0x9d6247, 0, size, 0).rotation.y = Math.PI / 4;
    piece(building, new THREE.BoxGeometry(.21 * size, .44 * size, .06), 0x493b32, 0, .24 * size, .51 * size);
  } else if (kind === 'water') {
    piece(building, new THREE.CylinderGeometry(size * .64, size * .73, .36, 7), worn ? 0x73716a : 0xa9a48e, 0, .18, 0);
    piece(building, new THREE.CylinderGeometry(size * .51, size * .51, .03, 7), worn ? 0x546772 : 0x668f9c, 0, .37, 0);
  } else if (kind === 'store') {
    piece(building, new THREE.BoxGeometry(size, .24, size * .88), 0x8b6445, 0, .2, 0);
    for (const dx of [-.39, .39]) for (const dz of [-.33, .33]) piece(building, new THREE.BoxGeometry(.09, .63, .09), 0xae8e62, dx * size, .56, dz * size);
    piece(building, new THREE.BoxGeometry(size * 1.13, .11, size * 1.06), worn ? 0x8b785c : 0xd1b87f, 0, .88, 0);
  } else {
    piece(building, new THREE.BoxGeometry(size * 1.42, .11, size), 0x625c48, 0, .08, 0);
    for (const position of [-.47, 0, .47]) {
      piece(building, new THREE.BoxGeometry(.16 * size, .12, .83 * size), worn ? 0x867d52 : 0x98ab65, position * size, .17, 0);
    }
  }
}

export function chronicleObjects(world: World) {
  const group = new THREE.Group();
  const offsets = new Map<Resident, number>();
  const assets = Object.entries(world.chronicle!.infrastructure);
  for (const [assetId, asset] of assets) {
    const practiceId = assetId.split(':facility:')[0];
    const owner = asset.owners?.[0] ?? world.chronicle!.practices[practiceId]?.offeredBy ?? 'ari';
    const index = offsets.get(owner) ?? 0;
    offsets.set(owner, index + 1);
    if (asset.condition <= .02 || index > 600) continue;
    const [originX, originY, originZ] = actorPosition(world, owner, world.minute);
    const angle = index * 2.39996;
    const distance = 1.7 + Math.sqrt(index % 38) * 1.3;
    const x = originX + Math.cos(angle) * distance, z = originZ + Math.sin(angle) * distance;
    const y = Math.max(ground(x, z), originY - .35);
    const size = Math.min(2.4, .86 + Math.sqrt(asset.capacity) * .32);
    const worn = asset.condition < .35;
    const building = new THREE.Group();
    building.position.set(x, y, z);
    building.userData.practice = practiceId;
    group.add(building);
    lowPoly(building, asset.purpose === 'housing' ? 'dwelling' : asset.purpose === 'water' ? 'water' : asset.purpose === 'storage' ? 'store' : 'field', size, worn);
  }
  return group;
}

export function shotToken(isExchange: boolean) {
  const group = new THREE.Group();
  piece(group, isExchange ? new THREE.BoxGeometry(.51, .51, .51) : new THREE.IcosahedronGeometry(.32, 0),
    isExchange ? 0xeac185 : 0xc5daca, 0, 0, 0);
  return group;
}

/**
 * One settlement-v1 place, by render family, scaled by capacity, varied by its codex kind (`variation`, from
 * kindVariation() in play.ts) and weathered by `wear` (0 fresh to 1 ruined; see weathering() in play.ts).
 */
export function archetypeModel(archetype: Archetype, capacity: number, wear: number, variation?: Variation) {
  const building = new THREE.Group();
  const size = Math.min(2.6, .9 + Math.sqrt(Math.max(0, capacity)) * .25), worn = wear > .55;
  if (archetype === 'dwelling' || archetype === 'store' || archetype === 'water' || archetype === 'field') lowPoly(building, archetype, size, worn);
  else if (archetype === 'hall') { lowPoly(building, 'dwelling', size * 1.35, worn); building.scale.x = 1.4; }
  else if (archetype === 'workshop') {
    piece(building, new THREE.BoxGeometry(size * 1.2, .6 * size, size * .9), worn ? 0x80786a : 0xa48f72, 0, .3 * size, 0);
    piece(building, new THREE.BoxGeometry(size * 1.3, .1, size), worn ? 0x6d6152 : 0x7d5a42, 0, .65 * size, 0);
    piece(building, new THREE.CylinderGeometry(.12, .14, .6, 6), 0x5b5550, size * .35, .9 * size, 0);
  } else if (archetype === 'shrine') {
    piece(building, new THREE.CylinderGeometry(size * .45, size * .55, .18, 6), 0x8f8a7c, 0, .09, 0);
    piece(building, new THREE.ConeGeometry(size * .3, size * 1.1, 4), worn ? 0x8a8576 : 0xc9c0a6, 0, .73 * size, 0);
  } else if (archetype === 'wall') {
    for (const dx of [-1, -.33, .33, 1]) piece(building, new THREE.BoxGeometry(.14, .7, .14), 0x8d7656, dx * size, .35, 0);
    piece(building, new THREE.BoxGeometry(size * 2.1, .12, .1), worn ? 0x7b6c55 : 0xa38c66, 0, .55, 0);
    piece(building, new THREE.BoxGeometry(size * 2.1, .12, .1), worn ? 0x7b6c55 : 0xa38c66, 0, .25, 0);
  } else if (archetype === 'dock') {
    piece(building, new THREE.BoxGeometry(size * .8, .1, size * 1.8), worn ? 0x6f604c : 0x9c7f58, 0, .2, 0);
    for (const dx of [-.35, .35]) for (const dz of [-.8, .8]) piece(building, new THREE.CylinderGeometry(.07, .07, .5, 5), 0x5f513f, dx * size, 0, dz * size);
  } else piece(building, new THREE.BoxGeometry(size * .7, .05, size * 2.2), 0xb7a67a, 0, .04, 0);
  if (variation) vary(building, archetype, size, variation);
  weather(building, wear);
  building.userData.family = archetype;
  return building;
}
const flatFamilies: Archetype[] = ['field', 'path', 'water', 'dock'];
/** Applies a kind's variation: proportions, roof style, a colour shift and one decoration. Flat families keep their height. */
function vary(building: THREE.Group, archetype: Archetype, size: number, variation: Variation) {
  const flat = flatFamilies.includes(archetype);
  building.scale.set(variation.width, flat ? 1 : variation.height, flat ? variation.width : 2 - variation.width);
  building.traverse(object => {
    if (!(object instanceof THREE.Mesh) || !(object.material instanceof THREE.MeshStandardMaterial)) return;
    object.material.color.offsetHSL(variation.hue, 0, 0);
    if (object.geometry instanceof THREE.ConeGeometry && archetype !== 'shrine') {
      if (variation.roof === 'flat') object.scale.y = .3;
      else if (variation.roof === 'hip') object.rotation.y = 0;
      else if (variation.roof === 'dome') object.scale.set(.85, 1.25, .85);
    }
  });
  const top = flat ? .3 : size * .95;
  if (variation.roof === 'dome' && !flat && archetype !== 'dwelling' && archetype !== 'hall') piece(building, new THREE.SphereGeometry(size * .32, 6, 3, 0, Math.PI * 2, 0, Math.PI / 2), 0xb3a58a, 0, top, 0);
  const corner = size * .55;
  if (variation.decoration === 'chimney' && !flat) piece(building, new THREE.BoxGeometry(.16, .5, .16), 0x6f625a, corner * .6, top, -corner * .4);
  else if (variation.decoration === 'banner') {
    piece(building, new THREE.CylinderGeometry(.03, .03, 1.1, 4), 0xd8d2c4, -corner, .55, corner);
    piece(building, new THREE.BoxGeometry(.03, .28, .36), new THREE.Color().setHSL(((variation.seed % 360) / 360), .45, .55).getHex(), -corner, .95, corner + .18);
  } else if (variation.decoration === 'fence') {
    for (const dx of [-1, 0, 1]) piece(building, new THREE.BoxGeometry(.06, .3, .06), 0x8d7656, dx * corner, .15, corner * 1.25);
    piece(building, new THREE.BoxGeometry(corner * 2.1, .05, .05), 0xa38c66, 0, .24, corner * 1.25);
  } else if (variation.decoration === 'pots') for (const dx of [-.25, .1]) piece(building, new THREE.IcosahedronGeometry(.12, 0), 0xb07a52, corner + dx, .12, corner);
  else if (variation.decoration === 'lantern') {
    const glow = piece(building, new THREE.BoxGeometry(.14, .18, .14), 0xf3d58a, corner, flat ? .4 : size * .55, corner);
    (glow.material as THREE.MeshStandardMaterial).emissive = new THREE.Color(0x8a6a20);
  }
}
/** A stalled site: scaffold poles and a hanging marker over the unfinished build. */
function stallMarker(group: THREE.Group, x: number, y: number, z: number) {
  const marker = new THREE.Group();
  for (const [dx, dz] of [[-.8, -.6], [.8, -.6], [-.8, .6], [.8, .6]]) piece(marker, new THREE.CylinderGeometry(.04, .04, 1.3, 4), 0xa08a68, dx, .65, dz);
  piece(marker, new THREE.BoxGeometry(1.7, .05, .05), 0xa08a68, 0, 1.28, -.6);
  piece(marker, new THREE.OctahedronGeometry(.22, 0), 0xe0904f, 0, 1.75, 0);
  marker.position.set(x, y, z);
  marker.userData.stalled = true;
  group.add(marker);
  return marker;
}
const weathered = new THREE.Color(0x6c665d);
/** Fades colours toward grey and tilts a badly worn building a little, so wear reads on both renderers. */
function weather(building: THREE.Group, wear: number) {
  const amount = Math.max(0, Math.min(1, wear));
  building.traverse(object => {
    if (object instanceof THREE.Mesh && object.material instanceof THREE.MeshStandardMaterial) object.material.color.lerp(weathered, amount * .6);
  });
  if (amount > .6) { building.rotation.z = (amount - .6) * .18; building.scale.y = 1 - (amount - .6) * .35; }
}
const unbuilt: PlaceStatus[] = ['planned', 'building'];
type PlaceShape = { id: string; archetype: Archetype; position: [number, number]; capacity: number; condition: number; status: PlaceStatus; built?: number | null; stalled?: unknown };
const diffColors = { new: 0xa3e7c0, damaged: 0xe8af65, abandoned: 0xe4a19b } as const;
/**
 * Places by archetype with wear, plus a flag over each rule-governed place and a ring under each place in the
 * generation diff. `wearOf` maps a place to 0..1 (play.ts weathering()).
 */
export function placeObjects<T extends PlaceShape>(places: T[], options: { wearOf?: (place: T) => number; variationOf?: (place: T) => Variation | undefined; ruled?: Set<string>; diff?: Map<string, keyof typeof diffColors> } = {}) {
  const group = new THREE.Group();
  for (const place of places) {
    const [x, z] = place.position;
    const y = Math.max(ground(x, z), -.2);
    const wear = options.wearOf ? options.wearOf(place) : place.status === 'abandoned' ? 1 : 1 - place.condition;
    const building = archetypeModel(place.archetype, place.capacity, wear, options.variationOf?.(place));
    building.position.set(x, y, z);
    if (unbuilt.includes(place.status)) building.scale.y *= place.status === 'planned' ? .15 : .5;
    building.traverse(object => { object.userData.place = place.id; });
    group.add(building);
    if (place.stalled) stallMarker(group, x, y, z).traverse(object => { object.userData.place = place.id; });
    if (options.ruled?.has(place.id)) {
      const flag = new THREE.Group();
      piece(flag, new THREE.CylinderGeometry(.04, .04, 1.4, 5), 0xd8d2c4, 0, .7, 0);
      piece(flag, new THREE.ConeGeometry(.22, .5, 3), 0xbaa9ed, .2, 1.25, 0).rotation.z = -Math.PI / 2;
      flag.position.set(x + 1.2, y, z - .6);
      flag.traverse(object => { object.userData.place = place.id; });
      group.add(flag);
    }
    const change = options.diff?.get(place.id);
    if (change) {
      const ring = piece(group, new THREE.TorusGeometry(1.7, .09, 4, 18), diffColors[change], x, y + .06, z);
      ring.rotation.x = Math.PI / 2;
    }
  }
  return group;
}
/** One small figure per villager, coloured by household; children are smaller. */
export function villagerObjects(villagers: { id: string; x: number; z: number; color: string; child: boolean; elder?: boolean }[]) {
  const group = new THREE.Group();
  for (const villager of villagers) {
    const figure = new THREE.Group(), scale = villager.child ? .65 : villager.elder ? .9 : 1;
    piece(figure, new THREE.ConeGeometry(.22 * scale, .6 * scale, 5), villager.color, 0, .3 * scale, 0);
    piece(figure, new THREE.IcosahedronGeometry(.14 * scale, 0), villager.elder ? 0xd9d6d0 : 0xe9d6bf, villager.elder ? .06 : 0, .7 * scale, 0);
    if (villager.elder) figure.rotation.z = .12;
    figure.position.set(villager.x, Math.max(ground(villager.x, villager.z), -.2), villager.z);
    figure.userData.person = villager.id;
    group.add(figure);
  }
  return group;
}
