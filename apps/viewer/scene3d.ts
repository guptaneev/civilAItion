import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { ground } from './terrain.ts';

/**
 * The production settlement scene: a diorama tile with a river, seasonal ground and vegetation (instanced), a sun that
 * follows the season, soft shadows, weather (snow, rain, flood), particles (workshop smoke, dust, sparks) and villagers
 * who walk between home and work. Everything here is a pure function of the recorded state it is given plus the clock
 * (animation time); nothing is random at runtime, so the same year always draws the same settlement.
 */

export type Quality = 'high' | 'low';
export type Mood = 'day' | 'dusk' | 'storm' | 'glow';
export type Weather = { snow: boolean; rain: boolean; flood: number };

// ---------------------------------------------------------------- deterministic noise

export const hash = (n: number) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
const hash2 = (x: number, z: number) => hash(x * 157.31 + z * 911.7);
const smooth = (t: number) => t * t * (3 - 2 * t);
export function noise(x: number, z: number) {
  const ix = Math.floor(x), iz = Math.floor(z), fx = smooth(x - ix), fz = smooth(z - iz);
  const a = hash2(ix, iz), b = hash2(ix + 1, iz), c = hash2(ix, iz + 1), d = hash2(ix + 1, iz + 1);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (t: number) => Math.max(0, Math.min(1, t));

// ---------------------------------------------------------------- the land

export const bounds = { x0: -34, x1: 40, z0: -30, z1: 26 };
/** The north bank of the river (the line the legacy ground() treats as water). */
export const riverBank = (x: number) => 12 + 2.8 * Math.sin((x + 6) * 0.14) - x * 0.12;
/** The south bank, across the water. */
export const farBank = (x: number) => riverBank(x) + 6.5 + 1.4 * Math.sin(x * .19 + 1.3);
export const waterLevel = -.24;
/** Height of the visible land: the legacy ground() where places stand (so buildings sit on it), a bank, a riverbed, a meadow across. */
export function landHeight(x: number, z: number) {
  const north = riverBank(x), south = farBank(x);
  if (z < north - 1.4) return ground(x, z) + (z < -4 ? (noise(x * .35, z * .35) - .5) * .35 * clamp01((-z - 4) / 8) : 0);
  if (z < north) return lerp(ground(x, north - 1.4), -.78, smooth((z - (north - 1.4)) / 1.4));
  if (z < south) { const mid = (north + south) / 2, half = (south - north) / 2; return -.78 - .25 * (1 - Math.abs(z - mid) / half); }
  if (z < south + 1.6) return lerp(-.78, -.02, smooth((z - south) / 1.6));
  return -.02 + (noise(x * .2, z * .2) - .5) * .3;
}
const inWater = (x: number, z: number) => z > riverBank(x) - .3 && z < farBank(x) + .3;

type Palette = { grass: number[]; bank: number; rock: number; dirt: number; water: number; waterOpacity: number;
  leaves: number[]; needles: number[]; bush: number[]; flowers: boolean; bare: boolean; snow: boolean };
export const seasonPalettes: Palette[] = [
  { grass: [0x8dbd5c, 0x7cae54, 0xa2c96b, 0x93c063], bank: 0xc4b384, rock: 0x93928a, dirt: 0xa88f66, water: 0x3d8ea3, waterOpacity: .86,
    leaves: [0x9fcf66, 0xb6d97c, 0x8cc25a, 0xf0b9c8], needles: [0x3f6f4a, 0x4a7d52, 0x386543], bush: [0x7cb257, 0x94c766], flowers: true, bare: false, snow: false },
  { grass: [0x75a64b, 0x689a44, 0x86b356, 0x7aab4e], bank: 0xc9b688, rock: 0x93928a, dirt: 0xae9468, water: 0x3a8aa0, waterOpacity: .86,
    leaves: [0x5d9a45, 0x6ea94f, 0x4e893c, 0x79b157], needles: [0x3b6a46, 0x46784f, 0x335d3d], bush: [0x5f9443, 0x6fa44c], flowers: true, bare: false, snow: false },
  { grass: [0xb3a256, 0xa48f4b, 0xbfa35a, 0x9c9b54], bank: 0xc6b080, rock: 0x8f8a80, dirt: 0xa68a60, water: 0x4a8394, waterOpacity: .86,
    leaves: [0xdd8a30, 0xcb5a2e, 0xe3b23e, 0xa76c2e, 0xd47236], needles: [0x3c6447, 0x46704e, 0x34593d], bush: [0xb4762f, 0xa35a2c], flowers: false, bare: false, snow: false },
  { grass: [0xe9eff4, 0xdfe7ee, 0xf4f7fa, 0xd5dee6], bank: 0xd8dde2, rock: 0xa7adb2, dirt: 0xcbc4b8, water: 0x9cc1cf, waterOpacity: .9,
    leaves: [0xcfc6b9, 0xb9ab99, 0xdcd6cc, 0xa89a88], needles: [0xc9d8de, 0x5b7a63, 0xa9bfc3], bush: [0xd6dde3, 0xb8c3c8], flowers: false, bare: true, snow: true },
];
export type Sun = { elevation: number; azimuth: number; color: number; intensity: number; sky: number; earth: number; ambient: number };
export const seasonSuns: Sun[] = [
  { elevation: 40, azimuth: -38, color: 0xfff0da, intensity: 2.5, sky: 0xd3e6f3, earth: 0x6f7f52, ambient: 1.25 },
  { elevation: 58, azimuth: 8, color: 0xfff8ec, intensity: 2.8, sky: 0xd8e9f5, earth: 0x6d8549, ambient: 1.2 },
  { elevation: 24, azimuth: 52, color: 0xffc68e, intensity: 2.5, sky: 0xf0dcc4, earth: 0x7d6c48, ambient: 1.05 },
  { elevation: 18, azimuth: 28, color: 0xe2ebff, intensity: 2.0, sky: 0xe1e9f3, earth: 0x9ea7b1, ambient: 1.35 },
];
const moodSun: Record<Exclude<Mood, 'day'>, Partial<Sun>> = {
  dusk: { elevation: 11, azimuth: 70, color: 0xffb27e, intensity: 1.7, sky: 0x9a9cc4, earth: 0x55555e, ambient: 1.0 },
  storm: { intensity: .75, color: 0xc9d3dc, sky: 0x8c97a4, earth: 0x4b5157, ambient: 1.0 },
  glow: { intensity: 1.6, ambient: .95 },
};
/** CSS sky behind the canvas, by season and mood (top, bottom). */
export function skyColors(season: number, mood: Mood = 'day'): [string, string] {
  if (mood === 'dusk') return ['#55608f', '#f0b48c'];
  if (mood === 'storm') return ['#6f7a86', '#b9c1c8'];
  return ([['#c9e3f4', '#f1f4e8'], ['#b5daf2', '#eef5f0'], ['#ecc9a2', '#f7ecdd'], ['#c5d1df', '#eff3f7']] as [string, string][])[season % 4];
}

const colorCache = new Map<number, THREE.Color>();
const color = (hex: number) => { let c = colorCache.get(hex); if (!c) { c = new THREE.Color(hex); colorCache.set(hex, c); } return c; };
const pick = <T>(list: T[], r: number) => list[Math.min(list.length - 1, Math.floor(r * list.length))];

/** A soft round sprite for particles (made once, on a canvas). */
let sprite: THREE.Texture | null = null;
export function softSprite() {
  if (sprite) return sprite;
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 64;
  const context = canvas.getContext('2d');
  if (context) {
    const gradient = context.createRadialGradient(32, 32, 0, 32, 32, 32);
    gradient.addColorStop(0, 'rgba(255,255,255,1)'); gradient.addColorStop(.45, 'rgba(255,255,255,.75)'); gradient.addColorStop(1, 'rgba(255,255,255,0)');
    context.fillStyle = gradient; context.fillRect(0, 0, 64, 64);
  }
  sprite = new THREE.CanvasTexture(canvas);
  return sprite;
}

// ---------------------------------------------------------------- particles (a pure function of time)

export type Emitter = { kind: 'smoke' | 'dust' | 'spark' | 'glow'; x: number; y: number; z: number;
  /** Continuous emitters loop forever; a burst plays once from `start` (ms) for `life` seconds. */
  start?: number; life?: number; count: number; strength?: number };
const particleLook = {
  smoke: { color: [.86, .85, .82], rise: 2.6, spread: .7, size: .8, life: 4.2 },
  dust: { color: [.78, .7, .56], rise: .9, spread: 2.2, size: .42, life: 1.8 },
  spark: { color: [1, .83, .4], rise: 2.6, spread: 1.3, size: .16, life: 1.6 },
  glow: { color: [1, .93, .7], rise: 1.8, spread: .9, size: .26, life: 2.2 },
} as const;
/** One Points cloud per look; every particle's position and alpha is computed from time, so replays are identical. */
export class Particles {
  readonly group = new THREE.Group();
  private clouds = new Map<Emitter['kind'], { points: THREE.Points; capacity: number }>();
  emitters: Emitter[] = [];
  constructor(capacity: Partial<Record<Emitter['kind'], number>> = {}) {
    for (const kind of Object.keys(particleLook) as Emitter['kind'][]) {
      const size = capacity[kind] ?? (kind === 'smoke' ? 320 : 220);
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(size * 3), 3));
      geometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(size * 4), 4));
      geometry.setDrawRange(0, 0);
      const material = new THREE.PointsMaterial({ size: 10, sizeAttenuation: false, map: softSprite(), vertexColors: true, transparent: true, depthWrite: false,
        blending: kind === 'spark' || kind === 'glow' ? THREE.AdditiveBlending : THREE.NormalBlending });
      const points = new THREE.Points(geometry, material);
      points.frustumCulled = false; points.renderOrder = 3;
      this.group.add(points);
      this.clouds.set(kind, { points, capacity: size });
    }
  }
  /** `scale` is pixels per world unit (camera zoom times the renderer's pixel density). */
  update(now: number, scale: number) {
    const fill = new Map<Emitter['kind'], number>();
    for (const [kind, cloud] of this.clouds) { fill.set(kind, 0); (cloud.points.material as THREE.PointsMaterial).size = particleLook[kind].size * scale; }
    for (const [e, emitter] of this.emitters.entries()) {
      const look = particleLook[emitter.kind], cloud = this.clouds.get(emitter.kind)!;
      const position = cloud.points.geometry.getAttribute('position') as THREE.BufferAttribute, colors = cloud.points.geometry.getAttribute('color') as THREE.BufferAttribute;
      const life = emitter.life ?? look.life, strength = emitter.strength ?? 1;
      for (let i = 0; i < emitter.count; i++) {
        const n = fill.get(emitter.kind)!;
        if (n >= cloud.capacity) break;
        const seed = e * 97 + i * 13.7;
        let age: number;
        if (emitter.start === undefined) age = ((now / 1000) / life + i / emitter.count + hash(seed) * .3) % 1;
        else { age = (now - emitter.start) / 1000 / life - hash(seed) * .25; if (age < 0 || age > 1) continue; }
        const angle = hash(seed + 1) * Math.PI * 2, out = look.spread * (emitter.kind === 'dust' ? Math.sqrt(age) : age) * (.4 + hash(seed + 2) * .6);
        const wind = emitter.kind === 'smoke' ? age * age * 1.6 : 0;
        position.setXYZ(n, emitter.x + Math.cos(angle) * out + wind, emitter.y + look.rise * age * (.6 + hash(seed + 3) * .5) * (emitter.kind === 'dust' ? (1 - age) : 1), emitter.z + Math.sin(angle) * out - wind * .4);
        const fade = emitter.kind === 'smoke' ? Math.sin(age * Math.PI) * .55 : emitter.kind === 'dust' ? (1 - age) * .7 : Math.sin(age * Math.PI);
        const [r, g, b] = look.color;
        colors.setXYZW(n, r, g, b, fade * strength);
        fill.set(emitter.kind, n + 1);
      }
    }
    for (const [kind, cloud] of this.clouds) {
      const count = fill.get(kind)!;
      cloud.points.geometry.setDrawRange(0, count);
      cloud.points.visible = count > 0;
      cloud.points.geometry.getAttribute('position').needsUpdate = true;
      cloud.points.geometry.getAttribute('color').needsUpdate = true;
    }
  }
  dispose() { for (const { points } of this.clouds.values()) { points.geometry.dispose(); (points.material as THREE.Material).dispose(); } }
}

