import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildServer } from '../apps/server/index.ts';
import type { PeopleResponse } from '../packages/contracts/settlement.ts';
import type { PlacesView } from '../apps/viewer/api.ts';
import { footprintGap, freeSpot, pushOut, routeAround, routeLength, settleOrder, settlementLayout, workSpot } from '../apps/viewer/maplayout.ts';
import type { Footprint } from '../apps/viewer/maplayout.ts';
import { householdMarkers, villagerLayout } from '../apps/viewer/play.ts';
import { placeStyles, settlementProps, walkersFor } from '../apps/viewer/props3d.ts';
import { Crowd, maxStep, walkSpeed, walkerSpacing } from '../apps/viewer/scene3d.ts';
import type { Walker } from '../apps/viewer/scene3d.ts';

// Polish (map): every place has a footprint and no two intersect; a place keeps its spot as the years pass; villagers
// never stand in a building, keep apart and walk at a steady pace whatever the distance or the frame rate.

const overlapping = (feet: Footprint[]) => {
  const pairs: string[] = [];
  for (let i = 0; i < feet.length; i++) for (let j = i + 1; j < feet.length; j++) {
    if (Math.hypot(feet[i].x - feet[j].x, feet[i].z - feet[j].z) < feet[i].r + feet[j].r - 1e-6) pairs.push(feet[i].id + ' / ' + feet[j].id);
  }
  return pairs;
};
const place = (id: string, x: number, z: number, extra: Partial<PlacesView['places'][number]> = {}) => ({ id, name: id, archetype: 'dwelling' as const, zone: 'clearing',
  position: [x, z] as [number, number], status: 'in_use' as const, condition: 1, capacity: 4, owners: [], access: null, built: 1, threads: 0, kind: null, stalled: null,
  purpose: '', founding: false, neverStood: false, ...extra });

test('overlap resolution: footprints never intersect, a free spot is kept, the result is deterministic', () => {
  // Five places recorded on top of each other.
  const places = [place('place:10:1', 0, 0), place('place:11:1', .3, .2, { archetype: 'store', capacity: 24 }), place('place:12:1', -.2, .4, { archetype: 'workshop' }),
    place('place:13:1', .1, -.3, { archetype: 'hall', capacity: 12 }), place('place:14:1', 9, -9)];
  const styles = placeStyles(places, 30);
  const layout = settlementLayout(places, styles);
  assert.deepEqual(overlapping(layout.footprints), []);
  for (let i = 0; i < layout.footprints.length; i++) for (let j = i + 1; j < layout.footprints.length; j++) {
    const a = layout.footprints[i], b = layout.footprints[j];
    assert.ok(Math.hypot(a.x - b.x, a.z - b.z) >= a.r + b.r + footprintGap - 1e-3, 'a clear gap between ' + a.id + ' and ' + b.id);
  }
  assert.deepEqual(layout.positions.get('place:10:1'), [0, 0], 'the first place keeps its recorded spot');
  assert.deepEqual(layout.positions.get('place:14:1'), [9, -9], 'a place with room keeps its recorded spot');
  assert.deepEqual(settlementLayout(places, styles), layout, 'same input, same layout');
  // Settled in a fixed order (build year, then creation), whatever order the list comes in.
  assert.deepEqual(settlementLayout([...places].reverse(), styles).positions, layout.positions);
  assert.deepEqual(settleOrder([place('place:9:1', 0, 0, { built: null }), place('place:20:1', 0, 0, { built: 3 }), place('place:camp:h-a', 0, 0, { built: 0 })]).map(item => item.id),
    ['place:camp:h-a', 'place:20:1', 'place:9:1']);
  // Placing a new building never moves what already stood.
  const later = settlementLayout([...places, place('place:40:1', .1, .1, { built: 60 })], placeStyles([...places, place('place:40:1', .1, .1, { built: 60 })], 60));
  for (const item of places) assert.deepEqual(later.positions.get(item.id), layout.positions.get(item.id));
  assert.equal(freeSpot(0, 0, 1, [{ id: 'a', x: 0, z: 0, r: 1, family: 'dwelling', solid: true }], 7)?.length, 2);
});

