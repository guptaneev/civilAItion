import { Crosshair, Map as MapIcon, Minus, Plus, RotateCcw, X } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { World } from '../../packages/contracts/index.ts';
import type { MomentView, PlaceView } from './api.ts';
import type { BuildingStyle, DiffKind, HouseholdMarker, MomentTemplate, Villager } from './play.ts';
import { buildingStyle, fieldPlots, kindRoofs, firstOfKinds, kindLabel, labelOrder, momentCaption, momentDuration, momentFocus, momentFrames, momentLabel, momentPhase,
  momentSpots, momentTemplate, seasonNames, settlementPaths, visibleLabels, weathering } from './play.ts';
import { CanvasTerrain } from './CanvasTerrain.ts';
import { label } from './display.ts';
import { siteModel, clearGroup, fieldObjects, floodSheet, ground, householdObjects, pathObjects, pawn, ruinModel, styledModel, styledPlaceObjects, terrain, villagerObjects } from './terrain.ts';

export type MapPlace = PlaceView;
/** What changed since the comparison year, for the map's header ("since year 25: 10 built · 2 fell to ruin · 26 born"). */
export type MapChanges = { since: number; built: number; ruined: number; born: number; died: number };
/** A moment to play on the map, and a counter that replays it. */
export type MapMoment = { moment: MomentView; run: number };
const toHex = (color: number) => '#' + color.toString(16).padStart(6, '0');
const seasonLight = [0xfff1da, 0xfff4cf, 0xffd9a8, 0xdfe8ff];

/**
 * The settlement map: the terrain with each place drawn by render family and codex kind (material, roof colour, size
 * from capacity, decoration), ruins where places were abandoned, construction sites, a gold mark over a newly invented
 * kind, footpaths that grow between places in use, worked fields beside food stores, trees cleared where the settlement
 * spread, and people at home by household under a banner sized by the household. A moment plays on the map itself: the
 * camera moves to the place, the people who were there walk in and act, and the building rises, crumbles or floods.
 */