// ---------------------------------------------------------------- vegetation

type Tree = { x: number; z: number; y: number; h: number; kind: 'conifer' | 'broad'; rot: number; tone: number; felled: boolean };
function makeInstanced(geometry: THREE.BufferGeometry, count: number, shadow: boolean) {
  const mesh = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial({ color: 0xffffff, flatShading: true, roughness: .9 }), Math.max(1, count));
  mesh.count = count; mesh.castShadow = shadow; mesh.receiveShadow = true;
  mesh.instanceMatrix.setUsage(THREE.StaticDrawUsage);
  return mesh;
}
const coniferGeometry = () => {
  const lower = new THREE.ConeGeometry(.5, .75, 6); lower.translate(0, .55, 0);
  const upper = new THREE.ConeGeometry(.36, .6, 6); upper.translate(0, .95, 0);
  return mergeGeometries([lower.toNonIndexed(), upper.toNonIndexed()])!;
};
const broadGeometry = () => { const g = new THREE.IcosahedronGeometry(.48, 0); g.scale(1, .9, 1); g.translate(0, .78, 0); return g; };

// ---------------------------------------------------------------- environment

/** The land, water, vegetation, light and weather of the tile. */
export class Environment {
  readonly group = new THREE.Group();
  readonly sun = new THREE.DirectionalLight(0xffffff, 2.5);
  readonly hemi = new THREE.HemisphereLight(0xffffff, 0x777766, 1.2);
  readonly particles: Particles;
  private terrain: THREE.Mesh;
  private heights: Float32Array;
  private water: THREE.Mesh;
  private flood: THREE.Mesh;
  private trees: Tree[] = [];
  private trunks: THREE.InstancedMesh; private conifers: THREE.InstancedMesh; private broads: THREE.InstancedMesh;
  private stumps: THREE.InstancedMesh; private bushes: THREE.InstancedMesh; private rocks: THREE.InstancedMesh; private flowers: THREE.InstancedMesh;
  private bushSpots: { x: number; z: number; y: number; s: number }[] = [];
  private flowerSpots: { x: number; z: number; y: number }[] = [];
  private snow: THREE.Points; private rain: THREE.LineSegments;
  private glints: THREE.InstancedMesh;
  private cleared: [number, number, number][] = [];
  season = -1; mood: Mood = 'day'; weather: Weather = { snow: false, rain: false, flood: 0 };
  felled = 0;
  readonly quality: Quality;
  constructor(quality: Quality = 'high') {
    this.quality = quality;
    // Terrain: a jittered grid, flat shaded, coloured per vertex.
    const { x0, x1, z0, z1 } = bounds, step = quality === 'high' ? 1 : 1.5;
    const cols = Math.round((x1 - x0) / step), rows = Math.round((z1 - z0) / step);
    const point = (i: number, j: number): [number, number, number] => {
      const edge = i === 0 || j === 0 || i === cols || j === rows;
      const x = x0 + i * step + (edge ? 0 : (hash2(i, j) - .5) * step * .55), z = z0 + j * step + (edge ? 0 : (hash2(j + 99, i) - .5) * step * .55);
      return [x, landHeight(x, z), z];
    };
    const positions: number[] = [];
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const a = point(i, j), b = point(i, j + 1), c = point(i + 1, j), d = point(i + 1, j + 1);
      const faces = (i + j) % 2 ? [a, b, c, b, d, c] : [a, b, d, a, d, c];
      for (const v of faces) positions.push(...v);
    }
    // Skirt: the tile's sides down to a base, with the river's cut showing on the two ends.
    const skirt: number[] = [], skirtColors: number[] = [];
    const sideAt = (x: number, z: number) => [x, Math.max(landHeight(x, z), inWater(x, z) ? waterLevel : -9), z];
    const wall = (from: [number, number], to: [number, number], segments: number) => {
      for (let s = 0; s < segments; s++) {
        const t0 = s / segments, t1 = (s + 1) / segments;
        const ax = lerp(from[0], to[0], t0), az = lerp(from[1], to[1], t0), bx = lerp(from[0], to[0], t1), bz = lerp(from[1], to[1], t1);
        const top0 = sideAt(ax, az), top1 = sideAt(bx, bz);
        const water0 = inWater(ax, az), water1 = inWater(bx, bz);
        const quad = [top0, [ax, -3.4, az], top1, [ax, -3.4, az], [bx, -3.4, bz], top1];
        for (const [k, v] of quad.entries()) {
          skirt.push(...v);
          const low = v[1] < -1.6, water = (k === 0 || k === 2 || k === 5) && (water0 || water1);
          const c = color(water ? 0x5d97a6 : low ? 0x4a3f34 : 0x705d47);
          skirtColors.push(c.r, c.g, c.b);
        }
      }
    };
    wall([x0, z1], [x1, z1], cols); wall([x1, z1], [x1, z0], rows); wall([x1, z0], [x0, z0], cols); wall([x0, z0], [x0, z1], rows);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(positions.length), 3));
    geometry.computeVertexNormals();
    this.heights = new Float32Array(positions);
    this.terrain = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: .97 }));
    this.terrain.receiveShadow = true;
    this.terrain.userData.ground = true;
    const skirtGeometry = new THREE.BufferGeometry();
    skirtGeometry.setAttribute('position', new THREE.Float32BufferAttribute(skirt, 3));
    skirtGeometry.setAttribute('color', new THREE.Float32BufferAttribute(skirtColors, 3));
    skirtGeometry.computeVertexNormals();
    const sides = new THREE.Mesh(skirtGeometry, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 1, side: THREE.DoubleSide }));
    this.group.add(this.terrain, sides);

    // Water: a strip between the banks.
    const water: number[] = [];
    for (let x = x0; x < x1; x += 1) {
      const b = Math.min(x + 1, x1);
      const a0 = Math.max(z0, riverBank(x) - .6), a1 = Math.max(z0, riverBank(b) - .6), c0 = Math.min(z1, farBank(x) + .6), c1 = Math.min(z1, farBank(b) + .6);
      water.push(x, 0, a0, x, 0, c0, b, 0, a1, x, 0, c0, b, 0, c1, b, 0, a1);
    }
    const surface = new THREE.BufferGeometry();
    surface.setAttribute('position', new THREE.Float32BufferAttribute(water, 3)); surface.computeVertexNormals();
    this.water = new THREE.Mesh(surface, new THREE.MeshStandardMaterial({ color: 0x3d8ea3, roughness: .18, metalness: .05, transparent: true, opacity: .86, flatShading: true }));
    this.water.position.y = waterLevel; this.water.receiveShadow = true;
    this.water.renderOrder = 1;
    // Flood water: a sheet over the low ground north of the river, raised by `weather.flood`.
    const flood = new THREE.PlaneGeometry(x1 - x0, 16, 1, 1); flood.rotateX(-Math.PI / 2); flood.translate((x0 + x1) / 2, 0, 6);
    this.flood = new THREE.Mesh(flood, new THREE.MeshStandardMaterial({ color: 0x4f8b9a, roughness: .2, transparent: true, opacity: .0, depthWrite: false }));
    this.flood.visible = false; this.flood.renderOrder = 2;
    // Glints: small bright flecks drifting with the current.
    this.glints = new THREE.InstancedMesh(new THREE.PlaneGeometry(.9, .07), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .45, depthWrite: false }), 46);
    this.glints.renderOrder = 2;
    this.group.add(this.water, this.flood, this.glints);

    // Vegetation: deterministic placement over the land, denser on the hill and the grove, none in water.
    const count = quality === 'high' ? 900 : 480;
    for (let i = 0; i < count; i++) {
      const x = x0 + 1 + hash(i * 3.1) * (x1 - x0 - 2), z = z0 + 1 + hash(i * 7.7 + 1) * (z1 - z0 - 2);
      if (inWater(x, z) || (z > riverBank(x) - 1.8 && z < farBank(x) + 1.2)) continue;
      const forest = noise(x * .09 + 3, z * .09) * .9 + (z < -12 ? .35 : 0) + (x > 20 ? .15 : 0) + (z > farBank(x) + 2 ? -.1 : 0) - (Math.abs(x - 4) < 16 && z > -14 && z < 9 ? .32 : 0);
      if (hash(i * 5.3 + 2) > forest * .85) continue;
      const y = landHeight(x, z), high = y > 1.1 || z < -14;
      this.trees.push({ x, z, y, h: 1.1 + hash(i * 1.9) * 1.5 + (high ? .3 : 0), kind: high || hash(i * 2.3) < .3 ? 'conifer' : 'broad', rot: hash(i) * 6.28, tone: hash(i * 4.1), felled: false });
    }
    for (let i = 0; i < (quality === 'high' ? 260 : 140); i++) {
      const x = x0 + 1 + hash(i * 9.1 + 5) * (x1 - x0 - 2), z = z0 + 1 + hash(i * 3.7 + 9) * (z1 - z0 - 2);
      if (inWater(x, z) || (z > riverBank(x) - 1.2 && z < farBank(x) + .8)) continue;
      this.bushSpots.push({ x, z, y: landHeight(x, z), s: .35 + hash(i * 6.1) * .45 });
    }
    for (let i = 0; i < (quality === 'high' ? 520 : 240); i++) {
      const x = x0 + 1 + hash(i * 4.9 + 7) * (x1 - x0 - 2), z = z0 + 1 + hash(i * 8.3 + 3) * (z1 - z0 - 2);
      if (inWater(x, z) || (z > riverBank(x) - 1 && z < farBank(x) + .6) || noise(x * .3, z * .3) < .45) continue;
      this.flowerSpots.push({ x, z, y: landHeight(x, z) });
    }
    const conifers = this.trees.filter(tree => tree.kind === 'conifer').length, broads = this.trees.length - conifers;
    const trunk = new THREE.CylinderGeometry(.07, .12, .6, 5); trunk.translate(0, .3, 0);
    this.trunks = makeInstanced(trunk, this.trees.length, true);
    this.conifers = makeInstanced(coniferGeometry(), conifers, true);
    this.broads = makeInstanced(broadGeometry(), broads, true);
    const stump = new THREE.CylinderGeometry(.13, .16, .16, 6); stump.translate(0, .08, 0);
    this.stumps = makeInstanced(stump, this.trees.length, false);
    const bush = new THREE.IcosahedronGeometry(.5, 0); bush.scale(1, .7, 1); bush.translate(0, .25, 0);
    this.bushes = makeInstanced(bush, this.bushSpots.length, true);
    const rock = new THREE.DodecahedronGeometry(.4, 0); rock.scale(1, .6, 1);
    const rockCount = quality === 'high' ? 70 : 36;
    this.rocks = makeInstanced(rock, rockCount, true);
    const flower = new THREE.OctahedronGeometry(.07, 0); flower.translate(0, .08, 0);
    this.flowers = makeInstanced(flower, this.flowerSpots.length, false);
    this.group.add(this.trunks, this.conifers, this.broads, this.stumps, this.bushes, this.rocks, this.flowers);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    let r = 0;
    for (let i = 0; r < rockCount && i < 400; i++) {
      const x = x0 + 1 + hash(i * 2.9 + 11) * (x1 - x0 - 2), z = z0 + 1 + hash(i * 6.3 + 13) * (z1 - z0 - 2);
      if (inWater(x, z) || (z > -8 && z < riverBank(x) - 1.5 && hash(i * 3.3) < .7)) continue;
      const size = .4 + hash(i * 1.7) * 1.1;
      m.compose(p.set(x, landHeight(x, z) + .05, z), q.setFromAxisAngle(up, hash(i) * 6), s.set(size, size * (.7 + hash(i * 2) * .5), size));
      this.rocks.setMatrixAt(r, m); this.rocks.setColorAt(r, color(pick([0x8e8d86, 0x9d9a90, 0x7f7d77], hash(i * 5.5)))); r++;
    }
    this.rocks.count = r;
    this.bushSpots.forEach((spot, i) => { this.bushes.setMatrixAt(i, m.compose(p.set(spot.x, spot.y, spot.z), q.setFromAxisAngle(up, i), s.setScalar(spot.s))); });
    this.flowerSpots.forEach((spot, i) => { this.flowers.setMatrixAt(i, m.compose(p.set(spot.x, spot.y, spot.z), q.identity(), s.setScalar(1))); this.flowers.setColorAt(i, color(pick([0xfff3c4, 0xf4b6c6, 0xf6dd6a, 0xffffff, 0xc7b5f0], hash(i * 3.3)))); });

    // Weather: snow and rain, sized to the tile.
    const flakes = quality === 'high' ? 1600 : 700;
    const snow = new THREE.BufferGeometry();
    const snowSeed = new Float32Array(flakes * 3);
    for (let i = 0; i < flakes; i++) snowSeed.set([x0 + hash(i * 1.3) * (x1 - x0), hash(i * 2.7) * 16, z0 + hash(i * 3.9) * (z1 - z0)], i * 3);
    snow.setAttribute('position', new THREE.BufferAttribute(snowSeed.slice(), 3));
    snow.userData.seed = snowSeed;
    this.snow = new THREE.Points(snow, new THREE.PointsMaterial({ color: 0xffffff, size: 3, sizeAttenuation: false, map: softSprite(), transparent: true, opacity: .92, depthWrite: false }));
    this.snow.frustumCulled = false; this.snow.visible = false; this.snow.renderOrder = 4;
    const drops = quality === 'high' ? 1100 : 500;
    const rain = new THREE.BufferGeometry();
    const rainSeed = new Float32Array(drops * 3);
    for (let i = 0; i < drops; i++) rainSeed.set([x0 + hash(i * 5.1) * (x1 - x0), hash(i * 7.9) * 16, z0 + hash(i * 1.1 + 4) * (z1 - z0)], i * 3);
    rain.setAttribute('position', new THREE.BufferAttribute(new Float32Array(drops * 6), 3));
    rain.userData.seed = rainSeed;
    this.rain = new THREE.LineSegments(rain, new THREE.LineBasicMaterial({ color: 0xb8cfdc, transparent: true, opacity: .55, depthWrite: false }));
    this.rain.frustumCulled = false; this.rain.visible = false; this.rain.renderOrder = 4;
    this.group.add(this.snow, this.rain);

    // Light.
    this.sun.castShadow = true;
    const size = quality === 'high' ? 2048 : 1024;
    this.sun.shadow.mapSize.set(size, size);
    Object.assign(this.sun.shadow.camera, { left: -46, right: 46, top: 40, bottom: -40, near: 1, far: 220 });
    this.sun.shadow.bias = -.0006; this.sun.shadow.normalBias = .035; this.sun.shadow.radius = 3;
    this.sun.target.position.set(3, 0, -2);
    this.group.add(this.sun, this.sun.target, this.hemi);
    this.particles = new Particles();
    this.group.add(this.particles.group);
    this.placeTrees();
    this.setSeason(1);
  }
  /** Land within these circles is cleared: trees there are felled to stumps, the ground goes to trodden earth. */
  setCleared(spots: [number, number, number][]) {
    this.cleared = spots;
    this.felled = 0;
    for (const tree of this.trees) {
      tree.felled = spots.some(([x, z, r]) => (x - tree.x) ** 2 + (z - tree.z) ** 2 < r * r);
      if (tree.felled) this.felled++;
    }
    this.placeTrees();
    const season = this.season; this.season = -1; this.setSeason(season < 0 ? 1 : season, this.mood);
    return this.felled;
  }
  private placeTrees() {
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0), zero = new THREE.Matrix4().makeScale(0, 0, 0);
    let c = 0, b = 0;
    const bare = seasonPalettes[Math.max(0, this.season) % 4].bare;
    this.trees.forEach((tree, i) => {
      q.setFromAxisAngle(up, tree.rot);
      const standing = !tree.felled;
      this.trunks.setMatrixAt(i, standing ? m.compose(p.set(tree.x, tree.y, tree.z), q, s.set(tree.h * .8, tree.h * (tree.kind === 'broad' ? 1.25 : .9), tree.h * .8)) : zero);
      this.stumps.setMatrixAt(i, standing ? zero : m.compose(p.set(tree.x, tree.y, tree.z), q, s.setScalar(.8 + tree.tone * .5)));
      if (tree.kind === 'conifer') this.conifers.setMatrixAt(c++, standing ? m.compose(p.set(tree.x, tree.y, tree.z), q, s.set(tree.h, tree.h * 1.25, tree.h)) : zero);
      else this.broads.setMatrixAt(b++, standing ? m.compose(p.set(tree.x, tree.y + tree.h * (bare ? .05 : .15), tree.z), q, s.setScalar(tree.h * (bare ? .78 : 1.05))) : zero);
    });
    // Bushes on cleared land are gone too.
    this.bushSpots.forEach((spot, i) => {
      const gone = this.cleared.some(([x, z, r]) => (x - spot.x) ** 2 + (z - spot.z) ** 2 < r * r * .8);
      this.bushes.setMatrixAt(i, gone ? zero : m.compose(p.set(spot.x, spot.y, spot.z), q.setFromAxisAngle(up, i), s.setScalar(spot.s)));
    });
    for (const mesh of [this.trunks, this.stumps, this.conifers, this.broads, this.bushes]) { mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere(); }
  }
  setSeason(season: number, mood: Mood = 'day') {
    season = ((season % 4) + 4) % 4;
    const reseason = season !== this.season;
    const wasBare = this.season >= 0 && seasonPalettes[this.season].bare;
    this.season = season; this.mood = mood;
    const palette = seasonPalettes[season];
    if (reseason) {
      if (wasBare !== palette.bare) this.placeTrees();
      // Ground colour per vertex: grass by noise, bank sand, rock on the heights, trodden earth where cleared, snow in winter.
      const attribute = this.terrain.geometry.getAttribute('color') as THREE.BufferAttribute;
      const tint = new THREE.Color(), grassA = new THREE.Color(), grassB = new THREE.Color();
      for (let v = 0; v < attribute.count; v++) {
        const x = this.heights[v * 3], y = this.heights[v * 3 + 1], z = this.heights[v * 3 + 2];
        const n = noise(x * .18, z * .18), fine = hash2(Math.round(x * 3), Math.round(z * 3));
        grassA.copy(color(pick(palette.grass, n))); grassB.copy(color(pick(palette.grass, fine)));
        tint.copy(grassA).lerp(grassB, .35);
        const north = riverBank(x), south = farBank(x);
        if (z > north - 2.2 && z < south + 1.8) tint.lerp(color(palette.bank), clamp01(1 - Math.min(Math.abs(z - (north - .4)), Math.abs(z - (south + .2))) / 1.8) * .9);
        if (z > north && z < south) tint.copy(color(palette.snow ? 0xb9c7cf : 0x8d8466));
        if (y > 1.9) tint.lerp(color(palette.rock), clamp01((y - 1.9) / 1.3) * (palette.snow ? .35 : .75));
        let trodden = 0;
        for (const [cx, cz, r] of this.cleared) { const d = Math.hypot(cx - x, cz - z); if (d < r * 1.05) trodden = Math.max(trodden, clamp01((r * 1.05 - d) / (r * .6))); }
        if (trodden) tint.lerp(color(palette.dirt), trodden * (palette.snow ? .35 : .62));
        tint.multiplyScalar(.93 + fine * .12);
        attribute.setXYZ(v, tint.r, tint.g, tint.b);
      }
      attribute.needsUpdate = true;
      // Trees, bushes and flowers.
      let c = 0, b = 0;
      this.trees.forEach((tree, i) => {
        this.trunks.setColorAt(i, color(palette.snow ? 0x6d5f52 : 0x6b5843));
        this.stumps.setColorAt(i, color(palette.snow ? 0xbfb6aa : 0x8a7354));
        if (tree.kind === 'conifer') this.conifers.setColorAt(c++, color(pick(palette.needles, tree.tone)));
        else this.broads.setColorAt(b++, color(pick(palette.leaves, tree.tone)));
      });
      this.bushSpots.forEach((_, i) => this.bushes.setColorAt(i, color(pick(palette.bush, hash(i * 2.2)))));
      for (const mesh of [this.trunks, this.stumps, this.conifers, this.broads, this.bushes]) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      this.flowers.visible = palette.flowers;
      const water = this.water.material as THREE.MeshStandardMaterial;
      water.color.set(palette.water); water.opacity = palette.waterOpacity; water.roughness = palette.snow ? .45 : .18;
      this.glints.visible = !palette.snow;
    }
    // The sun.
    const sun = { ...seasonSuns[season], ...(mood === 'day' ? {} : moodSun[mood]) };
    const elevation = THREE.MathUtils.degToRad(sun.elevation), azimuth = THREE.MathUtils.degToRad(sun.azimuth);
    this.sun.position.set(3 + Math.cos(elevation) * Math.sin(azimuth) * 90 - 30, Math.sin(elevation) * 90, -2 + Math.cos(elevation) * Math.cos(azimuth) * 90);
    this.sun.color.set(sun.color); this.sun.intensity = sun.intensity;
    this.hemi.color.set(sun.sky); this.hemi.groundColor.set(sun.earth); this.hemi.intensity = sun.ambient;
  }
  setWeather(weather: Weather) {
    this.weather = weather;
    this.snow.visible = weather.snow;
    this.rain.visible = weather.rain;
    this.flood.visible = weather.flood > 0;
  }
  /** Moves water, weather and particles to time `now` (ms). With `motion` off, everything holds a still frame. */
  update(now: number, motion: boolean, pixelsPerUnit: number) {
    const t = motion ? now / 1000 : 12.5;
    // Glints drift downstream (toward -x) along the river.
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), p = new THREE.Vector3(), flat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    for (let i = 0; i < this.glints.count; i++) {
      const span = bounds.x1 - bounds.x0, x = bounds.x1 - ((hash(i * 3.3) * span + t * (.6 + hash(i) * .5)) % span);
      const north = riverBank(x), south = farBank(x), z = north + .6 + hash(i * 7.1) * (south - north - 1.2);
      const pulse = .4 + .6 * Math.abs(Math.sin(t * .8 + i));
      q.copy(flat); s.set(pulse * (.6 + hash(i * 2) * .9), 1, 1);
      this.glints.setMatrixAt(i, m.compose(p.set(x, waterLevel + .03 + this.weather.flood * .5, z), q, s));
    }
    this.glints.instanceMatrix.needsUpdate = true;
    this.water.position.y = waterLevel + this.weather.flood * .5;
    if (this.flood.visible) {
      this.flood.position.y = -.35 + this.weather.flood * .55;
      (this.flood.material as THREE.MeshStandardMaterial).opacity = Math.min(.78, this.weather.flood * 1.1);
    }
    if (this.snow.visible) {
      const seed = this.snow.geometry.userData.seed as Float32Array, position = this.snow.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < position.count; i++) {
        const fall = (seed[i * 3 + 1] - t * (.9 + hash(i) * .5)) % 16;
        const y = fall < 0 ? fall + 16 : fall;
        position.setXYZ(i, seed[i * 3] + Math.sin(t * .7 + i) * .35, y - 1, seed[i * 3 + 2] + Math.cos(t * .5 + i * .3) * .25);
      }
      position.needsUpdate = true;
      (this.snow.material as THREE.PointsMaterial).size = Math.max(1.6, .11 * pixelsPerUnit);
    }
    if (this.rain.visible) {
      const seed = this.rain.geometry.userData.seed as Float32Array, position = this.rain.geometry.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < seed.length / 3; i++) {
        const fall = (seed[i * 3 + 1] - t * 17) % 16, y = (fall < 0 ? fall + 16 : fall) - 1;
        const x = seed[i * 3], z = seed[i * 3 + 2];
        position.setXYZ(i * 2, x, y, z); position.setXYZ(i * 2 + 1, x + .12, y - .75, z + .05);
      }
      position.needsUpdate = true;
    }
    this.particles.update(motion ? now : 12_500, pixelsPerUnit);
  }
  dispose() {
    this.particles.dispose();
    this.group.traverse(object => {
      if (object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Line) {
        object.geometry.dispose();
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) material.dispose();
      }
    });
  }
}

