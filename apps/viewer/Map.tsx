import { Crosshair, Map as MapIcon, Minus, Plus, RotateCcw, Route } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { residents } from '../../packages/contracts/residents.ts';
import type { Resident, World, WorldEvent } from '../../packages/contracts/index.ts';
import { actorPosition, carriedSupplies, chronicleObjects, clearGroup, navigationOverlay, objects, person, shotToken, terrain } from './terrain.ts';
import { CanvasTerrain } from './CanvasTerrain.ts';
import type { Selection } from './display.ts';

type SnapshotEvent = Omit<WorldEvent, 'change'>;
const take = (event: SnapshotEvent) => event.snapshot || event.title === 'Chronicle message';

export default function MapView({ world, revision, animate, pace, inspect, events = [] }: {
  world: World; revision: number; animate: boolean; pace: number; inspect: (selection: Selection) => void; events?: SnapshotEvent[];
}) {
  const [showNavigation, setShowNavigation] = useState(false);
  const [replay, setReplay] = useState(0);
  const [chosen, setChosen] = useState('');
  const moments = events.filter(take);
  const focus = moments.find(event => event.id === chosen)
    ?? moments.find(event => event.snapshot?.kind === 'exchange')
    ?? moments.find(event => event.snapshot?.kind === 'build')
    ?? moments[0];
  const mount = useRef<HTMLDivElement>(null);
  const labels = useRef(new Map<string, HTMLButtonElement>());
  const pins = useRef(new Map<string, HTMLButtonElement>());
  const display = useRef({ world, revision, animate, pace, inspect, showNavigation, replay, focus });
  display.current = { world, revision, animate, pace, inspect, showNavigation, replay, focus };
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
    const ambient = new THREE.AmbientLight(0xffffff, 2.1);
    const directional = new THREE.DirectionalLight(0xffefd3, 1.05);
    directional.position.set(-15, 28, 22);
    scene.add(ambient, directional);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, -.5, 2.5);
    controls.enableRotate = false; controls.enableDamping = true; controls.minZoom = .85; controls.maxZoom = 3.5;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
    controls.update(); controls.saveState();
    commands.current = {
      zoom: direction => { camera.zoom = Math.max(.85, Math.min(3.5, camera.zoom * direction)); camera.updateProjectionMatrix(); },
      reset: () => controls.reset(),
    };
    let last = display.current, width = 1, height = 1, dirty = true;
    const makeObjects = (view: World) => view.chronicle ? chronicleObjects(view) : objects(view);
    let island = terrain(last.world), props = makeObjects(last.world);
    let token: THREE.Group | undefined;
    let lead: Resident | undefined, recipient: Resident | undefined;
    const figures = new Map(residents.map(id => [id, person(last.world.actors[id])]));
    let overlay = navigationOverlay(last.world);
    const cargo = new Map(residents.map(id => [id, carriedSupplies(last.world.actors[id])]));
    for (const [id, figure] of figures) figure.add(cargo.get(id)!);
    scene.add(island, props, overlay, ...figures.values());
    const observer = new ResizeObserver(() => {
      width = Math.max(1, container.clientWidth); height = Math.max(1, container.clientHeight);
      const aspect = width / height, halfWidth = Math.max(34, 19.5 * aspect);
      camera.left = -halfWidth; camera.right = halfWidth; camera.top = halfWidth / aspect; camera.bottom = -halfWidth / aspect;
      camera.updateProjectionMatrix(); renderer.setSize(width, height); dirty = true;
    });
    observer.observe(container);
    const keyMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const cursor = new THREE.Vector2(), ray = new THREE.Raycaster();
    let startX = 0, startY = 0;
    const pointerStart = (event: PointerEvent) => { startX = event.clientX; startY = event.clientY; };
    const pointerEnd = (event: PointerEvent) => {
      if (Math.hypot(event.clientX - startX, event.clientY - startY) > 6) return;
      const bounds = renderer.domElement.getBoundingClientRect();
      cursor.set((event.clientX - bounds.x) / bounds.width * 2 - 1, -(event.clientY - bounds.y) / bounds.height * 2 + 1);
      ray.setFromCamera(cursor, camera);
      const hit = ray.intersectObjects([...figures.values()], true)[0]?.object;
      if (hit?.parent?.userData.resident) display.current.inspect({ type: 'resident', id: hit.parent.userData.resident });
    };
    renderer.domElement.addEventListener('pointerdown', pointerStart);
    renderer.domElement.addEventListener('pointerup', pointerEnd);
    let frame = 0, start = 0, previous = last.world;
    const lastCamera = new THREE.Matrix4(), lastProjection = new THREE.Matrix4();
    const projected = new THREE.Vector3();
    const render = (time: number) => {
      const current = display.current;
      const replayed = current.replay !== last.replay;
      if (replayed || current.revision !== last.revision || current.world.seed !== last.world.seed || current.world.variant !== last.world.variant) {
        previous = last.world;
        if (current.world.seed !== last.world.seed || current.world.variant !== last.world.variant) { clearGroup(island); island = terrain(current.world); scene.add(island); }
        clearGroup(props); props = makeObjects(current.world); scene.add(props);
        clearGroup(overlay); overlay = navigationOverlay(current.world); scene.add(overlay);
        for (const [id, figure] of figures) {
          const pack = carriedSupplies(current.world.actors[id]);
          clearGroup(cargo.get(id)!);
          cargo.set(id, pack);
          figure.add(pack);
        }
        start = !keyMotion.matches && (replayed || current.animate && current.revision === last.revision + 1 &&
          current.world.seed === last.world.seed) ? time : 0;
        if (token) { clearGroup(token); token = undefined; }
        lead = current.focus?.actor;
        recipient = current.focus?.snapshot?.to ?? current.focus?.audience?.find(id => id !== lead);
        if (start && lead && recipient && (current.focus?.snapshot?.kind === 'exchange' || current.focus?.title === 'Chronicle message')) {
          token = shotToken(current.focus.snapshot?.kind === 'exchange');
          scene.add(token);
        }
        last = current; dirty = true;
      }
      const amount = start ? Math.min(1, (time - start) / (current.world.chronicle ? 920 : Math.max(300, display.current.pace * .70))) : 1;
      const minute = previous.minute + (current.world.minute - previous.minute) * amount;
      controls.update(); camera.updateMatrixWorld();
      const cameraMoved = !lastCamera.equals(camera.matrixWorld) || !lastProjection.equals(camera.projectionMatrix);
      if (!dirty && !cameraMoved && !start && overlay.visible === current.showNavigation) { frame = requestAnimationFrame(render); return; }
      dirty = false;
      overlay.visible = current.showNavigation;
      if (amount === 1) start = 0;
      if (token && lead && recipient) {
        token.visible = amount < 1;
        const a = actorPosition(current.world, lead, minute), b = actorPosition(current.world, recipient, minute);
        token.position.set(a[0] + (b[0] - a[0]) * amount, a[1] + (b[1] - a[1]) * amount + 1.3 + Math.sin(amount * Math.PI) * 2.1,
          a[2] + (b[2] - a[2]) * amount);
        token.rotation.y = amount * Math.PI * 2;
      }
      if (current.world.chronicle && current.focus?.snapshot?.kind === 'build') {
        for (const building of props.children) if (building.userData.practice === current.focus.snapshot.practice) {
          building.scale.y = Math.max(.12, amount);
        }
      }
      lastCamera.copy(camera.matrixWorld);
      lastProjection.copy(camera.projectionMatrix);
      for (const [id, figure] of figures) {
        const [x, y, z] = actorPosition(current.world, id, minute, amount < 1 ? previous.actors[id] : undefined);
        const [tx, , tz] = actorPosition(current.world, id, minute + .12, amount < 1 ? previous.actors[id] : undefined);
        const gesture = current.world.chronicle && amount < 1 && (id === lead || id === recipient)
          ? Math.abs(Math.sin(amount * Math.PI * 3)) * .25 : 0;
        figure.position.set(x, y + .09 + gesture, z);
        if (Math.hypot(tx - x, tz - z) > .001) figure.rotation.y = Math.atan2(tx - x, tz - z);
        figure.visible = !current.world.unavailable.includes(id) && current.world.chronicle?.collapseYear == null;
        const pin = pins.current.get(id);
        if (pin) {
          projected.set(x, y + 1.0 + gesture, z).project(camera);
          pin.style.left = (projected.x + 1) * width / 2 + 'px';
          pin.style.top = (1 - projected.y) * height / 2 + 'px';
          pin.style.visibility = figure.visible && Math.abs(projected.x) < .94 && Math.abs(projected.y) < .94 ? 'visible' : 'hidden';
        }
      }
      for (const site of Object.values(current.world.sites)) {
        const button = labels.current.get(site.id);
        if (!button) continue;
        projected.set(...site.point).project(camera);
        button.style.left = (projected.x + 1) * width / 2 + 'px';
        button.style.top = (1 - projected.y) * height / 2 + 'px';
        button.style.visibility = Math.abs(projected.x) < .91 && Math.abs(projected.y) < .89 ? 'visible' : 'hidden';
      }
      renderer.render(scene, camera);
      frame = requestAnimationFrame(render);
    };
    frame = requestAnimationFrame(render);
    return () => {
      cancelAnimationFrame(frame); observer.disconnect(); controls.dispose();
      clearGroup(island); clearGroup(props); clearGroup(overlay); for (const figure of figures.values()) clearGroup(figure);
      if (token) clearGroup(token);
      renderer.dispose(); renderer.domElement.remove();
    };
  }, []);
  const chronicle = world.chronicle;
  return <section className={'panel terrain-panel' + (chronicle ? ' chronicle-map' : '')} aria-label={chronicle ? 'Settlement snapshot' : 'World map'}>
    <div className="panel-heading"><div className="panel-title"><MapIcon size={17}/><div>
      <h2>{chronicle ? 'Settlement snapshot' : 'World map'}</h2>
      <p>{chronicle ? 'Year ' + chronicle.year + ' · Generation ' + (chronicle.generation + 1) : 'Committed positions and site conditions'}</p>
    </div></div>{chronicle ? <button type="button" className="button ghost" disabled={!focus} onClick={() => setReplay(n => n + 1)}>
      <RotateCcw size={14}/> Replay moment</button> : <span className="map-live-tag"><span/> {world.weather === 'rain' ? 'Raining' : world.weather === 'warning' ? 'Rain warning' : 'Clear skies'}</span>}</div>
    <div ref={mount} className="terrain-body">
      {!chronicle && Object.values(world.sites).map(site => <button type="button" className="map-label" key={site.id} ref={element => { if (element) labels.current.set(site.id, element); else labels.current.delete(site.id); }} data-closed={world.blocked.includes(site.id)} title={world.blocked.includes(site.id) ? site.name + ' is closed' : 'Inspect ' + site.name}
        onClick={() => inspect({ type: 'site', id: site.id })}>{site.name}</button>)}
      {residents.map(id => <button type="button" className="map-actor" key={id} ref={element => { if (element) pins.current.set(id, element); else pins.current.delete(id); }}
        style={{ '--resident': world.actors[id].color } as React.CSSProperties} data-message={Object.values(world.messages).some(message => message.delivery[id] === world.minute)} title={'Inspect ' + world.actors[id].name} aria-label={'Inspect ' + world.actors[id].name + ' on the map'}
        onClick={() => inspect({ type: 'resident', id })}>{world.actors[id].name[0]}</button>)}
      <div className="map-controls">{!chronicle && <button title="Show navigation diagnostics" aria-label="Show navigation diagnostics" aria-pressed={showNavigation} onClick={() => setShowNavigation(value => !value)}><Route size={15}/></button>}<button title="Zoom in" aria-label="Zoom in" onClick={() => commands.current.zoom(1.2)}><Plus size={15}/></button><button title="Zoom out" aria-label="Zoom out" onClick={() => commands.current.zoom(1 / 1.2)}><Minus size={15}/></button><button title="Reset camera" aria-label="Reset camera" onClick={() => commands.current.reset()}><Crosshair size={14}/></button></div>
    </div>
    <div className="panel-footer map-key">{residents.map(id => <button type="button" key={id} onClick={() => inspect({ type: 'resident', id })}><i style={{ background: world.actors[id].color }}/>{world.actors[id].name}</button>)}<span>{chronicle ? 'Snapshot reconstruction' : showNavigation ? 'Green occupied · amber reserved · purple structure' : 'Orthographic'}</span></div>
    {chronicle && focus && <div className="snapshot-caption">
      {moments.length > 1 && <select aria-label="Snapshot moment" value={focus.id} onChange={event => { setChosen(event.target.value); setReplay(n => n + 1); }}>
        {moments.map(event => <option key={event.id} value={event.id}>{event.title} · {event.actor ? world.actors[event.actor].name : 'World'}</option>)}
      </select>}
      <p>{focus.snapshot && focus.snapshot.year !== chronicle.year ? 'Year ' + focus.snapshot.year + ' · ' : ''}{focus.detail}</p>
    </div>}
  </section>;
}
