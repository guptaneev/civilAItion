import { Map as MapIcon, Maximize2, Minus, Navigation2, Plus, RotateCcw, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { World } from '../../packages/contracts/index.ts';
import type { MomentView, PlaceView } from './api.ts';
import type { BuildingStyle, DiffKind, HouseholdMarker, MomentTemplate, Villager } from './play.ts';
import { buildingStyle, firstOfKinds, kindLabel, labelOrder, momentCaption, momentDuration, momentFocus, momentFrames, momentLabel, momentPhase,
  momentSpots, momentTemplate, seasonNames, visibleLabels } from './play.ts';
import { placeStyles, settlementProps, walkersFor } from './props3d.ts';
import type { Layout } from './maplayout.ts';
import { pushOut, settlementLayout, shiftPoint } from './maplayout.ts';
import { CanvasTerrain } from './CanvasTerrain.ts';
import { label, prose } from './display.ts';
import { siteModel, clearGroup, ground, pawn, styledModel } from './terrain.ts';
import type { Emitter, Mood, Quality } from './scene3d.ts';
import { bake, bakedPlace, bannerModel, Crowd, Environment, fireModel, glowDome, landHeight, lanternModel, skyColors } from './scene3d.ts';
import type { Baked } from './scene3d.ts';
import type { Effect } from './milestones.ts';
import { effectMood, momentEffect } from './milestones.ts';

export type MapPlace = PlaceView;
/** What changed since the comparison year, for the map's header ("since year 25: 10 built · 2 fell to ruin · 26 born"). */
export type MapChanges = { since: number; built: number; ruined: number; born: number; died: number };
/** A moment to play on the map, a counter that replays it, and (from a milestone) how it should play. */
export type MapMoment = { moment: MomentView; run: number; effect?: Effect | null; label?: string;
  /** A highlight moment: the camera flies in slower and closer, it plays half as long again, and its effect is bigger. */
  dramatic?: boolean };
/** Weather the recorded year had (a flood or storm event), drawn over the season's own (snow in winter). */
export type MapWeather = { rain?: boolean; flood?: boolean };
const toHex = (color: number) => '#' + color.toString(16).padStart(6, '0');
const standing = (place: { status: string }) => place.status === 'in_use' || place.status === 'damaged' || place.status === 'repurposed';

/** Low quality on small or low-memory devices: fewer trees and particles, smaller shadow maps, 30 frames a second. */
export function mapQuality(): Quality {
  if (typeof window === 'undefined') return 'high';
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return window.matchMedia('(max-width: 700px)').matches || (memory !== undefined && memory < 4) ? 'low' : 'high';
}

/** Where each villager lives and works on the map (props3d.ts walkersFor); re-exported for the gallery covers. */
export { walkersFor };

/**
 * The settlement map: a diorama tile with the river, seasonal land and trees (felled where the settlement spread),
 * each place drawn by render family and codex kind, ruins, construction sites, footpaths and fields that grow with use,
 * workshop smoke, households under their banners and villagers walking between home and work. A moment plays on the
 * map itself: the camera glides to it, the people who were there gather, and the milestone's animation plays (a
 * building rises or collapses, a lantern rises for a death, a banner passes to an heir, a workshop glows).
 */
export default function SettlementMap({ places: recorded, villagers = [], households = [], diff, changes, year, subtitle, selected, select, playing = null, closeMoment, replayMoment,
  reducedMotion = false, variant = 'panel', season = 1, weather, labels: labelMode, children, onReady }: {
  /** Kept for the studio's call sites; the scene no longer reads the legacy site and path registers. */
  world?: Pick<World, 'variant'>;
  places: MapPlace[]; villagers?: Villager[]; households?: HouseholdMarker[]; diff?: Map<string, DiffKind>; changes?: MapChanges | null; year?: number;
  subtitle: string; selected: string | null; select: (id: string) => void;
  /** A moment playing on the map (null when none). */
  playing?: MapMoment | null; closeMoment?: () => void; replayMoment?: () => void; reducedMotion?: boolean;
  /** `hero` fills its container with no panel chrome (the public run page); `panel` is the studio's map panel. */
  variant?: 'panel' | 'hero';
  /** The season drawn (0 spring to 3 winter). */
  season?: number; weather?: MapWeather;
  /** Which labels show: every place (`all`), or households, the selected place and inventions (`key`). */
  labels?: 'all' | 'key';
  /** Overlays drawn over the map (the run page's title block). */
  children?: ReactNode;
  /** Called once the first frame is drawn. */
  onReady?: () => void;
}) {
  const hero = variant === 'hero';
  const labelsShown = labelMode ?? (hero ? 'key' : 'all');
  // Plans abandoned before they ever stood are history, not buildings: the map draws only what stood (the place list keeps them).
  const places = useMemo(() => recorded.filter(place => !place.neverStood), [recorded]);
  const unbuilt = recorded.length - places.length;
  const styles = useMemo(() => placeStyles(places, year), [places, year]);
  const firsts = useMemo(() => firstOfKinds(places), [places]);
  // Where each place is drawn: footprints settled so no two intersect, stable from year to year (maplayout.ts).
  const layout = useMemo(() => settlementLayout(places, styles), [places, styles]);
  const placedHouseholds = useMemo(() => households.map(marker => { const [x, z] = shiftPoint(layout, marker.x, marker.z, .45); return { ...marker, x, z }; }), [households, layout]);
  const walkers = useMemo(() => walkersFor(villagers, places, layout), [villagers, places, layout]);
  // Who lives at and works at each place, for the hover card.
  const occupancy = useMemo(() => {
    const byPlace = new Map<string, { residents: string[]; workers: string[] }>();
    const entry = (id: string) => { let value = byPlace.get(id); if (!value) byPlace.set(id, value = { residents: [], workers: [] }); return value; };
    const dwellings = places.filter(place => place.archetype === 'dwelling' && standing(place));
    for (const villager of villagers) {
      const own = dwellings.filter(place => place.owners.some(owner => owner.id === villager.household));
      const near = (own.length ? own : dwellings).map(place => ({ place, d: Math.hypot(place.position[0] - villager.x, place.position[1] - villager.z) })).sort((a, b) => a.d - b.d)[0];
      if (near && near.d < 3) entry(near.place.id).residents.push(villager.name);
    }
    const names = new Map(villagers.map(villager => [villager.id, villager.name]));
    for (const walker of walkers) if (walker.place) entry(walker.place).workers.push(names.get(walker.id) ?? '');
    return byPlace;
  }, [places, villagers, walkers]);
  const kinds = useMemo(() => {
    const counts = new Map<string, { name: string; roof: number; family: string; standing: number; ruined: number; invented: boolean }>();
    for (const place of places) {
      const style = styles.get(place.id)!, key = place.kind?.id ?? 'family:' + place.archetype;
      const entry = counts.get(key) ?? { name: kindLabel(place), roof: style.roof, family: place.archetype, standing: 0, ruined: 0, invented: false };
      if (place.status === 'abandoned') entry.ruined++; else entry.standing++;
      entry.invented ||= style.invented;
      counts.set(key, entry);
    }
    return [...counts.values()].sort((a, b) => Number(b.invented) - Number(a.invented) || b.standing - a.standing || a.name.localeCompare(b.name));
  }, [places, styles]);
  const mount = useRef<HTMLDivElement>(null);
  const labels = useRef(new Map<string, HTMLButtonElement>());
  const houseLabels = useRef(new Map<string, HTMLSpanElement>());
  const pawnTags = useRef(new Map<string, HTMLSpanElement>());
  const caption = useRef<HTMLParagraphElement>(null);
  const speaker = useRef<HTMLElement>(null);
  const progress = useRef<HTMLSpanElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const compass = useRef<HTMLButtonElement>(null);
  const display = useRef({ places, villagers, walkers, households: placedHouseholds, diff, year, select, selected, styles, firsts, playing, reducedMotion, season, weather, labelsShown, onReady, layout, occupancy });
  display.current = { places, villagers, walkers, households: placedHouseholds, diff, year, select, selected, styles, firsts, playing, reducedMotion, season, weather, labelsShown, onReady, layout, occupancy };
  const commands = useRef({ zoom: (_direction: number) => {}, fit: () => {}, north: () => {} });
  const [help, setHelp] = useState<{ right: number; bottom: number } | null>(null);
  const controlsBox = useRef<HTMLDivElement>(null);
  const showHelp = () => { const box = controlsBox.current?.getBoundingClientRect(), frame = mount.current?.getBoundingClientRect(); if (box && frame) setHelp({ right: frame.right - box.left + 8, bottom: frame.bottom - box.bottom }); };
  useEffect(() => {
    const container = mount.current!;
    const quality = mapQuality();
    const canvas = document.createElement('canvas');
    const attributes = { antialias: true, alpha: true, powerPreference: quality === 'high' ? 'high-performance' : 'low-power' } as const;
    const context = canvas.getContext('webgl2', attributes) as WebGL2RenderingContext | null;
    let renderer: THREE.WebGLRenderer | CanvasTerrain = new CanvasTerrain();
    if (context) {
      try { renderer = new THREE.WebGLRenderer({ canvas, context, ...attributes }); } catch { /* Use the canvas fallback. */ }
    }
    const webgl = renderer instanceof THREE.WebGLRenderer;
    if (renderer instanceof THREE.WebGLRenderer) {
      renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1.05;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    }
    const pixelRatio = Math.min(window.devicePixelRatio, quality === 'high' ? 2 : 1.5);
    renderer.setPixelRatio(pixelRatio);
    renderer.domElement.className = 'terrain-canvas';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    renderer.domElement.style.touchAction = 'none';
    container.prepend(renderer.domElement);
    container.dataset.renderer = webgl ? 'webgl' : 'canvas';
    container.dataset.quality = quality;
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-32, 32, 18, -18, .1, 400);
    // The default view: from the south-east, looking down at the river bank. Rotation keeps this tilt (a little either way).
    const home = new THREE.Vector3(29, 55.5, 59.5);
    const homeAzimuth = Math.atan2(home.x, home.z);
    const minZoom = .7, maxZoom = 4.5;
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(4, -.5, -2);
    camera.position.copy(controls.target).add(home);
    controls.enableDamping = true; controls.dampingFactor = .12; controls.minZoom = minZoom; controls.maxZoom = maxZoom;
    controls.enableRotate = true; controls.rotateSpeed = .55; controls.zoomSpeed = 1.1; controls.zoomToCursor = true;
    controls.screenSpacePanning = false;
    controls.update();
    const polar = controls.getPolarAngle();
    controls.minPolarAngle = polar - .22; controls.maxPolarAngle = polar + .1;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
    controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_ROTATE };
    const offset = () => camera.position.clone().sub(controls.target);
    // Where the settlement is (drawn positions), and the zoom that frames it.
    const framing = (list: MapPlace[]) => {
      const shown = list.filter(place => place.status !== 'planned');
      if (!shown.length) return null;
      const at = (place: MapPlace) => display.current.layout.positions.get(place.id) ?? place.position;
      const xs = shown.map(place => at(place)[0]), zs = shown.map(place => at(place)[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
      const extent = Math.max(Math.max(...xs) - Math.min(...xs), (Math.max(...zs) - Math.min(...zs)) * 1.4);
      return { x: cx, z: cz, zoom: Math.max(1, Math.min(2.1, 58 / (extent + 14))) * (hero ? 1.05 : 1) };
    };
    const fit = (list: MapPlace[]) => {
      const frame = framing(list);
      if (!frame) return;
      const keep = offset();
      controls.target.set(frame.x, Math.max(ground(frame.x, frame.z), -.2), frame.z);
      camera.position.copy(controls.target).add(keep);
      camera.zoom = frame.zoom; camera.updateProjectionMatrix();
    };
    fit(display.current.places);
    controls.update(); controls.saveState();
    let fitted = display.current.places.length > 0;

    // ---------------------------------------------------------------- camera flights (fit, focus, zoom buttons, keys)
    type Flight = { from: THREE.Vector3; to: THREE.Vector3; fromZoom: number; toZoom: number; fromAzimuth: number; toAzimuth: number; start: number; length: number };
    let flight: Flight | null = null;
    const azimuth = () => { const o = offset(); return Math.atan2(o.x, o.z); };
    const ease = (value: number) => value < .5 ? 2 * value * value : 1 - Math.pow(-2 * value + 2, 2) / 2;
    const easeOut = (value: number) => 1 - Math.pow(1 - value, 3);
    const clampZoom = (zoom: number) => Math.max(minZoom, Math.min(maxZoom, zoom));
    const flyTo = (x: number, z: number, zoom: number, length = 650, toAzimuth?: number) => {
      const from = controls.target.clone(), start = azimuth();
      let to = toAzimuth ?? start;
      while (to - start > Math.PI) to -= Math.PI * 2;
      while (start - to > Math.PI) to += Math.PI * 2;
      flight = { from, to: new THREE.Vector3(x, Math.max(ground(x, z), -.2), z), fromZoom: camera.zoom, toZoom: clampZoom(zoom), fromAzimuth: start, toAzimuth: to,
        start: performance.now(), length: display.current.reducedMotion ? 0 : length };
      dirty = true;
    };
    const fly = (now: number) => {
      if (!flight) return;
      const k = flight.length <= 0 ? 1 : Math.min(1, (now - flight.start) / flight.length), e = ease(k);
      const o = offset(), flat = Math.hypot(o.x, o.z), a = flight.fromAzimuth + (flight.toAzimuth - flight.fromAzimuth) * e;
      controls.target.lerpVectors(flight.from, flight.to, e);
      camera.position.set(controls.target.x + Math.sin(a) * flat, controls.target.y + o.y, controls.target.z + Math.cos(a) * flat);
      camera.zoom = flight.fromZoom + (flight.toZoom - flight.fromZoom) * e; camera.updateProjectionMatrix();
      if (k >= 1) flight = null;
    };
    const focusPlace = (id: string) => {
      const at = display.current.layout.positions.get(id);
      if (at) flyTo(at[0], at[1], Math.max(camera.zoom, hero ? 2.4 : 2.6), 700);
    };
    const fitNow = () => { const frame = framing(display.current.places); if (frame) flyTo(frame.x, frame.z, frame.zoom, 700); };
    commands.current = {
      zoom: direction => flyTo(controls.target.x, controls.target.z, camera.zoom * direction, 260),
      fit: fitNow,
      north: () => flyTo(controls.target.x, controls.target.z, camera.zoom, 600, homeAzimuth),
    };
    // Panning keeps the view over the tile.
    const limits = { x0: -28, x1: 34, z0: -25, z1: 18 };
    const clampTarget = () => {
      const x = Math.max(limits.x0, Math.min(limits.x1, controls.target.x)), z = Math.max(limits.z0, Math.min(limits.z1, controls.target.z));
      if (x === controls.target.x && z === controls.target.z) return;
      const dx = x - controls.target.x, dz = z - controls.target.z;
      controls.target.x += dx; controls.target.z += dz; camera.position.x += dx; camera.position.z += dz;
    };

    const environment = new Environment(quality);
    if (!webgl) environment.group.traverse(object => { if (object instanceof THREE.InstancedMesh || object instanceof THREE.Points || object instanceof THREE.LineSegments || object instanceof THREE.Sprite) object.visible = false; });
    const crowd = new Crowd();
    scene.add(environment.group, crowd.group);
    let baked: Baked | null = null;
    let smoke: Emitter[] = [];
    const build = () => {
      const { places: shownPlaces, households: shownHouseholds, diff: shownDiff, year: shownYear, styles: shownStyles, firsts: shownFirsts, layout: shownLayout } = display.current;
      const built = settlementProps(shownPlaces, { year: shownYear ?? 0, households: shownHouseholds, styles: shownStyles, diff: shownDiff, quality, layout: shownLayout });
      const group = built.group, paths = built.paths, plots = built.plots, cleared = built.cleared;
      smoke = built.smoke;
      const felled = environment.setCleared(cleared);
      crowd.set(display.current.walkers, shownLayout.footprints);
      // What was actually drawn, for tests and assistive summaries.
      const families = new Set<string>();
      group.traverse(object => { if (typeof object.userData.family === 'string') families.add(object.userData.family); });
      container.dataset.families = [...families].sort().join(' ');
      container.dataset.kinds = String(new Set(shownPlaces.map(place => place.kind?.id ?? place.archetype)).size);
      container.dataset.villagers = String(display.current.villagers.length);
      container.dataset.households = String(shownHouseholds.length);
      container.dataset.stalled = String(shownPlaces.filter(place => place.stalled).length);
      container.dataset.ruins = String(shownPlaces.filter(place => place.status === 'abandoned').length);
      container.dataset.paths = String(paths.length);
      container.dataset.fields = String(plots.length);
      container.dataset.felled = String(felled);
      container.dataset.smoke = String(smoke.length);
      container.dataset.inventions = String(shownPlaces.filter(place => shownStyles.get(place.id)!.invented && shownFirsts.has(place.id)).length);
      container.dataset.overlaps = String(overlapCount(shownLayout));
      // Each place's own objects (building, marks, flags) remember their resting scale, for rises and moments.
      for (const child of group.children) if (typeof child.userData.place === 'string') child.userData.baseScale = child.scale.clone();
      return group;
    };
    // Places animating (rising, gliding or in a moment) draw as themselves; the rest of the settlement is baked.
    const animating = new Set<string>();
    let momentPlace: string | null = null;
    const rebake = () => {
      if (baked) { baked.mesh.removeFromParent(); baked.mesh.geometry.dispose(); (baked.mesh.material as THREE.Material).dispose(); baked = null; }
      if (!webgl) return; // The canvas fallback draws the source meshes as they are.
      baked = bake(props, new Set([...animating, ...(momentPlace ? [momentPlace] : [])])).baked;
      if (baked) scene.add(baked.mesh);
      container.dataset.drawCalls = String(countDrawn());
    };
    const countDrawn = () => { let n = 0; scene.traverseVisible(object => { if ((object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Line) && object.layers.test(camera.layers)) n++; }); return n; };
    let shownSelected = display.current.selected;
    let shown = display.current.places, shownWalkers = display.current.walkers, shownDiff = display.current.diff, shownStyles = display.current.styles, props = build();
    scene.add(props);
    rebake();

    // ---------------------------------------------------------------- the year changes: rise, glide and sink instead of popping
    type Snapshot = { signature: string; position: THREE.Vector3; objects: THREE.Object3D[] };
    const snapshot = (group: THREE.Group) => {
      const map = new Map<string, Snapshot>();
      for (const child of group.children) {
        const id = child.userData.place;
        if (typeof id !== 'string') continue;
        let entry = map.get(id);
        if (!entry) map.set(id, entry = { signature: '', position: child.position.clone(), objects: [] });
        entry.objects.push(child);
        if (child.userData.family) {
          const status = String(child.userData.status ?? '');
          const look = status === 'abandoned' ? 'ruin' : status === 'planned' || status === 'building' ? 'site:' + status : status === 'damaged' ? 'damaged' : 'standing';
          entry.signature = look + '|' + child.userData.family + '|' + Math.round((child.userData.baseScale?.x ?? 1) * 20);
          entry.position.copy(child.position);
        }
      }
      return map;
    };
    type Change = { id: string; objects: THREE.Object3D[]; kind: 'rise' | 'glide'; delta: THREE.Vector3 };
    let changes: Change[] = [], changeStart = 0;
    const leaving = new THREE.Group();
    scene.add(leaving);
    const changeLength = { rise: 750, glide: 650, sink: 500 };
    const settleChanges = () => {
      for (const change of changes) for (const object of change.objects) {
        const base = object.userData.baseScale as THREE.Vector3 | undefined;
        if (base && change.id !== momentPlace) object.scale.copy(base);
      }
      changes = [];
      leaving.children.slice().forEach(child => clearGroup(child));
      animating.clear();
      container.dataset.changing = '0';
      outlineFor = '';
      rebake();
    };
    const rebuild = () => {
      const before = snapshot(props), old = props;
      props = build();
      scene.add(props);
      const after = snapshot(props);
      // Finish any change still running before starting the next (a fast scrub): its objects belong to the old group.
      changes = []; animating.clear();
      leaving.children.slice().forEach(child => clearGroup(child));
      const motion = !display.current.reducedMotion && ready;
      const now = performance.now();
      let rises = 0, glides = 0, sinks = 0;
      if (motion) {
        const gone = (entry: Snapshot) => {
          for (const object of entry.objects) {
            old.remove(object);
            object.traverse(item => item.layers.set(0));
            object.userData.sinkFrom = object.position.y;
            leaving.add(object);
          }
          sinks++;
        };
        for (const [id, entry] of after) {
          const was = before.get(id);
          if (!was) { changes.push({ id, objects: entry.objects, kind: 'rise', delta: new THREE.Vector3() }); rises++; continue; }
          if (was.signature !== entry.signature) { gone(was); changes.push({ id, objects: entry.objects, kind: 'rise', delta: new THREE.Vector3() }); rises++; continue; }
          const delta = was.position.clone().sub(entry.position);
          if (delta.lengthSq() > .0025) { changes.push({ id, objects: entry.objects, kind: 'glide', delta }); glides++; }
        }
        for (const [id, entry] of before) if (!after.has(id)) gone(entry);
        for (const change of changes) animating.add(change.id);
      }
      clearGroup(old);
      changeStart = now;
      container.dataset.changing = String(changes.length + leaving.children.length);
      container.dataset.risen = changes.filter(change => change.kind === 'rise').map(change => change.id).join(' ');
      container.dataset.rises = String(rises); container.dataset.glides = String(glides); container.dataset.sinks = String(sinks);
      stepChanges(now);
      rebake();
      outlineFor = '';
    };
    const stepChanges = (now: number) => {
      if (!changes.length && !leaving.children.length) return false;
      const k = (length: number) => Math.min(1, (now - changeStart) / length);
      for (const change of changes) {
        if (change.id === momentPlace) continue;
        for (const object of change.objects) {
          const base = object.userData.baseScale as THREE.Vector3 | undefined;
          if (change.kind === 'rise' && base) { const e = easeOut(k(changeLength.rise)); object.scale.set(base.x * (.85 + .15 * e), base.y * Math.max(.02, e), base.z * (.85 + .15 * e)); }
          if (change.kind === 'glide') {
            if (!object.userData.restAt) object.userData.restAt = object.position.clone();
            const rest = object.userData.restAt as THREE.Vector3;
            object.position.copy(rest).addScaledVector(change.delta, 1 - ease(k(changeLength.glide)));
          }
        }
      }
      const sink = k(changeLength.sink);
      for (const object of leaving.children) {
        object.scale.y = Math.max(.001, (1 - easeOut(sink))) * (object.userData.baseScale?.y ?? 1);
        object.position.y = (object.userData.sinkFrom ?? 0) - sink * .3;
      }
      if (now - changeStart >= Math.max(changeLength.rise, changeLength.glide, changeLength.sink)) {
        for (const change of changes) for (const object of change.objects) if (object.userData.restAt) { object.position.copy(object.userData.restAt); delete object.userData.restAt; }
        settleChanges();
      }
      return true;
    };

    // ---------------------------------------------------------------- highlight: the selected place and the one under the pointer
    const highlight = new THREE.Group();
    scene.add(highlight);
    const ringGeometry = new THREE.TorusGeometry(1, .06, 4, 56);
    const selectRing = new THREE.Mesh(ringGeometry, new THREE.MeshBasicMaterial({ color: 0xffd772, transparent: true, opacity: .95, depthWrite: false }));
    const hoverRing = new THREE.Mesh(ringGeometry, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: .75, depthWrite: false }));
    for (const ring of [selectRing, hoverRing]) { ring.rotation.x = Math.PI / 2; ring.renderOrder = 5; ring.visible = false; highlight.add(ring); }
    const outlineMaterial = new THREE.MeshBasicMaterial({ color: 0xffd772, side: THREE.BackSide });
    let outline: THREE.Object3D | null = null, outlineFor = '';
    const footOf = (id: string | null) => id ? display.current.layout.footprints.find(foot => foot.id === id) ?? null : null;
    const placeRing = (ring: THREE.Mesh, id: string | null, pad: number) => {
      const foot = footOf(id);
      ring.visible = !!foot && !play;
      if (!foot) return;
      ring.position.set(foot.x, Math.max(ground(foot.x, foot.z), -.2) + .06, foot.z);
      ring.scale.setScalar(foot.r + pad);
    };
    const updateHighlight = (now: number) => {
      const chosen = display.current.selected;
      placeRing(selectRing, chosen, .45);
      placeRing(hoverRing, hovered && hovered !== chosen ? hovered : null, .3);
      (selectRing.material as THREE.MeshBasicMaterial).opacity = .7 + (display.current.reducedMotion ? .25 : Math.sin(now / 380) * .25);
      // An outline hull round the selected building: its own meshes again, a little larger, drawn from the back in gold.
      const key = (chosen ?? '') + '#' + props.id;
      if (key === outlineFor) return;
      outlineFor = key;
      if (outline) { outline.removeFromParent(); outline = null; }
      const building = chosen ? props.children.find(child => child.userData.place === chosen && child.userData.family) : null;
      if (!building) return;
      const hull = building.clone(true);
      hull.traverse(object => {
        object.layers.set(0);
        if (object instanceof THREE.Mesh) { object.material = outlineMaterial; object.castShadow = false; object.receiveShadow = false; }
        if (object instanceof THREE.Line || object instanceof THREE.Points || object instanceof THREE.Sprite) object.visible = false;
      });
      hull.scale.copy((building.userData.baseScale as THREE.Vector3 | undefined) ?? building.scale).multiply(new THREE.Vector3(1.09, 1.05, 1.09));
      if (building.userData.restAt) hull.position.copy(building.userData.restAt);
      hull.userData = {};
      outline = hull;
      highlight.add(hull);
    };

    let shownSeason = -1, shownWeather = '';
    let mood: Mood = 'day';
    const applyLook = (seasonNow: number, moodNow: Mood, weatherNow: { rain: boolean; flood: number }) => {
      environment.setSeason(seasonNow, moodNow);
      environment.setWeather({ snow: seasonNow % 4 === 3, rain: weatherNow.rain, flood: weatherNow.flood });
      const [top, bottom] = skyColors(seasonNow, moodNow);
      container.style.setProperty('--sky-top', top); container.style.setProperty('--sky-bottom', bottom);
      container.dataset.season = seasonNames[seasonNow % 4]; container.dataset.mood = moodNow;
      container.dataset.weather = [seasonNow % 4 === 3 ? 'snow' : '', weatherNow.rain ? 'rain' : '', weatherNow.flood > 0 ? 'flood' : ''].filter(Boolean).join(' ') || 'clear';
    };
    let width = 1, height = 1, dirty = true;
    const observer = new ResizeObserver(() => {
      width = Math.max(1, container.clientWidth); height = Math.max(1, container.clientHeight);
      const aspect = width / height, halfWidth = Math.max(hero ? (aspect < 1 ? 18 : 30) : 34, 19.5 * aspect);
      camera.left = -halfWidth; camera.right = halfWidth; camera.top = halfWidth / aspect; camera.bottom = -halfWidth / aspect;
      camera.updateProjectionMatrix(); renderer.setSize(width, height); dirty = true;
    });
    observer.observe(container);
    // Draw only while the map is on screen and the tab is visible.
    let onScreen = true;
    const visibility = new IntersectionObserver(entries => { onScreen = entries.some(entry => entry.isIntersecting); });
    visibility.observe(container);

    // ---------------------------------------------------------------- picking, hover card, focus
    const cursor = new THREE.Vector2(), ray = new THREE.Raycaster(), groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), hitPoint = new THREE.Vector3();
    const pick = (event: { clientX: number; clientY: number }): string | null => {
      const bounds = renderer.domElement.getBoundingClientRect();
      cursor.set((event.clientX - bounds.x) / bounds.width * 2 - 1, -(event.clientY - bounds.y) / bounds.height * 2 + 1);
      ray.setFromCamera(cursor, camera);
      const hits = ray.intersectObjects(baked ? [baked.mesh, props] : [props], true);
      for (const hit of hits) {
        if (hit.object.userData.baked && baked && hit.faceIndex != null) { const place = bakedPlace(baked, hit.faceIndex); if (place) return place; continue; }
        if (typeof hit.object.userData.place === 'string') return hit.object.userData.place;
      }
      // Between the meshes (a doorstep, a flat field): the footprint under the pointer.
      groundPlane.constant = -Math.max(ground(controls.target.x, controls.target.z), -.2);
      if (!ray.ray.intersectPlane(groundPlane, hitPoint)) return null;
      const under = display.current.layout.footprints.filter(foot => !foot.id.startsWith('field:') && Math.hypot(foot.x - hitPoint.x, foot.z - hitPoint.z) < foot.r)
        .sort((a, b) => Math.hypot(a.x - hitPoint.x, a.z - hitPoint.z) - Math.hypot(b.x - hitPoint.x, b.z - hitPoint.z))[0];
      return under?.id ?? null;
    };
    const showTip = (id: string | null, x = 0, y = 0) => {
      const card = tip.current;
      if (!card) return;
      if (!id || play) { card.hidden = true; card.style.display = 'none'; return; }
      const place = display.current.places.find(item => item.id === id);
      if (!place) { card.hidden = true; card.style.display = 'none'; return; }
      const who = display.current.occupancy.get(id);
      const owners = place.owners.map(owner => display.current.households.find(marker => marker.id === owner.id)?.name ?? display.current.villagers.find(villager => villager.id === owner.id)?.name).filter(Boolean);
      const status = place.status === 'abandoned' ? 'ruin' : place.status === 'planned' ? 'planned' : place.status === 'building' ? 'being built' : place.status === 'damaged' ? 'damaged' : null;
      const lines: [string, string][] = [];
      if (owners.length) lines.push(['Owned by', owners.slice(0, 3).join(', ') + (owners.length > 3 ? ' and ' + (owners.length - 3) + ' more' : '')]);
      const list = (names: string[]) => names.slice(0, 4).join(', ') + (names.length > 4 ? ' and ' + (names.length - 4) + ' more' : '');
      if (who?.residents.length) lines.push(['Home of', list(who.residents)]);
      if (who?.workers.length) lines.push(['Worked by', list(who.workers)]);
      if (typeof place.built === 'number' && place.status !== 'planned') lines.push(['Built', 'year ' + place.built]);
      card.replaceChildren();
      const title = document.createElement('strong'); title.textContent = place.name; card.append(title);
      const kind = document.createElement('small'); kind.textContent = kindLabel(place) + (status ? ' · ' + status : ''); card.append(kind);
      for (const [term, text] of lines) { const row = document.createElement('span'); const b = document.createElement('b'); b.textContent = term + ' '; row.append(b, text); card.append(row); }
      const hint = document.createElement('em'); hint.textContent = 'Click for its history · double-click to zoom'; card.append(hint);
      card.hidden = false; card.style.display = 'grid';
      const frame = container.getBoundingClientRect();
      const left = Math.min(Math.max(8, x - frame.x + 14), frame.width - card.offsetWidth - 8), top = Math.min(Math.max(8, y - frame.y + 16), frame.height - card.offsetHeight - 8);
      card.style.transform = 'translate(' + left + 'px,' + top + 'px)';
      card.dataset.place = id;
    };
    let startX = 0, startY = 0, hovered: string | null = null, lastHover = 0, lastTap = { at: 0, x: 0, y: 0 };
    const pointerStart = (event: PointerEvent) => { startX = event.clientX; startY = event.clientY; flight = null; };
    const pointerEnd = (event: PointerEvent) => {
      if (Math.hypot(event.clientX - startX, event.clientY - startY) > 6) return;
      const place = pick(event);
      // A double tap on a touch screen focuses the place, as a double click does.
      if (event.pointerType !== 'mouse') {
        const now = performance.now();
        if (now - lastTap.at < 320 && Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 30) { lastTap.at = 0; if (place) focusPlace(place); else commands.current.zoom(1.5); return; }
        lastTap = { at: now, x: event.clientX, y: event.clientY };
      }
      if (place) display.current.select(place);
    };
    const doubleClick = (event: MouseEvent) => {
      const place = pick(event);
      if (place) { display.current.select(place); focusPlace(place); return; }
      // Empty ground: zoom in there.
      const bounds = renderer.domElement.getBoundingClientRect();
      cursor.set((event.clientX - bounds.x) / bounds.width * 2 - 1, -(event.clientY - bounds.y) / bounds.height * 2 + 1);
      ray.setFromCamera(cursor, camera);
      groundPlane.constant = -Math.max(ground(controls.target.x, controls.target.z), -.2);
      if (ray.ray.intersectPlane(groundPlane, hitPoint)) flyTo(hitPoint.x, hitPoint.z, camera.zoom * 1.6, 500);
    };
    const setHovered = (place: string | null, event?: PointerEvent) => {
      if (place !== hovered) { hovered = place; renderer.domElement.style.cursor = place ? 'pointer' : ''; container.dataset.hovered = place ?? ''; dirty = true; }
      showTip(place, event?.clientX, event?.clientY);
    };
    const pointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse') return;
      if (event.buttons) { setHovered(null); return; }
      if (performance.now() - lastHover < 60) return;
      lastHover = performance.now();
      setHovered(pick(event), event);
    };
    const pointerLeave = () => setHovered(null);
    const menu = (event: Event) => event.preventDefault();
    renderer.domElement.addEventListener('pointerdown', pointerStart);
    renderer.domElement.addEventListener('pointerup', pointerEnd);
    renderer.domElement.addEventListener('pointermove', pointerMove);
    renderer.domElement.addEventListener('pointerleave', pointerLeave);
    renderer.domElement.addEventListener('dblclick', doubleClick);
    renderer.domElement.addEventListener('contextmenu', menu);
    controls.addEventListener('start', () => { flight = null; setHovered(null); });
    // Keys while the map has focus: arrows or WASD pan, + and - zoom, Q and E turn, F fits the settlement, N faces north.
    const keys = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      const o = offset(), a = Math.atan2(o.x, o.z), step = 5 / camera.zoom;
      // Screen up is away from the camera on the ground.
      const forward = new THREE.Vector2(-Math.sin(a), -Math.cos(a)), right = new THREE.Vector2(Math.cos(a), -Math.sin(a));
      const pan = (f: number, r: number) => flyTo(controls.target.x + (forward.x * f + right.x * r) * step, controls.target.z + (forward.y * f + right.y * r) * step, camera.zoom, 220);
      const key = event.key.toLowerCase();
      if (key === 'arrowup' || key === 'w') pan(1, 0);
      else if (key === 'arrowdown' || key === 's') pan(-1, 0);
      else if (key === 'arrowleft' || key === 'a') pan(0, -1);
      else if (key === 'arrowright' || key === 'd') pan(0, 1);
      else if (key === '+' || key === '=') commands.current.zoom(1.25);
      else if (key === '-' || key === '_') commands.current.zoom(1 / 1.25);
      else if (key === 'q') flyTo(controls.target.x, controls.target.z, camera.zoom, 300, a - Math.PI / 8);
      else if (key === 'e') flyTo(controls.target.x, controls.target.z, camera.zoom, 300, a + Math.PI / 8);
      else if (key === 'f') fitNow();
      else if (key === 'n') commands.current.north();
      else return;
      event.preventDefault();
    };
    container.addEventListener('keydown', keys);

    // ---------------------------------------------------------------- a moment on the map
    type Actor = { id: string; figure: THREE.Group; from: [number, number]; to: [number, number]; part: string; leave?: [number, number]; grow?: boolean };
    type Play = { key: string; template: MomentTemplate; effect: Effect; kind: string; started: number; length: number; focus: [number, number]; actors: Actor[];
      target: THREE.Object3D | null; ghost: THREE.Group | null; fromTarget: THREE.Vector3; fromZoom: number; frames: ReturnType<typeof momentFrames>; caption: number;
      season: number; props: Record<string, THREE.Object3D>; emitters: Emitter[]; home: [number, number]; dramatic: boolean; view: THREE.Vector3; returnTo: { x: number; z: number; zoom: number } };
    let play: Play | null = null;
    const stage = new THREE.Group();
    scene.add(stage);
    const restTarget = (target: THREE.Object3D) => {
      const base = target.userData.baseScale as THREE.Vector3 | undefined;
      if (base) target.scale.copy(base); else target.scale.set(1, 1, 1);
      target.visible = true; target.rotation.x = 0; target.position.y = target.userData.baseY ?? target.position.y;
    };
    const endMoment = () => {
      stage.children.slice().forEach(child => { child.removeFromParent(); clearGroup(child); });
      if (play?.target) restTarget(play.target);
      const wasPlaying = !!play;
      play = null;
      crowd.hidden.clear();
      environment.particles.emitters = smoke;
      mood = 'day'; shownSeason = -1; shownWeather = '';
      delete container.dataset.moment; delete container.dataset.momentStage; delete container.dataset.momentEffect; delete container.dataset.momentDramatic;
      if (wasPlaying) { momentPlace = null; rebake(); }
      dirty = true;
    };
    const startMoment = (now: number) => {
      const current = display.current.playing!;
      const moment = current.moment;
      const returnTo = play ? play.returnTo : { x: controls.target.x, z: controls.target.z, zoom: camera.zoom };
      endMoment();
      flight = null;
      const dramatic = !!current.dramatic;
      const template = momentTemplate(moment);
      const effect = momentEffect(moment, current.effect);
      // Where it happens: the place as the map draws it.
      const placeId = moment.places[0]?.id;
      const drawn = placeId ? display.current.layout.positions.get(placeId) : undefined;
      const focus: [number, number] = drawn ? [drawn[0], drawn[1]] : momentFocus(moment, display.current.villagers);
      const people = moment.people.slice(0, 10);
      const spots = momentSpots(template, people, focus);
      // A council sits in a ring around its fire.
      if (effect === 'council') people.forEach((person, n) => { const a = n / Math.max(1, people.length) * Math.PI * 2 + .4; spots.set(person.id, [focus[0] + Math.cos(a) * 2.1, focus[1] + 1.4 + Math.sin(a) * 1.5]); });
      // Nobody stands inside a building (the moment's own place included).
      for (const [id, spot] of spots) spots.set(id, pushOut(spot[0], spot[1], display.current.layout.footprints, .3));
      const here = new Set(people.map(person => person.id));
      for (const id of here) crowd.hidden.add(id);
      const villagerOf = (person: { id: string; household: string }) => display.current.villagers.find(item => item.id === person.id) ?? display.current.villagers.find(item => item.household === person.household);
      const walkerHome = (id: string) => display.current.walkers.find(item => item.id === id)?.home;
      // The one who comes of age: the subject the title names, else the first subject.
      const comingOfAge = (people.find(person => person.part === 'subject' && moment.title.includes(person.name)) ?? people.find(person => person.part === 'subject'))?.id;
      const actors: Actor[] = people.map((person, n) => {
        const villager = villagerOf(person);
        const color = villager?.color ?? '#d9cbb4';
        const own = villager ? walkerHome(villager.id) : undefined;
        const home: [number, number] = own && villager!.id === person.id ? own : own ? pushOut(own[0] + .6 * (n % 3), own[1] + .4, display.current.layout.footprints) : [focus[0] + 7 + n * .5, focus[1] + 3];
        const arriving = template === 'arrival' && person.part !== 'party';
        const from: [number, number] = arriving ? (moment.kind === 'birth' ? spots.get(person.id)! : [focus[0] + 16, focus[1] + 4 + n * .6]) : home;
        const child = (moment.kind === 'birth' && person.part === 'subject') || (effect === 'coming_of_age' && person.id === comingOfAge);
        const figure = pawn(color, child);
        figure.userData.person = person.id;
        stage.add(figure);
        const leave: [number, number] | undefined = template === 'departure' && person.part === 'subject' ? [focus[0] + 18, focus[1] + 6] : undefined;
        return { id: person.id, figure, from, to: spots.get(person.id)!, part: person.part, leave, grow: effect === 'coming_of_age' && person.id === comingOfAge };
      });
      const target = placeId ? props.children.find(child => child.userData.place === placeId && child.userData.family) ?? null : null;
      if (target) { target.userData.baseY = target.position.y; target.userData.baseScale ??= target.scale.clone(); }
      // The animated place draws as itself while the rest of the settlement stays baked.
      if (target && placeId) { momentPlace = placeId; rebake(); }
      // An abandonment plays the standing building collapsing into the ruin the map now shows.
      let ghost: THREE.Group | null = null;
      if (effect === 'collapse' && target && placeId) {
        const style = display.current.styles.get(placeId);
        if (style) { ghost = styledModel(style, .3); ghost.position.copy(target.position); ghost.rotation.copy(target.rotation); ghost.traverse(object => { if (object instanceof THREE.Mesh) object.castShadow = true; }); stage.add(ghost); target.visible = false; }
      } else if (effect === 'collapse' && moment.places[0]) {
        // A plan given up before it stood is not on the map: its half-raised site is what falls.
        const where = moment.places[0];
        ghost = siteModel(buildingStyle({ archetype: where.archetype, capacity: 3, name: where.name }), .7);
        ghost.position.set(focus[0], Math.max(ground(focus[0], focus[1]), -.2), focus[1]);
        stage.add(ghost);
      }
      const reduced = display.current.reducedMotion;
      const length = (momentDuration(template, moment.lines.length, moment.durationMs) + 1.4) * 1000 * (dramatic ? 1.5 : 1);
      const started = reduced ? now - 1e9 : now;
      // The milestone's own props and particles (more of them, and bigger, for a highlight).
      const more = dramatic ? 1.8 : 1;
      const subject = people.find(person => person.part === 'subject' || person.part === 'heir') ?? people[0];
      const subjectVillager = subject ? villagerOf(subject) : undefined;
      const home: [number, number] = subjectVillager ? walkerHome(subjectVillager.id) ?? [subjectVillager.x, subjectVillager.z] : focus;
      const extra: Record<string, THREE.Object3D> = {};
      const fy = (x: number, z: number) => Math.max(landHeight(x, z), -.2);
      const emitters: Emitter[] = [...smoke];
      const actAt = started + length * .3;
      if (effect === 'lantern') { extra.lantern = lanternModel(); extra.lantern.position.set(home[0], fy(home[0], home[1]) + .9, home[1]); if (dramatic) extra.lantern.scale.setScalar(1.4); }
      if (effect === 'banner') {
        const outgoing = actors.find(actor => actor.part === 'outgoing');
        extra.banner = bannerModel(subjectVillager?.color ?? '#c9a24a');
        extra.banner.scale.setScalar(1.7 * (dramatic ? 1.3 : 1));
        const from = outgoing?.to ?? [focus[0] - 1.2, focus[1] + 1.6];
        extra.banner.position.set(from[0], fy(from[0], from[1]), from[1]);
      }
      if (effect === 'council') { extra.fire = fireModel(); extra.fire.position.set(focus[0], fy(focus[0], focus[1] + 1.4), focus[1] + 1.4); emitters.push({ kind: 'smoke', x: focus[0], y: fy(focus[0], focus[1] + 1.4) + .8, z: focus[1] + 1.4, count: Math.round(8 * more) }); }
      if (effect === 'glow' || effect === 'invention' || effect === 'birth' || effect === 'coming_of_age') {
        const at = focus;
        extra.dome = glowDome(effect === 'birth' ? 0xffd7e6 : effect === 'coming_of_age' ? 0xd8f0ff : 0xffe2a0);
        extra.dome.position.set(at[0], fy(at[0], at[1]), at[1]);
        if (dramatic) extra.dome.scale.setScalar(1.5);
        emitters.push({ kind: effect === 'birth' || effect === 'coming_of_age' ? 'glow' : 'spark', x: at[0], y: fy(at[0], at[1]) + .8, z: at[1], start: actAt, life: length * .5 / 1000, count: Math.round(40 * more) });
      }
      if (effect === 'rise' || effect === 'invention' || effect === 'repair') emitters.push({ kind: 'dust', x: focus[0], y: fy(focus[0], focus[1]) + .2, z: focus[1], start: actAt, life: 1.6, count: Math.round(36 * more), strength: dramatic ? 1.3 : 1 });
      if (effect === 'collapse') emitters.push({ kind: 'dust', x: focus[0], y: fy(focus[0], focus[1]) + .3, z: focus[1], start: started + length * .4, life: 2.2, count: Math.round(60 * more), strength: 1.2 * (dramatic ? 1.3 : 1) });
      for (const object of Object.values(extra)) stage.add(object);
      environment.particles.emitters = emitters;
      play = { key: moment.id + '#' + current.run, template, effect, kind: moment.kind, started, length, focus, actors, target, ghost,
        fromTarget: controls.target.clone(), fromZoom: camera.zoom, frames: momentFrames(moment), caption: -1, season: moment.season, props: extra, emitters, home,
        dramatic, view: offset(), returnTo };
      mood = effectMood(effect);
      shownSeason = -1;
      container.dataset.moment = moment.id;
      container.dataset.momentTemplate = template;
      container.dataset.momentEffect = effect;
      container.dataset.momentPawns = String(actors.length);
      if (dramatic) container.dataset.momentDramatic = 'true';
      showTip(null);
      if (progress.current) { progress.current.style.animation = 'none'; void progress.current.offsetWidth; progress.current.style.animation = ''; progress.current.style.animationDuration = (reduced ? 0 : length) + 'ms'; }
    };
    const animate = (now: number) => {
      if (!play) return;
      const t = Math.min(1, (now - play.started) / play.length);
      // The camera glides to the place and zooms in (a highlight flies in over longer, slowing as it arrives, and comes closer).
      const glide = play.dramatic ? easeOut(Math.min(1, t / .35)) : ease(Math.min(1, t / .2));
      const [fx, fz] = play.focus, fy = Math.max(ground(fx, fz), -.2);
      controls.target.set(play.fromTarget.x + (fx - play.fromTarget.x) * glide, play.fromTarget.y + (fy - play.fromTarget.y) * glide, play.fromTarget.z + (fz - play.fromTarget.z) * glide);
      camera.position.copy(controls.target).add(play.view);
      const close = play.dramatic ? (hero ? 2.6 : 3) : (hero ? 1.9 : 2.3);
      camera.zoom = play.fromZoom + (Math.max(play.fromZoom, close) - play.fromZoom) * glide; camera.updateProjectionMatrix();
      const { stage: part, local } = momentPhase(t);
      container.dataset.momentStage = part;
      const walk = part === 'gather' ? ease(local) : 1;
      const shake = play.dramatic ? 1.8 : 1;
      for (const [n, actor] of play.actors.entries()) {
        let [x, z] = [actor.from[0] + (actor.to[0] - actor.from[0]) * walk, actor.from[1] + (actor.to[1] - actor.from[1]) * walk];
        let lift = 0, scale = 1;
        if (part === 'gather') lift = Math.abs(Math.sin(local * Math.PI * 6 + n)) * .12;
        else if (part === 'act') {
          if (play.template === 'teaching') lift = actor.part === 'speaker' ? Math.abs(Math.sin(local * Math.PI * 5)) * .35 : Math.abs(Math.sin(local * Math.PI * 2 + n)) * .08;
          else if (play.template === 'dispute' && play.effect !== 'council') { const side = n % 2 ? 1 : -1; x += side * Math.sin(local * Math.PI * 6) * .25; lift = Math.abs(Math.sin(local * Math.PI * 6)) * .2; }
          else if (play.template === 'build' || play.template === 'repair' || play.template === 'invention') lift = Math.abs(Math.sin(local * Math.PI * 8 + n)) * .18;
          else if (play.template === 'succession') { if (actor.part === 'heir') lift = local > .7 ? Math.abs(Math.sin(local * Math.PI * 4)) * .3 : 0; }
          else if (play.template === 'gathering' || play.template === 'ceremony' || play.effect === 'council') lift = Math.abs(Math.sin(local * Math.PI * 3 + n * .7)) * .12;
          else if (play.template === 'arrival' && play.kind === 'birth' && actor.part === 'subject') scale = Math.min(1, local * 2);
        }
        if (actor.grow) scale = part === 'gather' ? 1 : part === 'act' ? 1 + ease(local) * .56 : 1.56;
        if (actor.leave && part !== 'gather') {
          const away = part === 'act' ? ease(local) : 1;
          x = actor.to[0] + (actor.leave[0] - actor.to[0]) * away; z = actor.to[1] + (actor.leave[1] - actor.to[1]) * away;
          if (play.kind === 'death') { scale = 1 - away * .9; x = actor.to[0]; z = actor.to[1]; }
        }
        if (play.template === 'arrival' && play.kind === 'birth' && actor.part === 'subject' && part === 'gather') scale = 0;
        actor.figure.position.set(x, Math.max(ground(x, z), -.2) + lift, z);
        actor.figure.scale.setScalar(Math.max(.001, scale * (hero ? 1.3 : 1)));
        const look = part === 'gather' ? [actor.to[0] - actor.from[0], actor.to[1] - actor.from[1]] : [fx - x, fz - z];
        if (Math.hypot(look[0], look[1]) > .01) actor.figure.rotation.y = Math.atan2(look[0], look[1]);
      }
      // The place itself: rises, is mended, shakes, floods or crumbles (from its own resting scale).
      if (play.target && !play.ghost) {
        const base = (play.target.userData.baseScale as THREE.Vector3 | undefined) ?? new THREE.Vector3(1, 1, 1);
        if (play.effect === 'rise' || play.effect === 'invention') play.target.scale.set(base.x, base.y * (part === 'gather' ? .04 : part === 'act' ? .04 + .96 * ease(Math.min(1, local * 1.25)) : 1), base.z);
        else if (play.effect === 'repair') play.target.scale.copy(base).multiplyScalar(part === 'act' ? 1 + Math.sin(local * Math.PI * 4) * .05 * shake : 1);
        else if (play.effect === 'shake' || play.effect === 'storm') play.target.rotation.x = part === 'act' ? Math.sin(local * Math.PI * 14) * .06 * shake : 0;
      }
      if (play.ghost) {
        const fall = part === 'gather' ? 0 : part === 'act' ? ease(Math.min(1, local * 1.3)) : 1;
        play.ghost.scale.y = Math.max(.05, 1 - fall * .95); play.ghost.rotation.z = fall * .35 * (play.dramatic ? 1.3 : 1); play.ghost.position.y = (play.target?.userData.baseY ?? play.ghost.position.y) - fall * .1;
        play.ghost.visible = fall < 1 || !play.target;
        if (play.target) play.target.visible = fall >= 1;
      }
      // Milestone props.
      const { lantern, banner, fire, dome } = play.props;
      if (lantern) {
        const rise = part === 'gather' ? 0 : part === 'act' ? ease(local) : 1;
        const [hx, hz] = play.home;
        lantern.position.set(hx + rise * 2.2 + Math.sin(rise * 7) * .3, Math.max(ground(hx, hz), -.2) + .9 + rise * 9, hz - rise * 1.4);
        const fade = part === 'settle' ? 1 - local : 1;
        lantern.scale.setScalar(Math.max(.001, (part === 'gather' ? ease(local) : 1) * fade * (play.dramatic ? 1.4 : 1)));
      }
      if (banner) {
        const outgoing = play.actors.find(actor => actor.part === 'outgoing'), heir = play.actors.find(actor => actor.part === 'heir');
        const from = outgoing?.figure.position ?? banner.position, to = heir?.figure.position ?? banner.position;
        const pass = part === 'gather' ? 0 : part === 'act' ? ease(Math.max(0, (local - .2) / .7)) : 1;
        banner.position.set(from.x + (to.x - from.x) * pass + .35, Math.max(from.y, to.y) + Math.sin(pass * Math.PI) * .9 + (part === 'settle' ? local * .3 : 0), from.z + (to.z - from.z) * pass);
        const cloth = banner.userData.cloth as THREE.Mesh;
        cloth.rotation.y = Math.sin(now / 260) * .18;
      }
      if (fire) {
        const flame = fire.children.find(child => child.userData.flame);
        if (flame) { flame.scale.set(1 + Math.sin(now / 90) * .1, 1 + Math.sin(now / 70) * .22, 1 + Math.cos(now / 110) * .1); }
        fire.scale.setScalar((part === 'gather' ? Math.max(.001, local) : 1) * (play.dramatic ? 1.35 : 1));
      }
      if (dome) {
        const glow = part === 'gather' ? local * .3 : part === 'act' ? .3 + Math.sin(local * Math.PI) * .7 : .3 * (1 - local);
        ((dome.userData.halo as THREE.Sprite).material as THREE.SpriteMaterial).opacity = Math.min(1, glow * (play.dramatic ? 1.25 : 1));
        const ring = dome.userData.ring as THREE.Mesh;
        (ring.material as THREE.MeshBasicMaterial).opacity = part === 'act' ? (1 - local) * .8 : 0;
        ring.scale.setScalar(.4 + (part === 'act' ? local : 0) * (play.dramatic ? 2.4 : 1.6));
      }
      // Weather that belongs to the moment.
      if (play.effect === 'flood') {
        const rise = part === 'gather' ? local * .4 : part === 'act' ? (local < .5 ? .4 + local * 1.2 : 1 - (local - .5) * 1.2) : .4 - local * .4;
        environment.setWeather({ snow: play.season % 4 === 3, rain: true, flood: Math.max(0, rise * (play.dramatic ? 1.2 : 1)) });
      }
      // Caption in the card (never over the people): the opening, each recorded line, then the result.
      const frame = momentCaption(play.frames, t);
      const index = play.frames.indexOf(frame);
      if (index !== play.caption && caption.current && speaker.current) {
        play.caption = index;
        speaker.current.textContent = frame.line ? frame.speaker ?? '' : '';
        caption.current.lastChild!.textContent = frame.line ? ' “' + frame.line + '”' : frame.caption;
        container.dataset.momentCaption = String(index);
      }
    };

    const lastCamera = new THREE.Matrix4(), lastProjection = new THREE.Matrix4(), projected = new THREE.Vector3();
    let frame = 0, lastKey = '', lastDraw = 0, ready = false;
    const intro = !display.current.reducedMotion && hero ? performance.now() : 0, introZoom = camera.zoom;
    if (intro) { camera.zoom = introZoom * .82; camera.updateProjectionMatrix(); }
    environment.particles.emitters = smoke;
    let compassAngle = NaN;
    const render = (now: number) => {
      frame = requestAnimationFrame(render);
      const motion = !display.current.reducedMotion;
      const wanted = display.current.playing;
      const key = wanted ? wanted.moment.id + '#' + wanted.run : '';
      if (display.current.selected !== shownSelected) { shownSelected = display.current.selected; dirty = true; }
      if (display.current.places !== shown || display.current.walkers !== shownWalkers || display.current.diff !== shownDiff || display.current.styles !== shownStyles) {
        const placesChanged = display.current.places !== shown || display.current.diff !== shownDiff || display.current.styles !== shownStyles;
        shown = display.current.places; shownWalkers = display.current.walkers; shownDiff = display.current.diff; shownStyles = display.current.styles;
        if (placesChanged) {
          const replay = !!play;
          if (play) endMoment();
          rebuild(); dirty = true;
          if (!fitted && shown.length) { fitted = true; fit(shown); controls.update(); controls.saveState(); }
          // The year changed under a playing moment (it opened at its own year): start it again on the new snapshot.
          if (replay || key) lastKey = '';
        } else crowd.set(display.current.walkers, display.current.layout.footprints);
      }
      if (key !== lastKey) {
        lastKey = key;
        if (wanted) startMoment(now);
        else if (play) { const back = play.returnTo; endMoment(); flyTo(back.x, back.z, back.zoom, 700); }
      }
      // Season, mood and weather: the moment's own while one plays, else the map's.
      const seasonNow = play ? play.season : display.current.season;
      const weatherNow = { rain: !!display.current.weather?.rain || (play?.effect === 'storm'), flood: play?.effect === 'flood' ? environment.weather.flood : display.current.weather?.flood ? .35 : 0 };
      const look = seasonNow + '|' + mood + '|' + weatherNow.rain + '|' + (play?.effect === 'flood' ? 'f' : weatherNow.flood);
      if (seasonNow !== shownSeason || look !== shownWeather) { shownSeason = seasonNow; shownWeather = look; applyLook(seasonNow, play ? mood : 'day', weatherNow); dirty = true; }
      if (intro && now - intro < 1600 && !flight) { const k = ease(Math.min(1, (now - intro) / 1600)); camera.zoom = introZoom * (.82 + .18 * k); camera.updateProjectionMatrix(); }
      if (play) { animate(now); dirty = true; }
      else if (flight) { fly(now); dirty = true; }
      if (stepChanges(now)) dirty = true;
      // Animated scene (water, smoke, walkers, weather) at up to 60 frames a second (30 on low quality), only when visible.
      const interval = quality === 'high' ? 15 : 32;
      const animated = motion && onScreen && !document.hidden;
      const tick = animated && now - lastDraw >= interval;
      controls.update(); clampTarget(); camera.updateMatrixWorld();
      const moved = !lastCamera.equals(camera.matrixWorld) || !lastProjection.equals(camera.projectionMatrix);
      // The hover card names what is under a still pointer: a moving view clears it until the pointer moves again.
      if (moved && hovered && ready) setHovered(null);
      if (!(dirty || moved || tick) || (!onScreen && ready)) return;
      // Labels are placed again only when the camera or the data changed (an animation tick only redraws the scene).
      const relabel = dirty || moved || !!play;
      dirty = false; lastDraw = now;
      lastCamera.copy(camera.matrixWorld); lastProjection.copy(camera.projectionMatrix);
      const pixelsPerUnit = camera.zoom * height / (camera.top - camera.bottom) * pixelRatio;
      environment.update(now, motion, pixelsPerUnit);
      crowd.update(now, motion);
      props.traverse(object => { if (object.userData.spin) { object.rotation.y = motion ? now / 700 : 0; object.position.y = 2.6 + (motion ? Math.sin(now / 500) * .12 : 0); } });
      updateHighlight(now);
      if (relabel) placeLabels();
      const a = azimuth();
      if (compass.current && Math.abs(a - compassAngle) > .002) { compassAngle = a; compass.current.style.setProperty('--turn', (a - homeAzimuth) + 'rad'); compass.current.dataset.turned = String(Math.abs(Math.atan2(Math.sin(a - homeAzimuth), Math.cos(a - homeAzimuth))) > .05); }
      container.dataset.zoom = camera.zoom.toFixed(2);
      renderer.render(scene, camera);
      if (!ready) { ready = true; container.dataset.ready = 'true'; container.dataset.drawCalls = String(countDrawn()); display.current.onReady?.(); }
    };
    const placeLabels = () => {
      // Household labels first, then places in priority order; one that would overlap a label already placed is hidden.
      const place = (id: string, button: HTMLElement, x: number, z: number, lift: number) => {
        projected.set(x, Math.max(ground(x, z), -.2) + lift, z).project(camera);
        const left = (projected.x + 1) * width / 2, top = (1 - projected.y) * height / 2;
        button.style.left = left + 'px'; button.style.top = top + 'px';
        const w = button.offsetWidth, h = button.offsetHeight;
        return { id, button, inView: Math.abs(projected.x) < .95 && Math.abs(projected.y) < .93, x: left - w / 2, y: top - h * 1.2, w, h };
      };
      const houseBoxes = play ? [] : display.current.households.flatMap(marker => {
        const tag = houseLabels.current.get(marker.id);
        return tag ? [place('house:' + marker.id, tag, marker.x, marker.z, 3.2)] : [];
      });
      for (const marker of display.current.households) { const tag = houseLabels.current.get(marker.id); if (tag && play) tag.style.visibility = 'hidden'; }
      const key2 = display.current.labelsShown === 'key';
      // The pointer's place is named by the hover card, so hovering never reshuffles which labels show.
      const keyPlace = (id: string) => id === display.current.selected || (display.current.styles.get(id)?.invented && display.current.firsts.has(id));
      const boxes = [...houseBoxes, ...labelOrder(shown, display.current.selected).flatMap(item => {
        const button = labels.current.get(item.id);
        if (!button) return [];
        if (key2 && !keyPlace(item.id)) { button.style.visibility = 'hidden'; button.dataset.overlapped = 'false'; return []; }
        const at = display.current.layout.positions.get(item.id) ?? item.position;
        return [place(item.id, button, at[0], at[1], 1.8)];
      })];
      // While a moment plays, only its own places keep their labels; the people in it are named over their heads.
      const focusPlaces = play ? new Set(display.current.playing?.moment.places.map(item => item.id) ?? []) : null;
      // Overlays on the map (the run page's title card, the season switch, the caption) hold their space: no label under them.
      const frame = container.getBoundingClientRect();
      const occluders = [...container.querySelectorAll<HTMLElement>('[data-occludes]')].map((element, n) => {
        const box = element.getBoundingClientRect();
        return { id: 'occluder:' + n, inView: true, x: box.x - frame.x, y: box.y - frame.y, w: box.width, h: box.height };
      });
      const visible = visibleLabels([...occluders, ...(focusPlaces ? boxes.filter(box => focusPlaces.has(box.id)) : boxes)]);
      for (const [id, tag] of pawnTags.current) {
        const actor = play?.actors.find(item => item.id === id);
        if (!actor || !actor.figure.visible || actor.figure.scale.x < .3) { tag.style.visibility = 'hidden'; continue; }
        projected.copy(actor.figure.position).setY(actor.figure.position.y + 1.4).project(camera);
        tag.style.left = (projected.x + 1) * width / 2 + 'px'; tag.style.top = (1 - projected.y) * height / 2 + 'px';
        tag.style.visibility = Math.abs(projected.x) < .97 && Math.abs(projected.y) < .95 ? 'visible' : 'hidden';
      }
      for (const box of boxes) {
        box.button.style.visibility = visible.has(box.id) ? 'visible' : 'hidden';
        box.button.dataset.overlapped = String(box.inView && !visible.has(box.id));
      }
    };
    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame); observer.disconnect(); visibility.disconnect(); controls.dispose();
      container.removeEventListener('keydown', keys);
      endMoment(); clearGroup(stage); clearGroup(props); clearGroup(leaving);
      if (outline) outline.removeFromParent();
      ringGeometry.dispose(); outlineMaterial.dispose(); (selectRing.material as THREE.Material).dispose(); (hoverRing.material as THREE.Material).dispose();
      if (baked) { baked.mesh.geometry.dispose(); (baked.mesh.material as THREE.Material).dispose(); }
      environment.dispose(); crowd.dispose(); renderer.dispose(); renderer.domElement.remove();
    };
  }, []);
  const moment = playing?.moment;
  const colorOf = (person: { id: string; household: string }) => villagers.find(item => item.id === person.id)?.color ?? villagers.find(item => item.household === person.household)?.color ?? '#d9cbb4';
  const card = moment && <div className="map-moment" data-occludes="" role="status" aria-label="Moment on the map" data-moment={moment.id} data-effect={momentEffect(moment, playing?.effect)}>
    <div className="map-moment-head"><span className="moment-kind">{playing?.label ?? momentLabel(moment)}</span><strong>{prose(moment.title)}</strong>
      <small>Year {moment.year} · {seasonNames[moment.season % 4]}{moment.places[0] ? ' · ' + moment.places[0].name : ''}</small>
      <span className="map-moment-actions">{replayMoment && <button type="button" className="text-button" onClick={replayMoment}><RotateCcw size={12}/> Replay</button>}
        {closeMoment && <button type="button" className="icon-button ghost" aria-label="Stop the moment" onClick={closeMoment}><X size={14}/></button>}</span></div>
    <p className="map-moment-caption" ref={caption}><strong ref={speaker}/><span>{momentFrames(moment)[0].caption}</span></p>
    <p className="map-moment-people">{moment.people.slice(0, 10).map(person => <span key={person.id + person.part} data-part={person.part}
      style={{ '--household': colorOf(person) } as React.CSSProperties}><i/>{person.name}<small>{person.part}</small></span>)}</p>
    <span className="map-moment-progress" aria-hidden="true"><span ref={progress} key={moment.id + '#' + playing?.run}/></span>
  </div>;
  const legend = <span className="map-legend kind-legend">{kinds.map(kind => <span key={kind.name} data-invented={kind.invented}><i style={{ background: toHex(kind.roof) }}/>{kind.invented ? '✦ ' : ''}{kind.name} {kind.standing}{kind.ruined ? ' (+' + kind.ruined + ' ruined)' : ''}</span>)}
    {!hero && <span><i className="legend-rule"/> rule</span>}{diff && <><span><i className="legend-new"/> new</span><span><i className="legend-damaged"/> damaged</span><span><i className="legend-abandoned"/> abandoned</span></>}</span>;
  return <section className={'panel terrain-panel chronicle-map' + (hero ? ' map-hero' : '')} aria-label="Settlement map">
    {!hero && <div className="panel-heading"><div className="panel-title"><MapIcon size={17}/><div><h2>Settlement map</h2><p>{subtitle}</p></div></div>
      {changes && <p className="map-changes" data-since={changes.since}>Since year {changes.since}: <strong>+{changes.built}</strong> built · <strong>{changes.ruined}</strong> fell to ruin · <strong>{changes.born}</strong> born · <strong>{changes.died}</strong> died</p>}</div>}
    <p className="sr-only">{'Settlement ' + (subtitle || '') + ': ' + places.filter(standing).length + ' places standing, ' + places.filter(place => place.status === 'abandoned').length + ' ruins, ' + villagers.length + ' people in ' + households.length + ' households.'}</p>
    <div ref={mount} className="terrain-body" tabIndex={0} aria-label="Settlement map: drag to move, scroll or pinch to zoom, right-drag or two fingers to turn. Keys: arrows or W A S D move, + and - zoom, Q and E turn, F fits the settlement.">
      {placedHouseholds.map(marker => <span key={marker.id} className="map-household" data-household={marker.id} style={{ '--household': marker.color } as React.CSSProperties}
        ref={element => { if (element) houseLabels.current.set(marker.id, element); else houseLabels.current.delete(marker.id); }}>
        <i/>{marker.name} · {marker.living}</span>)}
      {places.map(place => {
        const style = styles.get(place.id)!;
        const invention = style.invented && firsts.has(place.id);
        return <button type="button" className="map-label" key={place.id} data-place={place.id} aria-pressed={place.id === selected}
          ref={element => { if (element) labels.current.set(place.id, element); else labels.current.delete(place.id); }}
          data-closed={place.status === 'damaged' || place.status === 'abandoned'} data-diff={diff?.get(place.id)} data-ruled={!!place.access}
          data-family={place.archetype} data-kind={place.kind?.id} data-stalled={!!place.stalled} data-invention={invention} data-ruin={place.status === 'abandoned'}
          data-founding={!!place.founding} style={{ '--kind': toHex(style.roof) } as React.CSSProperties}
          title={'History of ' + place.name + ' (' + (place.kind ? place.kind.name + ', ' : '') + label(place.archetype) + (place.status === 'abandoned' ? ', ruin' : '') + ')' + (invention ? ' · a new kind of place, first built year ' + place.built : '') + (place.founding ? ' · a founding condition, not built by a decision' : '') + (place.stalled ? ' · stalled: ' + place.stalled.reason : '')}
          onClick={() => select(place.id)}>{invention && <span className="invention-badge" aria-label="new kind">✦ new · </span>}{place.access && <span aria-label="rule-governed">⚑ </span>}{place.stalled && <span aria-label="stalled site">⏸ </span>}{place.name}</button>;
      })}
      {moment?.people.slice(0, 10).map(person => <span key={person.id} className="map-pawn-tag" data-person={person.id}
        style={{ '--household': colorOf(person) } as React.CSSProperties}
        ref={element => { if (element) pawnTags.current.set(person.id, element); else pawnTags.current.delete(person.id); }}>{person.name}</span>)}
      <div ref={tip} className="map-tip" role="tooltip" hidden style={{ ...tipStyle, display: 'none' }}/>
      {help && <div className="map-help" style={{ ...helpStyle, right: help.right, bottom: help.bottom }}><strong>Looking around</strong>
        <span>Drag to move · scroll or pinch to zoom</span><span>Right-drag or two fingers to turn</span><span>Double-click a building to zoom to it</span>
        <span>Keys: arrows/WASD move · +/− zoom · Q/E turn · F fit</span></div>}
      <div className="map-controls" data-occludes="" ref={controlsBox} onMouseEnter={showHelp} onMouseLeave={() => setHelp(null)}>
        <button type="button" title="Zoom in (+)" aria-label="Zoom in" onClick={() => commands.current.zoom(1.25)}><Plus size={15}/></button>
        <button type="button" title="Zoom out (−)" aria-label="Zoom out" onClick={() => commands.current.zoom(1 / 1.25)}><Minus size={15}/></button>
        <button type="button" title="Fit the whole settlement (F)" aria-label="Fit settlement" onClick={() => commands.current.fit()}><Maximize2 size={14}/></button>
        <button type="button" ref={compass} title="Face north again (N)" aria-label="Face north" className="map-compass" onClick={() => commands.current.north()}