// ---------------------------------------------------------------- baking static props into one mesh

export type Baked = { mesh: THREE.Mesh; ranges: { end: number; place: string }[] };
/**
 * Merges every static mesh under `group` into one vertex-coloured mesh (one draw call and one shadow pass for the whole
 * settlement), remembering which triangles belong to which place for picking. The merged sources move to layer 1, so
 * `group` can stay in the scene: meshes that animate, glow or are see-through (`userData.live`, emissive, transparent)
 * and the `exclude`d place (a moment animating it) stay on layer 0 and draw as themselves.
 */
export function bake(group: THREE.Group, exclude?: string | null | ReadonlySet<string>): { baked: Baked | null; live: THREE.Object3D[] } {
  const excluded = (place: unknown) => typeof exclude === 'string' ? place === exclude : !!exclude && typeof place === 'string' && exclude.has(place);
  group.updateMatrixWorld(true);
  const parts: THREE.BufferGeometry[] = [], ranges: Baked['ranges'] = [], live: THREE.Object3D[] = [];
  let triangles = 0;
  const tint = new THREE.Color();
  group.traverse(object => {
    if (!(object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points)) return;
    // Baked meshes move to layer 1 (the camera and the shadow pass draw layer 0 only); everything else stays drawable.
    object.layers.set(0);
    if (!(object instanceof THREE.Mesh)) return;
    let skip = false, liveRoot: THREE.Object3D | null = null;
    for (let up: THREE.Object3D | null = object; up && up !== group; up = up.parent) { if (!up.visible) { skip = true; break; } if (up.userData.live) liveRoot = up; }
    if (skip) return;
    if (liveRoot) { if (!live.includes(liveRoot)) live.push(liveRoot); return; }
    if (excluded(object.userData.place)) return;
    const material = object.material as THREE.MeshStandardMaterial;
    if (material.transparent || (material.emissive && material.emissive.getHex() !== 0)) { live.push(object); return; }
    object.layers.set(1);
    let geometry = object.geometry.index ? object.geometry.toNonIndexed() : object.geometry.clone();
    for (const name of Object.keys(geometry.attributes)) if (name !== 'position' && name !== 'normal') geometry.deleteAttribute(name);
    geometry.applyMatrix4(object.matrixWorld);
    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
    const count = geometry.getAttribute('position').count;
    const colors = new Float32Array(count * 3);
    tint.copy(material.color);
    for (let i = 0; i < count; i++) colors.set([tint.r, tint.g, tint.b], i * 3);
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    parts.push(geometry);
    triangles += count / 3;
    ranges.push({ end: triangles, place: object.userData.place ?? '' });
  });
  if (!parts.length) return { baked: null, live };
  const merged = mergeGeometries(parts);
  for (const part of parts) part.dispose();
  if (!merged) return { baked: null, live };
  const mesh = new THREE.Mesh(merged, new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: .86 }));
  mesh.castShadow = true; mesh.receiveShadow = true;
  mesh.userData.baked = true;
  return { baked: { mesh, ranges }, live };
}
/** The place a baked triangle belongs to. */
export function bakedPlace(baked: Baked, face: number) {
  let lo = 0, hi = baked.ranges.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (baked.ranges[mid].end > face) hi = mid; else lo = mid + 1; }
  return baked.ranges[lo]?.place || null;
}