test('walkers: routes go round buildings, homes and work spots are outside them, workers of one place stand apart', () => {
  const block: Footprint = { id: 'b', x: 5, z: 0, r: 1.5, family: 'store', solid: true };
  const route = routeAround([0, 0], [10, 0], [block]);
  assert.ok(route.length > 2, 'a detour round the building in the way');
  for (let n = 1; n < route.length; n++) for (let k = 0; k <= 20; k++) {
    const x = route[n - 1][0] + (route[n][0] - route[n - 1][0]) * k / 20, z = route[n - 1][1] + (route[n][1] - route[n - 1][1]) * k / 20;
    assert.ok(Math.hypot(x - block.x, z - block.z) >= block.r - .05, 'the route stays outside the footprint');
  }
  assert.deepEqual(routeAround([0, 0], [10, 3], []), [[0, 0], [10, 3]]);
  const spots = Array.from({ length: 10 }, (_, k) => workSpot(block, k));
  for (const spot of spots) assert.ok(Math.hypot(spot[0] - block.x, spot[1] - block.z) > block.r);
  for (let i = 0; i < spots.length; i++) for (let j = i + 1; j < spots.length; j++) assert.ok(Math.hypot(spots[i][0] - spots[j][0], spots[i][1] - spots[j][1]) > walkerSpacing);
  assert.deepEqual(pushOut(5, 0, [block], .3), [5, 1.8]);
});

test('walker speed is bounded: steady pace over any distance, a capped clock step, smooth year changes', () => {
  for (const distance of [2, 8, 30]) {
    const walker: Walker = { id: 'w' + distance, color: '#fff', child: false, elder: false, home: [0, 0], work: [distance, 0], seed: .37 };
    let fastest = 0, moved = false;
    for (let t = 0; t < 200; t += .05) {
      const a = Crowd.at(walker, t), b = Crowd.at(walker, t + .05);
      fastest = Math.max(fastest, Math.hypot(b.x - a.x, b.z - a.z) / .05);
      moved ||= a.x > distance - .01;
    }
    assert.ok(moved, 'reaches work ' + distance + ' away');
    assert.ok(fastest <= walkSpeed * 1.02, 'never faster than walking pace (' + fastest.toFixed(2) + ' at ' + distance + ' units)');
  }
  // A children's loop is slower than walking.
  const child: Walker = { id: 'c', color: '#fff', child: true, elder: false, home: [0, 0], work: null, seed: .2 };
  for (let t = 0; t < 30; t += .05) { const a = Crowd.at(child, t), b = Crowd.at(child, t + .05); assert.ok(Math.hypot(b.x - a.x, b.z - a.z) / .05 <= walkSpeed); }
  // A frame after a hidden tab (10 seconds) advances the clock by one capped step only.
  const crowd = new Crowd(8);
  crowd.set([{ id: 'w', color: '#fff', child: false, elder: false, home: [0, 0], work: [20, 0], seed: .5 }]);
  crowd.update(1000, true); const before = crowd.clock;
  crowd.update(11_000, true);
  assert.ok(crowd.clock - before <= maxStep + 1e-9);
  // A year change that moves someone across the map fades them out and in rather than sprinting there.
  const start = crowd.where('w')!;
  crowd.set([{ id: 'w', color: '#fff', child: false, elder: false, home: [-20, -10], work: null, seed: .5 }]);
  let at = 11_000, fastest = 0, last = start;
  for (let n = 0; n < 60; n++) {
    at += 16; crowd.update(at, true);
    const now = crowd.where('w')!;
    if (now.scale > .05 && last.scale > .05) fastest = Math.max(fastest, Math.hypot(now.x - last.x, now.z - last.z) / .016);
    last = now;
  }
  assert.ok(fastest <= walkSpeed * 2.5, 'no teleport-sprint across the map (' + fastest.toFixed(1) + ' units/s)');
  assert.ok(Math.hypot(last.x + 20, last.z + 10) < .5 && last.scale > .99, 'ends at the new home, fully shown');
  crowd.dispose();
  // Positions keep people apart and out of buildings, deterministically.
  const crowded: Walker[] = Array.from({ length: 6 }, (_, n) => ({ id: 'p' + n, color: '#fff', child: false, elder: true, home: [n * .1, 0] as [number, number], work: null, seed: n / 6 }));
  const feet: Footprint[] = [{ id: 'h', x: 0, z: -1, r: .9, family: 'dwelling', solid: true }];
  const spots = Crowd.positions(crowded, 3, feet);
  assert.deepEqual(spots, Crowd.positions(crowded, 3, feet));
  for (const spot of spots) assert.ok(Math.hypot(spot.x - 0, spot.z + 1) >= .9, 'outside the house');
  let closest = Infinity;
  for (let i = 0; i < spots.length; i++) for (let j = i + 1; j < spots.length; j++) closest = Math.min(closest, Math.hypot(spots[i].x - spots[j].x, spots[i].z - spots[j].z));
  assert.ok(closest > walkerSpacing * .6, 'spread apart (' + closest.toFixed(2) + ')');
});

