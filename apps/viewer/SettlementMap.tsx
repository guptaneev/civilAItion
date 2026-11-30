import { Crosshair, Map as MapIcon, Minus, Plus } from 'lucide-react';
import { useEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { World } from '../../packages/contracts/index.ts';
import type { PlaceView } from './api.ts';
import type { DiffKind, Villager } from './play.ts';
import { labelOrder, placeVariation, visibleLabels, weathering } from './play.ts';
import { CanvasTerrain } from './CanvasTerrain.ts';
import { label } from './display.ts';
import { clearGroup, ground, placeObjects, terrain, villagerObjects } from './terrain.ts';

export type MapPlace = PlaceView;
/**
 * The settlement-v1 map: the legacy terrain with one low-poly mesh per Place by archetype, scaled by capacity and weathered
 * by condition and age; villagers by household; a flag on rule-governed places; and rings for the generation diff.
 */
export default function SettlementMap({ world, places: recorded, villagers = [], diff, year, subtitle, selected, select }: {
  world: World; places: MapPlace[]; villagers?: Villager[]; diff?: Map<string, DiffKind>; year?: number;
  subtitle: string; selected: string | null; select: (id: string) => void;
}) {
  // Plans abandoned before they ever stood are history, not buildings: the map draws only what stood (the place list keeps them).
  const places = useMemo(() => recorded.filter(place => !place.neverStood), [recorded]);
  const unbuilt = recorded.length - places.length;
  const mount = useRef<HTMLDivElement>(null);
  const labels = useRef(new Map<string, HTMLButtonElement>());
  const display = useRef({ places, villagers, diff, year, select, selected });
  display.current = { places, villagers, diff, year, select, selected };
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
    scene.add(new THREE.AmbientLight(0xffffff, 2.1), directional);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, -.5, 2.5);
    controls.enableRotate = false; controls.enableDamping = true; controls.minZoom = .85; controls.maxZoom = 3.5;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.update(); controls.saveState();
    commands.current = {
      zoom: direction => { camera.zoom = Math.max(.85, Math.min(3.5, camera.zoom * direction)); camera.updateProjectionMatrix(); },
      reset: () => controls.reset(),
    };
    // settlement-v1 worlds may leave the legacy site and path registers empty.
    const island = terrain({ ...world, sites: world.sites ?? {}, paths: world.paths ?? [] });
    const build = () => {
      const { places: shownPlaces, villagers: shownVillagers, diff: shownDiff, year: shownYear } = display.current;
      const group = placeObjects(shownPlaces, {
        wearOf: place => weathering(place.condition, shownYear !== undefined && typeof place.built === 'number' ? shownYear - place.built : 0, place.status),
        variationOf: place => placeVariation(place),
        ruled: new Set(shownPlaces.filter(place => place.access).map(place => place.id)), diff: shownDiff,
      });
      group.add(villagerObjects(shownVillagers));
      // What was actually drawn, for tests and assistive summaries: render families and villager figures in the scene.
      const families = new Set<string>();
      group.traverse(object => { if (typeof object.userData.family === 'string') families.add(object.userData.family); });
      container.dataset.families = [...families].sort().join(' ');
      container.dataset.villagers = String(shownVillagers.length);
      container.dataset.stalled = String(shownPlaces.filter(place => place.stalled).length);
      return group;
    };
    let shownSelected = display.current.selected;
    let shown = display.current.places, shownVillagers = display.current.villagers, shownDiff = display.current.diff, props = build();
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
      const hit = ray.intersectObjects(props.children, true)[0]?.object;
      if (hit?.userData.place) display.current.select(hit.userData.place);
    };
    renderer.domElement.addEventListener('pointerdown', pointerStart);
    renderer.domElement.addEventListener('pointerup', pointerEnd);
    const lastCamera = new THREE.Matrix4(), lastProjection = new THREE.Matrix4(), projected = new THREE.Vector3();
    let frame = 0;
    const render = () => {
      if (display.current.selected !== shownSelected) { shownSelected = display.current.selected; dirty = true; }
      if (display.current.places !== shown || display.current.villagers !== shownVillagers || display.current.diff !== shownDiff) {
        shown = display.current.places; shownVillagers = display.current.villagers; shownDiff = display.current.diff;
        clearGroup(props); props = build(); scene.add(props); dirty = true;
      }
      controls.update(); camera.updateMatrixWorld();
      const moved = !lastCamera.equals(camera.matrixWorld) || !lastProjection.equals(camera.projectionMatrix);
      if (dirty || moved) {
        dirty = false;
        lastCamera.copy(camera.matrixWorld); lastProjection.copy(camera.projectionMatrix);
        // Labels in priority order (selected, then standing places, then ruins); one that would overlap a label already
        // placed is hidden, so clustered sites show one readable label instead of a pile. Zooming in separates them.
        const boxes = labelOrder(shown, display.current.selected).flatMap(place => {
          const button = labels.current.get(place.id);
          if (!button) return [];
          const [x, z] = place.position;
          projected.set(x, Math.max(ground(x, z), -.2) + 1.6, z).project(camera);
          const left = (projected.x + 1) * width / 2, top = (1 - projected.y) * height / 2;
          button.style.left = left + 'px';
          button.style.top = top + 'px';
          const w = button.offsetWidth, h = button.offsetHeight;
          // translate(-50%, -120%) in the stylesheet.
          return [{ id: place.id, button, inView: Math.abs(projected.x) < .95 && Math.abs(projected.y) < .93, x: left - w / 2, y: top - h * 1.2, w, h }];
        });
        const visible = visibleLabels(boxes);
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
      clearGroup(island); clearGroup(props); renderer.dispose(); renderer.domElement.remove();
    };
  }, []);
  return <section className="panel terrain-panel chronicle-map" aria-label="Settlement map">
    <div className="panel-heading"><div className="panel-title"><MapIcon size={17}/><div><h2>Settlement map</h2><p>{subtitle}</p></div></div></div>
    <div ref={mount} className="terrain-body">
      {places.map(place => <button type="button" className="map-label" key={place.id} data-place={place.id} aria-pressed={place.id === selected}
        ref={element => { if (element) labels.current.set(place.id, element); else labels.current.delete(place.id); }}
        data-closed={place.status === 'damaged' || place.status === 'abandoned'} data-diff={diff?.get(place.id)} data-ruled={!!place.access}
        data-family={place.archetype} data-kind={place.kind?.id} data-stalled={!!place.stalled}
        data-founding={!!place.founding}
        title={'History of ' + place.name + ' (' + (place.kind ? place.kind.name + ', ' : '') + label(place.archetype) + ')' + (place.founding ? ' · a founding condition, not built by a decision' : '') + (place.stalled ? ' · stalled: ' + place.stalled.reason : '')}
        onClick={() => select(place.id)}>{place.access && <span aria-label="rule-governed">⚑ </span>}{place.stalled && <span aria-label="stalled site">⏸ </span>}{place.name}</button>)}
      <div className="map-controls"><button title="Zoom in" aria-label="Zoom in" onClick={() => commands.current.zoom(1.2)}><Plus size={15}/></button><button title="Zoom out" aria-label="Zoom out" onClick={() => commands.current.zoom(1 / 1.2)}><Minus size={15}/></button><button title="Reset camera" aria-label="Reset camera" onClick={() => commands.current.reset()}><Crosshair size={14}/></button></div>
    </div>
    <div className="panel-footer map-key"><span>{places.length} places{unbuilt > 0 ? ' (+' + unbuilt + ' plans never built, in the list)' : ''} · {villagers.length} villagers{places.some(place => place.stalled) ? ' · ' + places.filter(place => place.stalled).length + ' stalled' : ''} · click a place for its history</span>
      <span className="map-legend"><i className="legend-rule"/> rule-governed <i className="legend-stalled"/> stalled{diff && <><i className="legend-new"/> new <i className="legend-damaged"/> damaged <i className="legend-abandoned"/> abandoned</>}</span></div>
  </section>;
}