// ---------------------------------------------------------------- villagers who walk between home and work

export type Walker = { id: string; color: string; child: boolean; elder: boolean; home: [number, number]; work: [number, number] | null; seed: number;
  /** The way from home to work round the buildings (home first, work last); the straight line when absent. */
  route?: [number, number][];
  /** The place they work at (for the map's tooltips). */
  place?: string };
/** Walking speed in world units a second (an adult; elders and children are slower), whatever the distance. */
export const walkSpeed = 1.05;
/** The longest step the crowd's clock takes: after a hidden tab or a stalled frame the walkers resume, they never sprint. */
export const maxStep = .1;
/** Two walkers keep at least this far apart (body to body). */
export const walkerSpacing = .46;
type Shape = { x: number; z: number; r: number; solid: boolean };
type Shown = { walker: Walker; x: number; z: number; scale: number;
  /** A year change: glide from where they stood (a short way) or fade out there and in at the new place (a long way). */
  from?: { x: number; z: number; start: number; glide: boolean };
  born: number; gone?: number; hidden: boolean };
const routeOf = (walker: Walker): [number, number][] => walker.route && walker.route.length >= 2 ? walker.route : walker.work ? [walker.home, walker.work] : [walker.home];
const along = (route: [number, number][], distance: number) => {
  for (let n = 1; n < route.length; n++) {
    const [ax, az] = route[n - 1], [bx, bz] = route[n], step = Math.hypot(bx - ax, bz - az);
    if (distance <= step || n === route.length - 1) {
      const k = step < 1e-9 ? 1 : Math.max(0, Math.min(1, distance / step));
      return { x: ax + (bx - ax) * k, z: az + (bz - az) * k, facing: Math.atan2(bx - ax, bz - az) };
    }
    distance -= step;
  }
  return { x: route[0][0], z: route[0][1], facing: 0 };
};
/**
 * Instanced villagers: adults walk to their work place and back at a steady pace along a route round the buildings;
 * children play near home; elders sit out. Positions are a pure function of the crowd's clock; the clock advances by the
 * frame time capped at `maxStep`, so a stalled frame or a hidden tab never makes anyone sprint. When the year changes,
 * a walker who moved a little glides there; one who moved across the map fades out and back in; the newly born or
 * arrived fade in and the dead or departed fade out.
 */