// The three curated runs, read from a copy of the local database they were imported into (replaying the recordings
// from scratch takes minutes). Skipped where there is no local database.
const local = new URL('../.data/local.sqlite', import.meta.url).pathname;
test('curated runs: no drawn place overlaps another, places hold still across years, no villager starts inside a building', { skip: !existsSync(local) && 'no .data/local.sqlite' }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'polish-map-'));
  copyFileSync(local, join(directory, 'map.sqlite'));
  const transport: typeof fetch = async () => { throw new Error('no provider calls'); };
  const server = buildServer({ database: join(directory, 'map.sqlite'), transport, public: { origin: 'https://civil.test', recordings: join(directory, 'none') } });
  try {
    const get = async <T>(url: string) => {
      const response = await server.app.inject({ url: '/api/v1' + url, headers: { host: 'civil.test' } });
      assert.equal(response.statusCode, 200, url + ': ' + response.body);
      return response.json() as T;
    };
    const runs = (await get<{ saves: { id: string }[] }>('/saves')).saves.map(save => save.id).filter(id => id.startsWith('starter-'));
    assert.ok(runs.length >= 3, 'the three curated runs: ' + runs.join(', '));
    for (const run of runs) {
      const spots = new Map<string, [number, number]>();
      let moved = 0, kept = 0;
      for (const year of [5, 15, 25, 40, 60, 80, 100]) {
        const views = await get<PlacesView>('/saves/' + run + '/places?year=' + year);
        const people = await get<PeopleResponse>('/saves/' + run + '/people?year=' + year);
        const drawn = views.places.filter(item => !item.neverStood);
        const styles = placeStyles(drawn, views.year);
        const layout = settlementLayout(drawn, styles);
        assert.deepEqual(overlapping(layout.footprints), [], run + ' year ' + year);
        // Standing buildings stay put from year to year (a site may slide when a building claims its ground first).
        for (const item of drawn) {
          if (item.status !== 'in_use' && item.status !== 'abandoned') continue;
          const at = layout.positions.get(item.id)!, was = spots.get(item.id);
          if (was) { if (Math.hypot(at[0] - was[0], at[1] - was[1]) > .01) moved++; else kept++; }
          spots.set(item.id, at);
        }
        const villagers = villagerLayout(people.people, people.households, drawn, {});
        const walkers = walkersFor(villagers, drawn, layout);
        for (const walker of walkers) for (const foot of layout.footprints) {
          if (!foot.solid) continue;
          assert.ok(Math.hypot(walker.home[0] - foot.x, walker.home[1] - foot.z) >= foot.r, run + ' year ' + year + ': ' + walker.id + ' home inside ' + foot.id);
          if (walker.work) assert.ok(Math.hypot(walker.work[0] - foot.x, walker.work[1] - foot.z) >= foot.r, walker.id + ' works inside ' + foot.id);
        }
        for (const walker of walkers) if (walker.route) assert.ok(routeLength(walker.route) < 80, 'a sensible route');
        // The same snapshot draws the same props.
        const markers = householdMarkers(people.households, villagers, drawn);
        const a = settlementProps(drawn, { year: views.year, households: markers, layout }), b = settlementProps(drawn, { year: views.year, households: markers, layout });
        assert.deepEqual(a.group.children.map(child => child.position.toArray()), b.group.children.map(child => child.position.toArray()));
      }
      assert.ok(moved <= Math.max(1, kept * .05), run + ': standing buildings keep their spots (' + moved + ' moved, ' + kept + ' kept)');
    }
  } finally { await server.app.close(); rmSync(directory, { recursive: true, force: true }); }
});
