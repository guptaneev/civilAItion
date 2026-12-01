import { expect, test } from '@playwright/test';
import type { Projection } from '../../packages/contracts/index.ts';
import { residents } from '../../packages/contracts/residents.ts';
import { openRecording } from '../../packages/scenarios/recording.ts';
import { atSlot, findRoute, openSlot } from '../../packages/sim/navigation.ts';

test('visible map animates four committed travelers with construction and route diagnostics', async ({ page, browser, request }, info) => {
  const path = '/api/v1/saves/riverbank-demo/snapshot';
  const fixture: Projection = await (await request.get(path)).json();
  const world = structuredClone(openRecording().find(scene => scene.number === 37)!.state);
  const destinations = new Set<string>();
  for (const id of residents) {
    const actor = world.actors[id];
    actor.route = null;
    actor.work = null;
    const place = Object.values(world.sites).find(site => site.id !== actor.site && !destinations.has(site.id) && openSlot(world, site.id, id) >= 0)!;
    destinations.add(place.id);
    const route = findRoute(world, actor.site, place.id)!;
    const slot = openSlot(world, place.id, id);
    actor.route = {
      from: actor.site, to: place.id, start: world.minute, end: world.minute + route.minutes, slot, receipt: 'benchmark:' + id,
      points: [atSlot(world.sites[actor.site].point, actor.slot), ...route.points.slice(1, -1), atSlot(place.point, slot)],
    };
  }
  fixture.world = world;
  await page.route('**' + path, route => route.fulfill({ json: fixture }));
  await page.addInitScript(() => {
    class ControlledEvents extends EventTarget {
      trigger: EventListener;
      constructor() {
        super();
        this.trigger = event => this.dispatchEvent(new MessageEvent('projection', { data: (event as CustomEvent<string>).detail }));
        window.addEventListener('fixture:projection', this.trigger);
      }
      close() { window.removeEventListener('fixture:projection', this.trigger); }
    }
    Object.defineProperty(window, 'EventSource', { value: ControlledEvents });
  });
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto('/#/studio');
  await page.locator('.map-actor').first().waitFor({ state: 'visible' });
  await page.getByRole('button', { name: 'Show navigation diagnostics' }).click();
  await page.getByLabel('Playback speed').selectOption('0');
  const next = { ...fixture, revision: fixture.revision + 1, world: { ...world, minute: world.minute + 25 } };
  const frame = await page.evaluate(async update => {
    const locations = () => [...document.querySelectorAll<HTMLElement>('.map-actor')].map(pin => pin.style.left + '/' + pin.style.top);
    const startPositions = locations();
    const warm = performance.now() + 200;
    while (performance.now() < warm) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    window.dispatchEvent(new CustomEvent('fixture:projection', { detail: update }));
    const times = await new Promise<number[]>(resolve => {
      const times: number[] = [];
      const add = (time: number) => {
        times.push(time);
        if (time - times[0] > 1_550) resolve(times);
        else requestAnimationFrame(add);
      };
      requestAnimationFrame(add);
    });
    const durations = times.slice(1).map((time, index) => time - times[index]);
    const sorted = [...durations].sort((left, right) => left - right);
    return {
      moved: locations().filter((position, index) => position !== startPositions[index]).length,
      fps: durations.length / ((times.at(-1)! - times[0]) / 1000),
      p95FrameMs: sorted[Math.floor(sorted.length * 0.95)],
      slowFrames: durations.filter(duration => duration > 1000 / 30).length,
      sampleMs: times.at(-1)! - times[0],
    };
  }, JSON.stringify(next));
  expect(frame.moved).toBe(4);
  const result = { engine: 'Chromium ' + browser.version(), viewport: { width: 1366, height: 900 }, ...frame };
  await info.attach('map-frame-report', { body: JSON.stringify(result), contentType: 'application/json' });
  console.log('Map frame sample', JSON.stringify(result));
});
