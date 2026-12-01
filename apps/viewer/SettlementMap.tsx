import { Crosshair, Map as MapIcon, Minus, Plus, RotateCcw, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { World } from '../../packages/contracts/index.ts';
import type { MomentView, PlaceView } from './api.ts';
import type { BuildingStyle, DiffKind, HouseholdMarker, MomentTemplate, Villager } from './play.ts';
import { buildingStyle, firstOfKinds, hashText, kindLabel, labelOrder, momentCaption, momentDuration, momentFocus, momentFrames, momentLabel, momentPhase,
  momentSpots, momentTemplate, seasonNames, visibleLabels } from './play.ts';
import { placeStyles, settlementProps } from './props3d.ts';
import { CanvasTerrain } from './CanvasTerrain.ts';
import { label, prose } from './display.ts';
import { siteModel, clearGroup, ground, pawn, styledModel } from './terrain.ts';
import type { Emitter, Mood, Quality, Walker } from './scene3d.ts';
import { bake, bakedPlace, bannerModel, Crowd, Environment, fireModel, glowDome, landHeight, lanternModel, skyColors } from './scene3d.ts';
import type { Baked } from './scene3d.ts';
import type { Effect } from './milestones.ts';
import { effectMood, momentEffect } from './milestones.ts';

export type MapPlace = PlaceView;
/** What changed since the comparison year, for the map's header ("since year 25: 10 built · 2 fell to ruin · 26 born"). */
export type MapChanges = { since: number; built: number; ruined: number; born: number; died: number };
/** A moment to play on the map, a counter that replays it, and (from a milestone) how it should play. */
export type MapMoment = { moment: MomentView; run: number; effect?: Effect | null; label?: string };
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

/** Where each adult works: the nearest standing workplace their household owns, else the nearest one in the settlement. */
export function walkersFor(villagers: Villager[], places: MapPlace[]): Walker[] {
  const work = places.filter(place => standing(place) && place.archetype !== 'dwelling' && place.archetype !== 'path' && place.archetype !== 'wall');
  return villagers.map(villager => {
    const near = (list: MapPlace[]) => list.map(place => ({ place, d: Math.hypot(place.position[0] - villager.x, place.position[1] - villager.z) })).sort((a, b) => a.d - b.d)[0];
    const own = near(work.filter(place => place.owners.some(owner => owner.id === villager.household)));
    const any = near(work);
    const target = own && own.d < 22 ? own.place : any && any.d < 14 ? any.place : null;
    return { id: villager.id, color: villager.color, child: villager.child, elder: villager.elder, home: [villager.x, villager.z] as [number, number],
      work: target ? target.position : null, seed: hashText(villager.id) / 4294967296 };
  });
}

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
  /** Which labels show: every place (`all`), or households, the selected and hovered place and inventions (`key`). */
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
  const walkers = useMemo(() => walkersFor(villagers, places), [villagers, places]);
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
  const display = useRef({ places, villagers, walkers, households, diff, year, select, selected, styles, firsts, playing, reducedMotion, season, weather, labelsShown, onReady });
  display.current = { places, villagers, walkers, households, diff, year, select, selected, styles, firsts, playing, reducedMotion, season, weather, labelsShown, onReady };
  const commands = useRef({ zoom: (_direction: number) => {}, reset: () => {} });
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
    container.prepend(renderer.domElement);
    container.dataset.renderer = webgl ? 'webgl' : 'canvas';
    container.dataset.quality = quality;
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-32, 32, 18, -18, .1, 400);
    const offset = new THREE.Vector3(29, 55.5, 59.5);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(4, -.5, -2);
    camera.position.copy(controls.target).add(offset);
    controls.enableRotate = false; controls.enableDamping = true; controls.minZoom = .7; controls.maxZoom = 4;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.touches = { ONE: THREE.TOUCH.PAN, TWO: THREE.TOUCH.DOLLY_PAN };
    // Frame the settlement itself (where places stand), not the empty corner of the tile.
    const fit = (list: MapPlace[]) => {
      const shown = list.filter(place => place.status !== 'planned');
      if (!shown.length) return;
      const xs = shown.map(place => place.position[0]), zs = shown.map(place => place.position[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
      const extent = Math.max(Math.max(...xs) - Math.min(...xs), (Math.max(...zs) - Math.min(...zs)) * 1.4);
      controls.target.set(cx, Math.max(ground(cx, cz), -.2), cz);
      camera.position.copy(controls.target).add(offset);
      camera.zoom = Math.max(1, Math.min(2.1, 58 / (extent + 14))) * (hero ? 1.05 : 1); camera.updateProjectionMatrix();
    };
    fit(display.current.places);
    controls.update(); controls.saveState();
    let fitted = display.current.places.length > 0;
    commands.current = {
      zoom: direction => { camera.zoom = Math.max(.7, Math.min(4, camera.zoom * direction)); camera.updateProjectionMatrix(); },
      reset: () => controls.reset(),
    };

    const environment = new Environment(quality);
    if (!webgl) environment.group.traverse(object => { if (object instanceof THREE.InstancedMesh || object instanceof THREE.Points || object instanceof THREE.LineSegments || object instanceof THREE.Sprite) object.visible = false; });
    const crowd = new Crowd();
    scene.add(environment.group, crowd.group);
    let baked: Baked | null = null;
    let smoke: Emitter[] = [];
    const build = () => {
      const { places: shownPlaces, households: shownHouseholds, diff: shownDiff, year: shownYear, styles: shownStyles, firsts: shownFirsts } = display.current;
      const built = settlementProps(shownPlaces, { year: shownYear ?? 0, households: shownHouseholds, styles: shownStyles, diff: shownDiff, quality });
      const group = built.group, paths = built.paths, plots = built.plots, cleared = built.cleared;
      smoke = built.smoke;
      const felled = environment.setCleared(cleared);
      crowd.set(display.current.walkers);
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
      return group;
    };
    const rebake = (exclude: string | null = null) => {
      if (baked) { baked.mesh.removeFromParent(); baked.mesh.geometry.dispose(); (baked.mesh.material as THREE.Material).dispose(); baked = null; }
      if (!webgl) return; // The canvas fallback draws the source meshes as they are.
      baked = bake(props, exclude).baked;
      if (baked) scene.add(baked.mesh);
      container.dataset.drawCalls = String(countDrawn());
    };
    const countDrawn = () => { let n = 0; scene.traverseVisible(object => { if ((object instanceof THREE.Mesh || object instanceof THREE.Points || object instanceof THREE.Line) && object.layers.test(camera.layers)) n++; }); return n; };
    let shownSelected = display.current.selected;
    let shown = display.current.places, shownWalkers = display.current.walkers, shownDiff = display.current.diff, shownStyles = display.current.styles, props = build();
    scene.add(props);
    rebake();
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
    const cursor = new THREE.Vector2(), ray = new THREE.Raycaster();
    const pick = (event: PointerEvent): string | null => {
      const bounds = renderer.domElement.getBoundingClientRect();
      cursor.set((event.clientX - bounds.x) / bounds.width * 2 - 1, -(event.clientY - bounds.y) / bounds.height * 2 + 1);
      ray.setFromCamera(cursor, camera);
      const hits = ray.intersectObjects(baked ? [baked.mesh, props] : [props], true);
      for (const hit of hits) {
        if (hit.object.userData.baked && baked && hit.faceIndex != null) { const place = bakedPlace(baked, hit.faceIndex); if (place) return place; continue; }
        if (hit.object.userData.place) return hit.object.userData.place;
      }
      return null;
    };
    let startX = 0, startY = 0, hovered: string | null = null, lastHover = 0;
    const pointerStart = (event: PointerEvent) => { startX = event.clientX; startY = event.clientY; };
    const pointerEnd = (event: PointerEvent) => {
      if (Math.hypot(event.clientX - startX, event.clientY - startY) > 6) return;
      const place = pick(event);
      if (place) display.current.select(place);
    };
    const pointerMove = (event: PointerEvent) => {
      if (event.pointerType !== 'mouse' || event.buttons || performance.now() - lastHover < 70) return;
      lastHover = performance.now();
      const place = pick(event);
      if (place !== hovered) { hovered = place; renderer.domElement.style.cursor = place ? 'pointer' : ''; container.dataset.hovered = place ?? ''; dirty = true; }
    };
    renderer.domElement.addEventListener('pointerdown', pointerStart);
    renderer.domElement.addEventListener('pointerup', pointerEnd);
    renderer.domElement.addEventListener('pointermove', pointerMove);

    // ---------------------------------------------------------------- a moment on the map
    type Actor = { id: string; figure: THREE.Group; from: [number, number]; to: [number, number]; part: string; leave?: [number, number]; grow?: boolean };
    type Play = { key: string; template: MomentTemplate; effect: Effect; kind: string; started: number; length: number; focus: [number, number]; actors: Actor[];
      target: THREE.Object3D | null; ghost: THREE.Group | null; fromTarget: THREE.Vector3; fromZoom: number; frames: ReturnType<typeof momentFrames>; caption: number;
      season: number; props: Record<string, THREE.Object3D>; emitters: Emitter[]; home: [number, number] };
    let play: Play | null = null;
    const stage = new THREE.Group();
    scene.add(stage);
    const endMoment = () => {
      stage.children.slice().forEach(child => { child.removeFromParent(); clearGroup(child); });
      if (play?.target) { play.target.scale.set(1, 1, 1); play.target.visible = true; play.target.rotation.x = 0; play.target.position.y = play.target.userData.baseY ?? play.target.position.y; }
      const wasPlaying = !!play;
      play = null;
      crowd.hidden.clear();
      environment.particles.emitters = smoke;
      mood = 'day'; shownSeason = -1; shownWeather = '';
      delete container.dataset.moment; delete container.dataset.momentStage; delete container.dataset.momentEffect;
      if (wasPlaying) rebake();
      dirty = true;
    };
    const startMoment = (now: number) => {
      const current = display.current.playing!;
      const moment = current.moment;
      endMoment();
      const template = momentTemplate(moment);
      const effect = momentEffect(moment, current.effect);
      const focus = momentFocus(moment, display.current.villagers);
      const people = moment.people.slice(0, 10);
      const spots = momentSpots(template, people, focus);
      // A council sits in a ring around its fire.
      if (effect === 'council') people.forEach((person, n) => { const a = n / Math.max(1, people.length) * Math.PI * 2 + .4; spots.set(person.id, [focus[0] + Math.cos(a) * 2.1, focus[1] + 1.4 + Math.sin(a) * 1.5]); });
      const here = new Set(people.map(person => person.id));
      for (const id of here) crowd.hidden.add(id);
      const villagerOf = (person: { id: string; household: string }) => display.current.villagers.find(item => item.id === person.id) ?? display.current.villagers.find(item => item.household === person.household);
      // The one who comes of age: the subject the title names, else the first subject.
      const comingOfAge = (people.find(person => person.part === 'subject' && moment.title.includes(person.name)) ?? people.find(person => person.part === 'subject'))?.id;
      const actors: Actor[] = people.map((person, n) => {
        const villager = villagerOf(person);
        const color = villager?.color ?? '#d9cbb4';
        const home: [number, number] = villager && villager.id === person.id ? [villager.x, villager.z] : villager ? [villager.x + .6 * (n % 3), villager.z + .4] : [focus[0] + 7 + n * .5, focus[1] + 3];
        const arriving = template === 'arrival' && person.part !== 'party';
        const from: [number, number] = arriving ? (moment.kind === 'birth' ? spots.get(person.id)! : [focus[0] + 16, focus[1] + 4 + n * .6]) : home;
        const child = (moment.kind === 'birth' && person.part === 'subject') || (effect === 'coming_of_age' && person.id === comingOfAge);
        const figure = pawn(color, child);
        figure.userData.person = person.id;
        stage.add(figure);
        const leave: [number, number] | undefined = template === 'departure' && person.part === 'subject' ? [focus[0] + 18, focus[1] + 6] : undefined;
        return { id: person.id, figure, from, to: spots.get(person.id)!, part: person.part, leave, grow: effect === 'coming_of_age' && person.id === comingOfAge };
      });
      const placeId = moment.places[0]?.id;
      const target = placeId ? props.children.find(child => child.userData.place === placeId && child.userData.family) ?? null : null;
      if (target) target.userData.baseY = target.position.y;
      // The animated place draws as itself while the rest of the settlement stays baked.
      if (target && placeId) rebake(placeId);
      // An abandonment plays the standing building collapsing into the ruin the map now shows.
      let ghost: THREE.Group | null = null;
      if (effect === 'collapse' && target && placeId) {
        const style = display.current.styles.get(placeId);
        if (style) { ghost = styledModel(style, .3); ghost.position.copy(target.position); ghost.rotation.copy(target.rotation); ghost.traverse(object => { if (object instanceof THREE.Mesh) object.castShadow = true; }); stage.add(ghost); target.visible = false; }
      } else if (effect === 'collapse' && moment.places[0]) {
        // A plan given up before it stood is not on the map: its half-raised site is what falls.
        const where = moment.places[0];
        ghost = siteModel(buildingStyle({ archetype: where.archetype, capacity: 3, name: where.name }), .7);
        ghost.position.set(where.position[0], Math.max(ground(where.position[0], where.position[1]), -.2), where.position[1]);
        stage.add(ghost);
      }
      const reduced = display.current.reducedMotion;
      const length = (momentDuration(template, moment.lines.length, moment.durationMs) + 1.4) * 1000;
      const started = reduced ? now - 1e9 : now;
      // The milestone's own props and particles.
      const subject = people.find(person => person.part === 'subject' || person.part === 'heir') ?? people[0];
      const subjectVillager = subject ? villagerOf(subject) : undefined;
      const home: [number, number] = subjectVillager ? [subjectVillager.x, subjectVillager.z] : focus;
      const extra: Record<string, THREE.Object3D> = {};
      const fy = (x: number, z: number) => Math.max(landHeight(x, z), -.2);
      const emitters: Emitter[] = [...smoke];
      const actAt = started + length * .3;
      if (effect === 'lantern') { extra.lantern = lanternModel(); extra.lantern.position.set(home[0], fy(home[0], home[1]) + .9, home[1]); }
      if (effect === 'banner') {
        const outgoing = actors.find(actor => actor.part === 'outgoing');
        extra.banner = bannerModel(subjectVillager?.color ?? '#c9a24a');
        extra.banner.scale.setScalar(1.7);
        const from = outgoing?.to ?? [focus[0] - 1.2, focus[1] + 1.6];
        extra.banner.position.set(from[0], fy(from[0], from[1]), from[1]);
      }
      if (effect === 'council') { extra.fire = fireModel(); extra.fire.position.set(focus[0], fy(focus[0], focus[1] + 1.4), focus[1] + 1.4); emitters.push({ kind: 'smoke', x: focus[0], y: fy(focus[0], focus[1] + 1.4) + .8, z: focus[1] + 1.4, count: 8 }); }
      if (effect === 'glow' || effect === 'invention' || effect === 'birth' || effect === 'coming_of_age') {
        const at = focus;
        extra.dome = glowDome(effect === 'birth' ? 0xffd7e6 : effect === 'coming_of_age' ? 0xd8f0ff : 0xffe2a0);
        extra.dome.position.set(at[0], fy(at[0], at[1]), at[1]);
        emitters.push({ kind: effect === 'birth' || effect === 'coming_of_age' ? 'glow' : 'spark', x: at[0], y: fy(at[0], at[1]) + .8, z: at[1], start: actAt, life: length * .5 / 1000, count: 40 });
      }
      if (effect === 'rise' || effect === 'invention' || effect === 'repair') emitters.push({ kind: 'dust', x: focus[0], y: fy(focus[0], focus[1]) + .2, z: focus[1], start: actAt, life: 1.6, count: 36 });
      if (effect === 'collapse') emitters.push({ kind: 'dust', x: focus[0], y: fy(focus[0], focus[1]) + .3, z: focus[1], start: started + length * .4, life: 2.2, count: 60, strength: 1.2 });
      for (const object of Object.values(extra)) stage.add(object);
      environment.particles.emitters = emitters;
      play = { key: moment.id + '#' + current.run, template, effect, kind: moment.kind, started, length, focus, actors, target, ghost,
        fromTarget: controls.target.clone(), fromZoom: camera.zoom, frames: momentFrames(moment), caption: -1, season: moment.season, props: extra, emitters, home };
      mood = effectMood(effect);
      shownSeason = -1;
      container.dataset.moment = moment.id;
      container.dataset.momentTemplate = template;
      container.dataset.momentEffect = effect;
      container.dataset.momentPawns = String(actors.length);
      if (progress.current) { progress.current.style.animation = 'none'; void progress.current.offsetWidth; progress.current.style.animation = ''; progress.current.style.animationDuration = (reduced ? 0 : length) + 'ms'; }
    };
    const ease = (value: number) => value < .5 ? 2 * value * value : 1 - Math.pow(-2 * value + 2, 2) / 2;
    const animate = (now: number) => {
      if (!play) return;
      const t = Math.min(1, (now - play.started) / play.length);
      // The camera glides to the place in the first fifth and zooms in.
      const glide = ease(Math.min(1, t / .2));
      const [fx, fz] = play.focus, fy = Math.max(ground(fx, fz), -.2);
      controls.target.set(play.fromTarget.x + (fx - play.fromTarget.x) * glide, play.fromTarget.y + (fy - play.fromTarget.y) * glide, play.fromTarget.z + (fz - play.fromTarget.z) * glide);
      camera.position.copy(controls.target).add(offset);
      camera.zoom = play.fromZoom + (Math.max(play.fromZoom, hero ? 1.9 : 2.3) - play.fromZoom) * glide; camera.updateProjectionMatrix();
      const { stage: part, local } = momentPhase(t);
      container.dataset.momentStage = part;
      const walk = part === 'gather' ? ease(local) : 1;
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
      // The place itself: rises, is mended, shakes, floods or crumbles.
      if (play.target && !play.ghost) {
        if (play.effect === 'rise' || play.effect === 'invention') play.target.scale.y = part === 'gather' ? .04 : part === 'act' ? .04 + .96 * ease(Math.min(1, local * 1.25)) : 1;
        else if (play.effect === 'repair') play.target.scale.setScalar(part === 'act' ? 1 + Math.sin(local * Math.PI * 4) * .05 : 1);
        else if (play.effect === 'shake' || play.effect === 'storm') play.target.rotation.x = part === 'act' ? Math.sin(local * Math.PI * 14) * .06 : 0;
      }
      if (play.ghost) {
        const fall = part === 'gather' ? 0 : part === 'act' ? ease(Math.min(1, local * 1.3)) : 1;
        play.ghost.scale.y = Math.max(.05, 1 - fall * .95); play.ghost.rotation.z = fall * .35; play.ghost.position.y = (play.target?.userData.baseY ?? play.ghost.position.y) - fall * .1;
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
        lantern.scale.setScalar(Math.max(.001, (part === 'gather' ? ease(local) : 1) * fade));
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
        fire.scale.setScalar(part === 'gather' ? Math.max(.001, local) : 1);
      }
      if (dome) {
        const glow = part === 'gather' ? local * .3 : part === 'act' ? .3 + Math.sin(local * Math.PI) * .7 : .3 * (1 - local);
        ((dome.userData.halo as THREE.Sprite).material as THREE.SpriteMaterial).opacity = glow;
        const ring = dome.userData.ring as THREE.Mesh;
        (ring.material as THREE.MeshBasicMaterial).opacity = part === 'act' ? (1 - local) * .8 : 0;
        ring.scale.setScalar(.4 + (part === 'act' ? local : 0) * 1.6);
      }
      // Weather that belongs to the moment.
      if (play.effect === 'flood') {
        const rise = part === 'gather' ? local * .4 : part === 'act' ? (local < .5 ? .4 + local * 1.2 : 1 - (local - .5) * 1.2) : .4 - local * .4;
        environment.setWeather({ snow: play.season % 4 === 3, rain: true, flood: Math.max(0, rise) });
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
          endMoment();
          clearGroup(props); props = build(); scene.add(props); rebake(); dirty = true;
          if (!fitted && shown.length) { fitted = true; fit(shown); controls.update(); controls.saveState(); }
          // The year changed under a playing moment (it opened at its own year): start it again on the new snapshot.
          if (replay || key) lastKey = '';
        } else crowd.set(display.current.walkers);
      }
      if (key !== lastKey) {
        lastKey = key;
        if (wanted) startMoment(now); else if (play) { endMoment(); controls.reset(); }
      }
      // Season, mood and weather: the moment's own while one plays, else the map's.
      const seasonNow = play ? play.season : display.current.season;
      const weatherNow = { rain: !!display.current.weather?.rain || (play?.effect === 'storm'), flood: play?.effect === 'flood' ? environment.weather.flood : display.current.weather?.flood ? .35 : 0 };
      const look = seasonNow + '|' + mood + '|' + weatherNow.rain + '|' + (play?.effect === 'flood' ? 'f' : weatherNow.flood);
      if (seasonNow !== shownSeason || look !== shownWeather) { shownSeason = seasonNow; shownWeather = look; applyLook(seasonNow, play ? mood : 'day', weatherNow); dirty = true; }
      if (intro && now - intro < 1600) { const k = ease(Math.min(1, (now - intro) / 1600)); camera.zoom = introZoom * (.82 + .18 * k); camera.updateProjectionMatrix(); }
      if (play) { animate(now); dirty = true; }
      // Animated scene (water, smoke, walkers, weather) at up to 60 frames a second (30 on low quality), only when visible.
      const interval = quality === 'high' ? 15 : 32;
      const animated = motion && onScreen && !document.hidden;
      const tick = animated && now - lastDraw >= interval;
      controls.update(); camera.updateMatrixWorld();
      const moved = !lastCamera.equals(camera.matrixWorld) || !lastProjection.equals(camera.projectionMatrix);
      if (!(dirty || moved || tick) || (!onScreen && ready)) return;
      // Labels are placed again only when the camera or the data changed (an animation tick only redraws the scene).
      const relabel = dirty || moved || !!play;
      dirty = false; lastDraw = now;
      lastCamera.copy(camera.matrixWorld); lastProjection.copy(camera.projectionMatrix);
      const pixelsPerUnit = camera.zoom * height / (camera.top - camera.bottom) * pixelRatio;
      environment.update(now, motion, pixelsPerUnit);
      crowd.update(now, motion);
      props.traverse(object => { if (object.userData.spin) { object.rotation.y = motion ? now / 700 : 0; object.position.y = 2.6 + (motion ? Math.sin(now / 500) * .12 : 0); } });
      if (relabel) placeLabels();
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
      const keyPlace = (id: string) => id === display.current.selected || id === hovered || (display.current.styles.get(id)?.invented && display.current.firsts.has(id));
      const boxes = [...houseBoxes, ...labelOrder(shown, display.current.selected).flatMap(item => {
        const button = labels.current.get(item.id);
        if (!button) return [];
        if (key2 && !keyPlace(item.id)) { button.style.visibility = 'hidden'; button.dataset.overlapped = 'false'; return []; }
        return [place(item.id, button, item.position[0], item.position[1], 1.8)];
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
      endMoment(); clearGroup(stage); clearGroup(props);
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
    <div ref={mount} className="terrain-body">
      {households.map(marker => <span key={marker.id} className="map-household" data-household={marker.id} style={{ '--household': marker.color } as React.CSSProperties}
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
      <div className="map-controls" data-occludes=""><button title="Zoom in" aria-label="Zoom in" onClick={() => commands.current.zoom(1.2)}><Plus size={15}/></button><button title="Zoom out" aria-label="Zoom out" onClick={() => commands.current.zoom(1 / 1.2)}><Minus size={15}/></button><button title="Reset camera" aria-label="Reset camera" onClick={() => commands.current.reset()}><Crosshair size={14}/></button></div>
      {hero && children}
      {hero && card}
    </div>
    {!hero && card}
    {!hero && <div className="panel-footer map-key"><span>{places.filter(place => place.status !== 'abandoned').length} standing · {places.filter(place => place.status === 'abandoned').length} ruins{unbuilt > 0 ? ' (+' + unbuilt + ' plans never built)' : ''} · {villagers.length} people in {households.length} households{places.some(place => place.stalled) ? ' · ' + places.filter(place => place.stalled).length + ' stalled' : ''}</span>
      {legend}</div>}
    {hero && <details className="map-legend-drawer"><summary>Legend</summary>{legend}</details>}
  </section>;
}