export class Crowd {
  readonly group = new THREE.Group();
  private bodies: THREE.InstancedMesh; private heads: THREE.InstancedMesh;
  walkers: Walker[] = [];
  hidden = new Set<string>();
  /** Footprints people walk round and are pushed out of. */
  obstacles: Shape[] = [];
  private shown = new Map<string, Shown>();
  private order: string[] = [];
  private colored = '';
  clock = 0;
  private last: number | null = null;
  constructor(capacity = 256) {
    const body = new THREE.CylinderGeometry(.13, .22, .56, 6); body.translate(0, .28, 0);
    const head = new THREE.IcosahedronGeometry(.14, 0); head.translate(0, .68, 0);
    this.bodies = makeInstanced(body, 0, true); this.heads = makeInstanced(head, 0, true);
    this.bodies.instanceMatrix.setUsage(THREE.DynamicDrawUsage); this.heads.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.capacity(capacity);
  }
  private capacity(size: number) {
    for (const key of ['bodies', 'heads'] as const) {
      const old = this[key];
      const next = new THREE.InstancedMesh(old.geometry, old.material, size);
      next.castShadow = true; next.receiveShadow = false; next.count = 0; next.frustumCulled = false;
      next.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      old.removeFromParent();
      this[key] = next; this.group.add(next);
    }
    this.colored = '';
  }
  /** The walkers of a new year. Who stays keeps their place in the crowd and moves there smoothly. */
  set(walkers: Walker[], obstacles: Shape[] = this.obstacles) {
    const now = this.clock, fresh = this.shown.size === 0 && this.last === null;
    this.obstacles = obstacles;
    const next = new Set(walkers.map(walker => walker.id));
    for (const walker of walkers) {
      const kept = this.shown.get(walker.id);
      if (!kept) { this.shown.set(walker.id, { walker, x: walker.home[0], z: walker.home[1], scale: fresh ? 1 : 0, born: fresh ? -Infinity : now, hidden: false }); continue; }
      const target = Crowd.at(walker, now);
      const far = Math.hypot(target.x - kept.x, target.z - kept.z) > 2.2;
      kept.walker = walker; kept.gone = undefined;
      if (kept.scale > .01) kept.from = { x: kept.x, z: kept.z, start: now, glide: !far };
    }
    for (const [id, kept] of this.shown) if (!next.has(id) && kept.gone === undefined) kept.gone = now;
    this.walkers = walkers;
    this.reorder();
  }
  private reorder() {
    this.order = [...this.shown.keys()];
    if (this.order.length > this.bodies.instanceMatrix.count) this.capacity(Math.ceil(this.order.length * 1.5));
    this.bodies.count = this.heads.count = this.order.length;
  }
  private paint() {
    const key = this.order.join('|');
    if (key === this.colored) return;
    this.colored = key;
    this.order.forEach((id, i) => {
      const walker = this.shown.get(id)!.walker;
      this.bodies.setColorAt(i, new THREE.Color(walker.color));
      this.heads.setColorAt(i, color(walker.elder ? 0xdcd8d2 : 0xf0d9bd));
    });
    if (this.bodies.instanceColor) this.bodies.instanceColor.needsUpdate = true;
    if (this.heads.instanceColor) this.heads.instanceColor.needsUpdate = true;
  }
  /** Where a walker is at time t (seconds of the crowd's clock): deterministic, at a steady walking speed. */
  static at(walker: Walker, t: number): { x: number; z: number; moving: boolean; facing: number } {
    const [hx, hz] = walker.home;
    if (walker.child) {
      // Play in a small loop by the door at about half walking pace.
      const a = t * .55 + walker.seed * 6.28, r = .45 + .2 * Math.sin(t * .3 + walker.seed * 9);
      return { x: hx + Math.cos(a) * r, z: hz + .25 + Math.sin(a) * r * .7, moving: true, facing: a + Math.PI / 2 };
    }
    if (!walker.work || walker.elder) return { x: hx, z: hz, moving: false, facing: walker.seed * 6 };
    const route = routeOf(walker);
    let length = 0;
    for (let n = 1; n < route.length; n++) length += Math.hypot(route[n][0] - route[n - 1][0], route[n][1] - route[n - 1][1]);
    const walk = length / walkSpeed, atHome = 5 + walker.seed * 7, atWork = 8 + ((walker.seed * 7.3) % 1) * 8;
    const cycle = atHome + walk + atWork + walk;
    const phase = ((t + walker.seed * cycle) % cycle + cycle) % cycle;
    const out = along(route, 0), there = along(route, length);
    if (phase < atHome) return { x: hx, z: hz, moving: false, facing: out.facing };
    if (phase < atHome + walk) { const at = along(route, (phase - atHome) * walkSpeed); return { x: at.x, z: at.z, moving: true, facing: at.facing }; }
    if (phase < atHome + walk + atWork) return { x: there.x, z: there.z, moving: false, facing: there.facing + Math.PI };
    if (phase < cycle) {
      const at = along(route, length - (phase - atHome - walk - atWork) * walkSpeed);
      return { x: at.x, z: at.z, moving: true, facing: at.facing + Math.PI };
    }
    return { x: hx, z: hz, moving: false, facing: out.facing + Math.PI };
  }
  /**
   * Everyone's place at the crowd's clock `t`: on their route, then nudged apart (`walkerSpacing`) and out of every
   * footprint. A pure function of the walkers, the obstacles and `t`.
   */
  static positions(walkers: Walker[], t: number, obstacles: Shape[] = []) {
    const points = walkers.map(walker => ({ ...Crowd.at(walker, t) }));
    for (let pass = 0; pass < 4; pass++) {
      for (let i = 0; i < points.length; i++) for (let j = i + 1; j < points.length; j++) {
        const a = points[i], b = points[j], dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz);
        if (d >= walkerSpacing) continue;
        const push = (walkerSpacing - d) / 2, ux = d > 1e-6 ? dx / d : Math.cos(i + j), uz = d > 1e-6 ? dz / d : Math.sin(i + j);
        a.x -= ux * push; a.z -= uz * push; b.x += ux * push; b.z += uz * push;
      }
      for (const point of points) for (const shape of obstacles) {
        if (!shape.solid) continue;
        const dx = point.x - shape.x, dz = point.z - shape.z, d = Math.hypot(dx, dz), need = shape.r + .22;
        if (d >= need) continue;
        const ux = d > 1e-6 ? dx / d : 0, uz = d > 1e-6 ? dz / d : 1;
        point.x = shape.x + ux * need; point.z = shape.z + uz * need;
      }
    }
    return points;
  }
  /** Advances the clock by the frame time (at most `maxStep`) and draws everyone. With `motion` off the clock holds still. */
  update(now: number, motion: boolean) {
    if (this.last === null) this.clock = motion ? now / 1000 : 0;
    else if (motion) this.clock += Math.max(0, Math.min(maxStep, (now - this.last) / 1000));
    this.last = now;
    const t = this.clock;
    // Fade-outs that finished leave the crowd.
    let removed = false;
    for (const [id, kept] of this.shown) if (kept.gone !== undefined && t - kept.gone > .45) { this.shown.delete(id); removed = true; }
    if (removed) this.reorder();
    this.paint();
    const list = this.order.map(id => this.shown.get(id)!);
    const live = list.filter(kept => kept.gone === undefined);
    const spots = Crowd.positions(live.map(kept => kept.walker), t, this.obstacles);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    const ease = (k: number) => k * k * (3 - 2 * k);
    let n = 0;
    list.forEach((kept, i) => {
      const walker = kept.walker;
      let x = kept.x, z = kept.z, facing = 0, moving = false, scale = 1;
      if (kept.gone === undefined) {
        const at = spots[n++];
        x = at.x; z = at.z; facing = at.facing; moving = at.moving;
        if (kept.from) {
          const k = Math.min(1, (t - kept.from.start) / (kept.from.glide ? .9 : .6));
          if (kept.from.glide) { x = kept.from.x + (x - kept.from.x) * ease(k); z = kept.from.z + (z - kept.from.z) * ease(k); }
          else if (k < .5) { x = kept.from.x; z = kept.from.z; scale = 1 - k * 2; } else scale = k * 2 - 1;
          if (k >= 1) kept.from = undefined;
        }
        scale *= Math.min(1, Math.max(0, (t - kept.born) / .45));
      } else scale = Math.max(0, 1 - (t - kept.gone) / .45);
      // Hidden while a moment draws this person as its own figure; shown again by growing back.
      const hidden = this.hidden.has(walker.id);
      if (hidden) { kept.hidden = true; scale = 0; }
      else if (kept.hidden) { kept.hidden = false; kept.born = t; scale = 0; }
      kept.x = x; kept.z = z; kept.scale = scale;
      if (scale <= .001) { m.makeScale(0, 0, 0); this.bodies.setMatrixAt(i, m); this.heads.setMatrixAt(i, m); return; }
      const size = (walker.child ? .62 : walker.elder ? .9 : 1) * scale;
      const bob = moving && motion ? Math.abs(Math.sin(t * 9 + walker.seed * 20)) * .06 : 0;
      m.compose(p.set(x, Math.max(landHeight(x, z), waterLevel) + bob, z), q.setFromAxisAngle(up, facing), s.setScalar(size));
      this.bodies.setMatrixAt(i, m); this.heads.setMatrixAt(i, m);
    });
    this.bodies.instanceMatrix.needsUpdate = true; this.heads.instanceMatrix.needsUpdate = true;
  }
  /** Where a walker is drawn now (after the last update), for tests and tooltips. */
  where(id: string) { const kept = this.shown.get(id); return kept ? { x: kept.x, z: kept.z, scale: kept.scale } : null; }
  dispose() { this.bodies.geometry.dispose(); this.heads.geometry.dispose(); (this.bodies.material as THREE.Material).dispose(); (this.heads.material as THREE.Material).dispose(); }
}