export default function SettlementMap({ world, places: recorded, villagers = [], households = [], diff, changes, year, subtitle, selected, select, playing = null, closeMoment, replayMoment, reducedMotion = false }: {
  world: World; places: MapPlace[]; villagers?: Villager[]; households?: HouseholdMarker[]; diff?: Map<string, DiffKind>; changes?: MapChanges | null; year?: number;
  subtitle: string; selected: string | null; select: (id: string) => void;
  /** A moment playing on the map (null when none). */
  playing?: MapMoment | null; closeMoment?: () => void; replayMoment?: () => void; reducedMotion?: boolean;
}) {
  // Plans abandoned before they ever stood are history, not buildings: the map draws only what stood (the place list keeps them).
  const places = useMemo(() => recorded.filter(place => !place.neverStood), [recorded]);
  const unbuilt = recorded.length - places.length;
  const styles = useMemo(() => { const roofs = kindRoofs(places); return new Map<string, BuildingStyle>(places.map(place => [place.id, buildingStyle(place, year, roofs)])); }, [places, year]);
  const firsts = useMemo(() => firstOfKinds(places), [places]);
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
  const display = useRef({ places, villagers, households, diff, year, select, selected, styles, firsts, playing, reducedMotion });
  display.current = { places, villagers, households, diff, year, select, selected, styles, firsts, playing, reducedMotion };
  const commands = useRef({ zoom: (_direction: number) => {}, reset: () => {} });
  useEffect(() => {
    const container = mount.current!;
    const canvas = document.createElement('canvas');
    const attributes = { antialias: true, alpha: true, powerPreference: 'low-power' } as const;
    const context = canvas.getContext('webgl2', attributes) as WebGL2RenderingContext | null;
    let renderer: THREE.WebGLRenderer | CanvasTerrain = new CanvasTerrain();
    if (context) {
      try { renderer = new THREE.WebGLRenderer({ canvas, context, ...attributes }); } catch { /* Use the canvas fallback. */ }
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.7));
    renderer.domElement.className = 'terrain-canvas';
    renderer.domElement.setAttribute('aria-hidden', 'true');
    container.prepend(renderer.domElement);
    const scene = new THREE.Scene();
    const camera = new THREE.OrthographicCamera(-32, 32, 18, -18, .1, 300);
    camera.position.set(29, 55, 62);
    const directional = new THREE.DirectionalLight(0xffefd3, 1.05);
    directional.position.set(-15, 28, 22);
    const ambient = new THREE.AmbientLight(0xffffff, 2.1);
    scene.add(ambient, directional);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(4, -.5, -2);
    camera.position.set(33, 55, 57.5);
    controls.enableRotate = false; controls.enableDamping = true; controls.minZoom = .85; controls.maxZoom = 3.5;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    // Frame the settlement itself (where places stand), not the empty corner of the tile.
    const fit = (list: MapPlace[]) => {
      const standing = list.filter(place => place.status !== 'planned');
      if (!standing.length) return;
      const xs = standing.map(place => place.position[0]), zs = standing.map(place => place.position[1]);
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cz = (Math.min(...zs) + Math.max(...zs)) / 2;
      const extent = Math.max(Math.max(...xs) - Math.min(...xs), (Math.max(...zs) - Math.min(...zs)) * 1.4);
      controls.target.set(cx, Math.max(ground(cx, cz), -.2), cz);
      camera.position.copy(controls.target).add(new THREE.Vector3(29, 55.5, 59.5));
      camera.zoom = Math.max(1, Math.min(2.1, 58 / (extent + 14))); camera.updateProjectionMatrix();
    };
    fit(display.current.places);
    controls.update(); controls.saveState();
    let fitted = display.current.places.length > 0;
    commands.current = {
      zoom: direction => { camera.zoom = Math.max(.85, Math.min(3.5, camera.zoom * direction)); camera.updateProjectionMatrix(); },
      reset: () => controls.reset(),
    };
    // settlement-v1 worlds may leave the legacy site and path registers empty.
    const island = terrain({ ...world, sites: world.sites ?? {}, paths: world.paths ?? [] });
    const trees: THREE.Object3D[] = [];
    island.traverse(object => { if (object.userData.tree) trees.push(object); });
    const build = () => {
      const { places: shownPlaces, villagers: shownVillagers, households: shownHouseholds, diff: shownDiff, year: shownYear, styles: shownStyles, firsts: shownFirsts } = display.current;
      const now = shownYear ?? 0;
      const group = styledPlaceObjects(shownPlaces.map(place => ({ id: place.id, position: place.position, status: place.status, condition: place.condition, stalled: place.stalled,
        style: shownStyles.get(place.id)!, wear: weathering(place.condition, typeof place.built === 'number' ? now - place.built : 0, place.status),
        invention: shownStyles.get(place.id)!.invented && shownFirsts.has(place.id) })),
      { ruled: new Set(shownPlaces.filter(place => place.access).map(place => place.id)), diff: shownDiff });
      const paths = settlementPaths(shownPlaces, now), plots = fieldPlots(shownPlaces);
      group.add(pathObjects(paths), fieldObjects(plots), householdObjects(shownHouseholds));
      const crowd = villagerObjects(shownVillagers);
      crowd.userData.crowd = true;
      group.add(crowd);
      // Land is cleared where the settlement stands (ruins included) and where fields are worked.
      const cleared: [number, number, number][] = [...shownPlaces.filter(place => place.status !== 'planned').map(place => [place.position[0], place.position[1], 2.4] as [number, number, number]),
        ...plots.map(plot => [plot.x, plot.z, 2] as [number, number, number])];
      let felled = 0;
      for (const tree of trees) {
        const [x, z] = tree.userData.tree as [number, number];
        tree.visible = !cleared.some(([cx, cz, r]) => Math.hypot(cx - x, cz - z) < r);
        if (!tree.visible) felled++;
      }
      // What was actually drawn, for tests and assistive summaries.
      const families = new Set<string>();
      group.traverse(object => { if (typeof object.userData.family === 'string') families.add(object.userData.family); });
      container.dataset.families = [...families].sort().join(' ');
      container.dataset.kinds = String(new Set(shownPlaces.map(place => place.kind?.id ?? place.archetype)).size);
      container.dataset.villagers = String(shownVillagers.length);
      container.dataset.households = String(shownHouseholds.length);
      container.dataset.stalled = String(shownPlaces.filter(place => place.stalled).length);
      container.dataset.ruins = String(shownPlaces.filter(place => place.status === 'abandoned').length);
      container.dataset.paths = String(paths.length);
      container.dataset.fields = String(plots.length);
      container.dataset.felled = String(felled);
      container.dataset.inventions = String(shownPlaces.filter(place => shownStyles.get(place.id)!.invented && shownFirsts.has(place.id)).length);
      return group;
    };
    let shownSelected = display.current.selected;
    let shown = display.current.places, shownVillagers = display.current.villagers, shownDiff = display.current.diff, shownStyles = display.current.styles, props = build();
    scene.add(island, props);
    let width = 1, height = 1, dirty = true;
    const observer = new ResizeObserver(() => {
      width = Math.max(1, container.clientWidth); height = Math.max(1, container.clientHeight);
      const aspect = width / height, halfWidth = Math.max(34, 19.5 * aspect);
      camera.left = -halfWidth; camera.right = halfWidth; camera.top = halfWidth / aspect; camera.bottom = -halfWidth / aspect;
      camera.updateProjectionMatrix(); renderer.setSize(width, height); dirty = true;
    });
    observer.observe(container);
    const cursor = new THREE.Vector2(), ray = new THREE.Raycaster();
    let startX = 0, startY = 0;
    const pointerStart = (event: PointerEvent) => { startX = event.clientX; startY = event.clientY; };
    const pointerEnd = (event: PointerEvent) => {
      if (Math.hypot(event.clientX - startX, event.clientY - startY) > 6) return;
      const bounds = renderer.domElement.getBoundingClientRect();
      cursor.set((event.clientX - bounds.x) / bounds.width * 2 - 1, -(event.clientY - bounds.y) / bounds.height * 2 + 1);
      ray.setFromCamera(cursor, camera);
      const hit = ray.intersectObjects(props.children, true).find(item => item.object.userData.place)?.object;
      if (hit?.userData.place) display.current.select(hit.userData.place);
    };
    renderer.domElement.addEventListener('pointerdown', pointerStart);
    renderer.domElement.addEventListener('pointerup', pointerEnd);

    // ---------------------------------------------------------------- a moment on the map
    type Actor = { id: string; figure: THREE.Group; from: [number, number]; to: [number, number]; part: string; leave?: [number, number] };
    type Play = { key: string; template: MomentTemplate; kind: string; started: number; length: number; focus: [number, number]; actors: Actor[];
      target: THREE.Object3D | null; ghost: THREE.Group | null; flood: THREE.Mesh | null; fromTarget: THREE.Vector3; fromZoom: number; frames: ReturnType<typeof momentFrames>; caption: number; season: number };
    let play: Play | null = null;
    const stage = new THREE.Group();
    scene.add(stage);
    const offset = camera.position.clone().sub(controls.target);
    const endMoment = () => {
      clearGroup(stage); stage.children.length = 0; scene.add(stage);
      for (const child of props.children) if (child.userData.crowd) child.traverse(object => { if (object.userData.person) object.visible = true; });
      if (play?.target) { play.target.scale.set(1, 1, 1); play.target.visible = true; play.target.rotation.x = 0; }
      play = null;
      ambient.color.set(0xffffff); directional.color.set(0xffefd3);
      delete container.dataset.moment; delete container.dataset.momentStage;
      dirty = true;
    };
    const startMoment = (now: number) => {
      const current = display.current.playing!;
      const moment = current.moment;
      endMoment();
      const template = momentTemplate(moment);
      const focus = momentFocus(moment, display.current.villagers);
      const people = moment.people.slice(0, 10);
      const spots = momentSpots(template, people, focus);
      const crowd = props.children.find(child => child.userData.crowd);
      const here = new Set(people.map(person => person.id));
      crowd?.traverse(object => { if (object.userData.person && here.has(object.userData.person)) object.visible = false; });
      const actors: Actor[] = people.map((person, n) => {
        const villager = display.current.villagers.find(item => item.id === person.id) ?? display.current.villagers.find(item => item.household === person.household);
        const color = villager?.color ?? '#d9cbb4';
        const home: [number, number] = villager && villager.id === person.id ? [villager.x, villager.z] : villager ? [villager.x + .6 * (n % 3), villager.z + .4] : [focus[0] + 7 + n * .5, focus[1] + 3];
        const arriving = template === 'arrival' && person.part !== 'party';
        const from: [number, number] = arriving ? (moment.kind === 'birth' ? spots.get(person.id)! : [focus[0] + 16, focus[1] + 4 + n * .6]) : home;
        const figure = pawn(color, moment.kind === 'birth' && person.part === 'subject');
        figure.userData.person = person.id;
        stage.add(figure);
        const leave: [number, number] | undefined = template === 'departure' && person.part === 'subject' ? [focus[0] + 18, focus[1] + 6] : undefined;
        return { id: person.id, figure, from, to: spots.get(person.id)!, part: person.part, leave };
      });
      const placeId = moment.places[0]?.id;
      const target = placeId ? props.children.find(child => child.userData.place === placeId && child.userData.family) ?? null : null;
      // An abandonment plays the standing building collapsing into the ruin the map now shows.
      let ghost: THREE.Group | null = null;
      if (template === 'abandon' && target && placeId) {
        const style = display.current.styles.get(placeId);
        if (style) { ghost = styledModel(style, .3); ghost.position.copy(target.position); ghost.rotation.copy(target.rotation); stage.add(ghost); target.visible = false; }
      } else if (template === 'abandon' && moment.places[0]) {
        // A plan given up before it stood is not on the map: its half-raised site is what falls.
        const where = moment.places[0];
        ghost = siteModel(buildingStyle({ archetype: where.archetype, capacity: 3, name: where.name }), .7);
        ghost.position.set(where.position[0], Math.max(ground(where.position[0], where.position[1]), -.2), where.position[1]);
        stage.add(ghost);
      }
      let flood: THREE.Mesh | null = null;
      if (moment.kind === 'flood' || moment.eventKind === 'flood' || (template === 'damage' && /flood|river|water/i.test(moment.title))) {
        flood = floodSheet(focus[0], focus[1]); stage.add(flood);
      }
      const reduced = display.current.reducedMotion;
      play = { key: moment.id + '#' + current.run, template, kind: moment.kind, started: reduced ? now - 1e9 : now, length: (momentDuration(template, moment.lines.length, moment.durationMs) + 1.2) * 1000, focus, actors,
        target, ghost, flood, fromTarget: controls.target.clone(), fromZoom: camera.zoom, frames: momentFrames(moment), caption: -1, season: moment.season };
      container.dataset.moment = moment.id;
      container.dataset.momentTemplate = template;
      container.dataset.momentPawns = String(actors.length);
      ambient.color.set(seasonLight[moment.season % 4]); directional.color.set(seasonLight[moment.season % 4]);
    };
    const animate = (now: number) => {
      if (!play) return;
      const t = Math.min(1, (now - play.started) / play.length);
      const ease = (value: number) => value < .5 ? 2 * value * value : 1 - Math.pow(-2 * value + 2, 2) / 2;
      // The camera glides to the place in the first fifth and zooms in.
      const glide = ease(Math.min(1, t / .2));
      const [fx, fz] = play.focus, fy = Math.max(ground(fx, fz), -.2);
      controls.target.set(play.fromTarget.x + (fx - play.fromTarget.x) * glide, play.fromTarget.y + (fy - play.fromTarget.y) * glide, play.fromTarget.z + (fz - play.fromTarget.z) * glide);
      camera.position.copy(controls.target).add(offset);
      camera.zoom = play.fromZoom + (2.3 - play.fromZoom) * glide; camera.updateProjectionMatrix();
      const { stage: part, local } = momentPhase(t);
      container.dataset.momentStage = part;
      const walk = part === 'gather' ? ease(local) : 1;
      for (const [n, actor] of play.actors.entries()) {
        let [x, z] = [actor.from[0] + (actor.to[0] - actor.from[0]) * walk, actor.from[1] + (actor.to[1] - actor.from[1]) * walk];
        let lift = 0, scale = 1;
        if (part === 'gather') lift = Math.abs(Math.sin(local * Math.PI * 6 + n)) * .12;
        else if (part === 'act') {
          if (play.template === 'teaching') lift = actor.part === 'speaker' ? Math.abs(Math.sin(local * Math.PI * 5)) * .35 : Math.abs(Math.sin(local * Math.PI * 2 + n)) * .08;
          else if (play.template === 'dispute') { const side = n % 2 ? 1 : -1; x += side * Math.sin(local * Math.PI * 6) * .25; lift = Math.abs(Math.sin(local * Math.PI * 6)) * .2; }
          else if (play.template === 'build' || play.template === 'repair' || play.template === 'invention') lift = Math.abs(Math.sin(local * Math.PI * 8 + n)) * .18;
          else if (play.template === 'succession') { if (actor.part === 'heir') lift = local > .5 ? Math.abs(Math.sin(local * Math.PI * 4)) * .3 : 0; }
          else if (play.template === 'gathering' || play.template === 'ceremony') lift = Math.abs(Math.sin(local * Math.PI * 3 + n * .7)) * .15;
          else if (play.template === 'arrival' && play.kind === 'birth' && actor.part === 'subject') scale = Math.min(1, local * 2);
        }
        if (actor.leave && part !== 'gather') {
          const away = part === 'act' ? ease(local) : 1;
          x = actor.to[0] + (actor.leave[0] - actor.to[0]) * away; z = actor.to[1] + (actor.leave[1] - actor.to[1]) * away;
          if (play.kind === 'death') { scale = 1 - away * .9; x = actor.to[0]; z = actor.to[1]; }
        }
        if (play.template === 'arrival' && play.kind === 'birth' && actor.part === 'subject' && part === 'gather') scale = 0;
        actor.figure.position.set(x, Math.max(ground(x, z), -.2) + lift, z);
        actor.figure.scale.setScalar(Math.max(.001, scale));
        const look = part === 'gather' ? [actor.to[0] - actor.from[0], actor.to[1] - actor.from[1]] : [fx - x, fz - z];
        if (Math.hypot(look[0], look[1]) > .01) actor.figure.rotation.y = Math.atan2(look[0], look[1]);
      }
      // The place itself: rises, is mended, shakes, floods or crumbles.
      if (play.target && !play.ghost) {
        if (play.template === 'build' || play.template === 'invention') play.target.scale.y = part === 'gather' ? .04 : part === 'act' ? .04 + .96 * ease(local) : 1;
        else if (play.template === 'repair') play.target.scale.setScalar(part === 'act' ? 1 + Math.sin(local * Math.PI * 4) * .05 : 1);
        else if (play.template === 'damage') play.target.rotation.x = part === 'act' ? Math.sin(local * Math.PI * 14) * .06 : 0;
      }
      if (play.ghost) {
        const fall = part === 'gather' ? 0 : part === 'act' ? ease(local) : 1;
        play.ghost.scale.y = Math.max(.05, 1 - fall * .95); play.ghost.rotation.z = fall * .35;
        play.ghost.visible = fall < 1 || !play.target;
        if (!play.target) play.ghost.traverse(object => { if (object instanceof THREE.Mesh) (object.material as THREE.MeshStandardMaterial).color.lerp(new THREE.Color(0x6c665d), fall * .05); });
        if (play.target) play.target.visible = fall >= 1;
      }
      if (play.flood) {
        const rise = part === 'gather' ? local * .4 : part === 'act' ? (local < .5 ? .4 + local * 1.2 : 1 - (local - .5) * 1.2) : .4 - local * .4;
        play.flood.position.y = -.25 + Math.max(0, rise) * .9; play.flood.scale.setScalar(.5 + Math.max(0, rise) * .7);
      }
      // Caption in the bar under the map (never over the people): the opening, each recorded line, then the result.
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
    let frame = 0, lastKey = '', lastSpin = 0;
    const render = (now: number) => {
      const wanted = display.current.playing;
      const key = wanted ? wanted.moment.id + '#' + wanted.run : '';
      if (display.current.selected !== shownSelected) { shownSelected = display.current.selected; dirty = true; }
      if (display.current.places !== shown || display.current.villagers !== shownVillagers || display.current.diff !== shownDiff || display.current.styles !== shownStyles) {
        shown = display.current.places; shownVillagers = display.current.villagers; shownDiff = display.current.diff; shownStyles = display.current.styles;
        const replay = !!play;
        endMoment();
        clearGroup(props); props = build(); scene.add(props); dirty = true;
        if (!fitted && shown.length) { fitted = true; fit(shown); controls.update(); controls.saveState(); }
        // The year changed under a playing moment (it opened at its own year): start it again on the new snapshot.
        if (replay || key) lastKey = '';
      }
      if (key !== lastKey) {
        lastKey = key;
        if (wanted) startMoment(now); else if (play) { endMoment(); controls.reset(); }
      }
      if (play) { animate(now); dirty = true; }
      // Invention marks turn and workshop smoke drifts, a few times a second.
      if (now - lastSpin > 60) {
        lastSpin = now;
        props.traverse(object => {
          if (object.userData.spin) { object.rotation.y = now / 700; object.position.y = 2.6 + Math.sin(now / 500) * .12; dirty = true; }
          if (typeof object.userData.smoke === 'number') { object.position.y += .004; if (object.position.y > 3.4) object.position.y -= .9; dirty = true; }
        });
      }
      controls.update(); camera.updateMatrixWorld();
      const moved = !lastCamera.equals(camera.matrixWorld) || !lastProjection.equals(camera.projectionMatrix);
      if (dirty || moved) {
        dirty = false;
        lastCamera.copy(camera.matrixWorld); lastProjection.copy(camera.projectionMatrix);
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
        const boxes = [...houseBoxes, ...labelOrder(shown, display.current.selected).flatMap(item => {
          const button = labels.current.get(item.id);
          return button ? [place(item.id, button, item.position[0], item.position[1], 1.8)] : [];
        })];
        // While a moment plays, only its own places keep their labels; the people in it are named over their heads.
        const focusPlaces = play ? new Set(display.current.playing?.moment.places.map(item => item.id) ?? []) : null;
        const visible = visibleLabels(focusPlaces ? boxes.filter(box => focusPlaces.has(box.id)) : boxes);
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
        renderer.render(scene, camera);
      }
      frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame); observer.disconnect(); controls.dispose();
      clearGroup(stage); clearGroup(island); clearGroup(props); renderer.dispose(); renderer.domElement.remove();
    };
  }, []);
  const moment = playing?.moment;
  return <section className="panel terrain-panel chronicle-map" aria-label="Settlement map">
    <div className="panel-heading"><div className="panel-title"><MapIcon size={17}/><div><h2>Settlement map</h2><p>{subtitle}</p></div></div>
      {changes && <p className="map-changes" data-since={changes.since}>Since year {changes.since}: <strong>+{changes.built}</strong> built · <strong>{changes.ruined}</strong> fell to ruin · <strong>{changes.born}</strong> born · <strong>{changes.died}</strong> died</p>}</div>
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
        style={{ '--household': villagers.find(item => item.id === person.id)?.color ?? villagers.find(item => item.household === person.household)?.color ?? '#d9cbb4' } as React.CSSProperties}
        ref={element => { if (element) pawnTags.current.set(person.id, element); else pawnTags.current.delete(person.id); }}>{person.name}</span>)}
      <div className="map-controls"><button title="Zoom in" aria-label="Zoom in" onClick={() => commands.current.zoom(1.2)}><Plus size={15}/></button><button title="Zoom out" aria-label="Zoom out" onClick={() => commands.current.zoom(1 / 1.2)}><Minus size={15}/></button><button title="Reset camera" aria-label="Reset camera" onClick={() => commands.current.reset()}><Crosshair size={14}/></button></div>
    </div>
    {moment && <div className="map-moment" role="status" aria-label="Moment on the map" data-moment={moment.id}>
      <div className="map-moment-head"><span className="moment-kind">{momentLabel(moment)}</span><strong>{moment.title}</strong>
        <small>Year {moment.year} · {seasonNames[moment.season % 4]}{moment.places[0] ? ' · ' + moment.places[0].name : ''}</small>
        <span className="map-moment-actions">{replayMoment && <button type="button" className="text-button" onClick={replayMoment}><RotateCcw size={12}/> Replay</button>}
          {closeMoment && <button type="button" className="icon-button ghost" aria-label="Stop the moment" onClick={closeMoment}><X size={14}/></button>}</span></div>
      <p className="map-moment-caption" ref={caption}><strong ref={speaker}/><span>{momentFrames(moment)[0].caption}</span></p>
      <p className="map-moment-people">{moment.people.slice(0, 10).map(person => <span key={person.id + person.part} data-part={person.part}
        style={{ '--household': villagers.find(item => item.id === person.id)?.color ?? villagers.find(item => item.household === person.household)?.color ?? '#d9cbb4' } as React.CSSProperties}><i/>{person.name}<small>{person.part}</small></span>)}</p>
    </div>}
    <div className="panel-footer map-key"><span>{places.filter(place => place.status !== 'abandoned').length} standing · {places.filter(place => place.status === 'abandoned').length} ruins{unbuilt > 0 ? ' (+' + unbuilt + ' plans never built)' : ''} · {villagers.length} people in {households.length} households{places.some(place => place.stalled) ? ' · ' + places.filter(place => place.stalled).length + ' stalled' : ''}</span>
      <span className="map-legend kind-legend">{kinds.map(kind => <span key={kind.name} data-invented={kind.invented}><i style={{ background: toHex(kind.roof) }}/>{kind.invented ? '✦ ' : ''}{kind.name} {kind.standing}{kind.ruined ? ' (+' + kind.ruined + ' ruined)' : ''}</span>)}
        <span><i className="legend-rule"/> rule</span>{diff && <><span><i className="legend-new"/> new</span><span><i className="legend-damaged"/> damaged</span><span><i className="legend-abandoned"/> abandoned</span></>}</span></div>
  </section>;
}