>
          <Navigation2 size={14} style={{ transform: 'rotate(calc(var(--turn, 0rad) * -1))', transition: 'transform .1s linear' }}/></button>
      </div>
      {hero && children}
      {hero && card}
    </div>
    {!hero && card}
    {!hero && <div className="panel-footer map-key"><span>{places.filter(place => place.status !== 'abandoned').length} standing · {places.filter(place => place.status === 'abandoned').length} ruins{unbuilt > 0 ? ' (+' + unbuilt + ' plans never built)' : ''} · {villagers.length} people in {households.length} households{places.some(place => place.stalled) ? ' · ' + places.filter(place => place.stalled).length + ' stalled' : ''}</span>
      {legend}</div>}
    {hero && <details className="map-legend-drawer"><summary>Legend</summary>{legend}</details>}
  </section>;
}
/** Pairs of drawn footprints that intersect (0 once the layout has settled them). */
export const overlapCount = (layout: Layout) => {
  const solid = layout.footprints;
  let count = 0;
  for (let i = 0; i < solid.length; i++) for (let j = i + 1; j < solid.length; j++) if (Math.hypot(solid[i].x - solid[j].x, solid[i].z - solid[j].z) < solid[i].r + solid[j].r - .01) count++;
  return count;
};
// The hover card and help are styled inline: the page stylesheets belong to the layout.
const tipStyle: React.CSSProperties = { position: 'absolute', left: 0, top: 0, zIndex: 6, pointerEvents: 'none', display: 'grid', gap: 2, maxWidth: 260, padding: '8px 10px',
  borderRadius: 10, background: 'rgb(24 28 26 / .88)', color: '#f3efe6', font: '12px/1.35 system-ui, sans-serif', boxShadow: '0 6px 20px rgb(0 0 0 / .25)', backdropFilter: 'blur(8px)' };
const helpStyle: React.CSSProperties = { position: 'absolute', zIndex: 6, display: 'grid', gap: 2, padding: '8px 10px', borderRadius: 10,
  background: 'rgb(24 28 26 / .88)', color: '#f3efe6', font: '12px/1.4 system-ui, sans-serif', pointerEvents: 'none' };