// ---------------------------------------------------------------- milestone props

const glowing = (hex: number, strength = 1) => new THREE.MeshStandardMaterial({ color: hex, emissive: hex, emissiveIntensity: strength, roughness: .6 });
/** A paper lantern with a warm light, for a death: it rises from the home into the sky. */
export function lanternModel() {
  const lantern = new THREE.Group();
  const body = new THREE.Mesh(new THREE.CylinderGeometry(.22, .17, .42, 8), glowing(0xffc36b, 1.4));
  body.position.y = .21; lantern.add(body);
  const cap = new THREE.Mesh(new THREE.CylinderGeometry(.12, .23, .07, 8), new THREE.MeshStandardMaterial({ color: 0x7a4a2a }));
  cap.position.y = .45; lantern.add(cap);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: softSprite(), color: 0xffb860, transparent: true, opacity: .75, depthWrite: false, blending: THREE.AdditiveBlending }));
  halo.scale.setScalar(2.2); halo.position.y = .22; lantern.add(halo);
  lantern.userData.live = true;
  return lantern;
}
/** A household banner on a pole, for a succession: it passes from the outgoing holder to the heir. */
export function bannerModel(hex: string) {
  const banner = new THREE.Group();
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(.035, .04, 1.9, 5), new THREE.MeshStandardMaterial({ color: 0xe8dfcf }));
  pole.position.y = .95; banner.add(pole);
  const cloth = new THREE.Mesh(new THREE.BoxGeometry(.04, .55, .78), new THREE.MeshStandardMaterial({ color: hex, emissive: hex, emissiveIntensity: .25 }));
  cloth.position.set(0, 1.55, .4); banner.add(cloth);
  banner.userData.live = true; banner.userData.cloth = cloth;
  return banner;
}
/** A council fire: logs and a flickering flame, with people in a ring around it. */
export function fireModel() {
  const fire = new THREE.Group();
  for (let n = 0; n < 4; n++) { const log = new THREE.Mesh(new THREE.CylinderGeometry(.06, .06, .7, 5), new THREE.MeshStandardMaterial({ color: 0x5a4030 })); log.rotation.set(Math.PI / 2, 0, n * Math.PI / 4); log.position.y = .06; fire.add(log); }
  const flame = new THREE.Mesh(new THREE.ConeGeometry(.22, .6, 6), glowing(0xff9a3c, 1.8));
  flame.position.y = .38; flame.userData.flame = true; fire.add(flame);
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: softSprite(), color: 0xff8a3c, transparent: true, opacity: .6, depthWrite: false, blending: THREE.AdditiveBlending }));
  halo.scale.setScalar(2.6); halo.position.y = .4; fire.add(halo);
  fire.userData.live = true;
  return fire;
}
/** A soft dome of light, for a new technique at a workshop or a birth at a home. */
export function glowDome(hex = 0xffe3a0) {
  const dome = new THREE.Group();
  const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: softSprite(), color: hex, transparent: true, opacity: .0, depthWrite: false, blending: THREE.AdditiveBlending }));
  halo.scale.setScalar(5); halo.position.y = 1.2; dome.add(halo);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(1.6, .05, 4, 40), new THREE.MeshBasicMaterial({ color: hex, transparent: true, opacity: 0, depthWrite: false }));
  ring.rotation.x = Math.PI / 2; ring.position.y = .08; dome.add(ring);
  dome.userData.live = true; dome.userData.halo = halo; dome.userData.ring = ring;
  return dome;
}
