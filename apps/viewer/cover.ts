import * as THREE from 'three';
import type { PeopleResponse } from '../../packages/contracts/settlement.ts';
import type { PlacesView } from './api.ts';
import { householdMarkers, villagerLayout } from './play.ts';
import { settlementProps } from './props3d.ts';
import { bake, Crowd, Environment, skyColors } from './scene3d.ts';
import { walkersFor } from './SettlementMap.tsx';
import { ground } from './terrain.ts';
import { clearGroup } from './terrain.ts';

// Gallery covers: the same scene the run page opens on, rendered once to an image on a shared offscreen renderer.

let shared: { renderer: THREE.WebGLRenderer; environment: Environment } | null = null;
let queue: Promise<unknown> = Promise.resolve();
const cacheKey = (id: string, head: number, season: number) => 'civil:cover:v2:' + id + '@' + head + ':' + season;
export function cachedCover(id: string, head: number, season: number) {
  try { return sessionStorage.getItem(cacheKey(id, head, season)); } catch { return null; }
}
/** Renders one settlement to a JPEG data URL (queued: one cover at a time on one WebGL context). */
export function renderCover(id: string, head: number, places: PlacesView, people: PeopleResponse, season: number, size = { width: 880, height: 560 }): Promise<string> {
  const cached = cachedCover(id, head, season);
  if (cached) return Promise.resolve(cached);
  const job = queue.then(() => draw(places, people, season, size)).then(url => { try { sessionStorage.setItem(cacheKey(id, head, season), url); } catch { /* Full or blocked storage: render again next time. */ } return url; });
  queue = job.catch(() => undefined);
  return job;
}
function draw(views: PlacesView, people: PeopleResponse, season: number, size: { width: number; height: number }) {
  if (!shared) {
    const canvas = document.createElement('canvas');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'low-power' });
    renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1.05; renderer.outputColorSpace = THREE.SRGBColorSpace;
    shared = { renderer, environment: new Environment('low') };
  }
  const { renderer, environment } = shared;
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
  renderer.setSize(size.width, size.height, false);
  const places = views.places.filter(place => !place.neverStood);
  const villagers = villagerLayout(people.people, people.households, places, {});
  const households = householdMarkers(people.households, villagers, places);
  const built = settlementProps(places, { year: views.year, households, quality: 'low' });
  environment.setCleared(built.cleared);
  environment.setSeason(season);
  environment.setWeather({ snow: false, rain: false, flood: 0 });
  environment.particles.emitters = built.smoke;
  const crowd = new Crowd();
  crowd.set(walkersFor(villagers, places));
  const scene = new THREE.Scene();
  const [top, bottom] = skyColors(season);
  const sky = document.createElement('canvas'); sky.width = 2; sky.height = 256;
  const paint = sky.getContext('2d');
  if (paint) { const gradient = paint.createLinearGradient(0, 0, 0, 256); gradient.addColorStop(0, top); gradient.addColorStop(1, bottom); paint.fillStyle = gradient; paint.fillRect(0, 0, 2, 256); }
  const background = new THREE.CanvasTexture(sky); background.colorSpace = THREE.SRGBColorSpace;
  scene.background = background;
  scene.add(environment.group, built.group, crowd.group);
  const { baked } = bake(built.group);
  if (baked) scene.add(baked.mesh);
  // Frame the settlement as the run page does.
  const aspect = size.width / size.height, half = Math.max(30, 19.5 * aspect);
  const camera = new THREE.OrthographicCamera(-half, half, half / aspect, -half / aspect, .1, 400);
  const standing = places.filter(place => place.status !== 'planned');
  const xs = standing.map(place => place.position[0]), zs = standing.map(place => place.position[1]);
  const cx = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 4, cz = zs.length ? (Math.min(...zs) + Math.max(...zs)) / 2 : -2;
  const extent = xs.length ? Math.max(Math.max(...xs) - Math.min(...xs), (Math.max(...zs) - Math.min(...zs)) * 1.4) : 20;
  const target = new THREE.Vector3(cx, Math.max(ground(cx, cz), -.2), cz);
  camera.position.copy(target).add(new THREE.Vector3(29, 55.5, 59.5)); camera.lookAt(target);
  camera.zoom = Math.max(1, Math.min(2.2, 58 / (extent + 14))) * .98; camera.updateProjectionMatrix();
  environment.update(12_500, false, camera.zoom * size.height / (camera.top - camera.bottom) * renderer.getPixelRatio());
  crowd.update(4_000, true);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL('image/jpeg', .86);
  // Leave the shared environment for the next cover; dispose this settlement's own objects.
  environment.group.removeFromParent();
  if (baked) { baked.mesh.geometry.dispose(); (baked.mesh.material as THREE.Material).dispose(); }
  clearGroup(built.group); crowd.dispose(); background.dispose();
  return url;
}
