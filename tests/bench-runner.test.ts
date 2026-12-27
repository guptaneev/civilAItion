import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { busy, runCell } from '../packages/bench/cell.ts';
import type { CellOptions, Progress, Task } from '../packages/bench/cell.ts';
import { readStatus } from '../packages/bench/cli.ts';
import { lock, locked, paths, readJson, writeJson } from '../packages/bench/files.ts';
import { accountProblem, crashRetries, Daemon, processEnvironment, timing } from '../packages/bench/queue.ts';
import type { DaemonOptions, Handle, State } from '../packages/bench/queue.ts';
import { apiReserveFor, benchCells, benchProfile, configuration, limits, mixedSeats, models, scenarioOrder, selected, setupFor, uses } from '../packages/bench/spec.ts';
import type { Cell } from '../packages/bench/spec.ts';
import { capacity, trim, Usage, week } from '../packages/bench/usage.ts';
import { foundingOf, foundWorlds, loadWorld, mismatch, worldDigest, worldFile } from '../packages/bench/worlds.ts';
import { benchProblem } from '../apps/server/settlement.ts';
import { initialSettlement } from '../packages/sim/settlement.ts';
import { fakeApi, fakeKey, fakePlan } from './fixtures/bench-child.ts';
import { Store } from '../packages/store/index.ts';

// The bench runner with no network: the queue against a made-up clock and made-up runs, single runs against the fake
// backends, and one real daemon with real processes that is killed half-way.

const all = benchCells(), byId = (id: string) => all.find(cell => cell.id === id)!;
const root = mkdtempSync(join(tmpdir(), 'civil-bench-')), worlds = join(root, 'worlds');
before(async () => { assert.deepEqual((await foundWorlds({ directory: worlds, server: { anthropic: { key: fakeKey, ...fakeApi() } } })).failed, []); });
after(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));
let folders = 0;
const folder = () => { const directory = join(root, 'bench-' + ++folders); mkdirSync(join(directory, 'runs'), { recursive: true }); return directory; };

// ---------------------------------------------------------------- the spec

test('the grid has every block, names each configuration once and counts shared runs in both blocks', () => {
  const counts = (block: string) => all.filter(cell => cell.blocks.includes(block)).length;
  assert.deepEqual(['gate', 'pilot', 'pilot-route', 'core-opus', 'core-sonnet', 'core-fable', 'core-haiku', 'prompts-sonnet', 'mixed', 'prompts-haiku', 'persona', 'persona-plan', 'route-controls', 'route-fill', 'prompts-haiku-plan', 'century-plan', 'probes', 'scripted', 'scripted-choose', 'scripted-test'].map(counts), [3, 4, 3, 15, 15, 15, 15, 12, 4, 27, 7, 5, 7, 6, 18, 6, 12, 12, 18, 30]);
  // The two added scripts came last, so every earlier cell keeps its place in the queue.
  assert.deepEqual(all.slice(-48).map(cell => cell.blocks), [...Array(18).fill(['scripted-choose']), ...Array(30).fill(['scripted-test'])]);
  assert.ok(all.slice(-36).every(cell => cell.pool === 'api' && cell.agents.every(agent => agent.route === 'scripted' && cell.id === ['scripted', agent.model, cell.scenario, cell.seed].join('-'))));
  assert.equal(new Set(all.map(configuration)).size, all.length);
  assert.deepEqual(byId('core-haiku-divided-founders-1').blocks, ['gate', 'pilot', 'core-haiku']);
  // The plan pool after the gate and pilot: ten Opus runs (seeds 1 to 3 everywhere, one of seed 4), nine Sonnet, the rest.
  const order = all.filter(cell => cell.pool === 'plan' && !cell.blocks.some(block => /gate|pilot/.test(block))).map(cell => cell.blocks[0]);
  assert.deepEqual([order.slice(0, 10), order.slice(10, 18), order.slice(18, 23)].map(part => [...new Set(part)]), [['core-opus'], ['core-sonnet'], ['core-opus']]);
  for (const scenario of scenarioOrder) assert.ok(all.filter(cell => cell.blocks.includes('core-opus')).slice(0, 10).filter(cell => cell.scenario === scenario).length >= 3);
  assert.equal(selected(byId('core-opus-riverbank-1'), 'core'), true);
  assert.equal(selected(byId('mixed-haiku14-sonnet23-riverbank-1'), 'core,gate'), false);
});

test('every cell starts from its world, with the same caps, and the engine accepts its setup', () => {
  for (const cell of all) {
    const world = loadWorld(cell, worlds), setup = setupFor(cell, foundingOf(world));
    assert.equal(benchProblem(setup, 'live'), null, cell.id);
    assert.deepEqual([setup.spendCap, setup.narrator, setup.reasoning, setup.terrainSpec, setup.profile, world.profile], [25_000_000, true, { resident: 'hybrid' }, world.terrainSpec, benchProfile, benchProfile]);
    assert.equal(mismatch(world, initialSettlement(world.runSeed, setup), cell), null, cell.id);
    // Haiku referees every run from the API but the one that tests another referee; Haiku residents use the plan only in the blocks that say so.
    if (cell.id !== 'referee-sonnet-divided-founders-1') assert.deepEqual([setup.refereeRoute, setup.models!.world, setup.models!.narrator], ['api', models.haiku, models.haiku]);
    assert.equal(cell.agents.some(agent => agent.model === models.haiku && agent.route === 'plan'), ['pilot-route', 'persona-plan', 'route-controls', 'route-fill', 'prompts-haiku-plan', 'century-plan'].some(block => cell.blocks.includes(block)));
  }
});

test('in a mixed society each model gets one founder of each ideological camp', () => {
  for (const pair of [mixedSeats.first, mixedSeats.second]) assert.deepEqual(pair.map(seat => seat < 2 ? 'common' : 'divided').sort(), ['common', 'divided']);
  const [first, second] = all.filter(cell => cell.blocks.includes('mixed') && cell.scenario === 'divided-founders');
  first.agents.forEach((agent, seat) => assert.notEqual(agent.model, second.agents[seat].model));
});

// ---------------------------------------------------------------- frozen worlds

test('a world is founded once, never from the preset fallback, and never overwritten without force', async () => {
  const place = { scenario: 'riverbank', seed: 1 }, text = readFileSync(worldFile(place, worlds), 'utf8'), server = { anthropic: { key: fakeKey, ...fakeApi() } };
  assert.deepEqual(await foundWorlds({ directory: worlds, places: [place], server }), { founded: [], failed: [] });
  assert.equal(readFileSync(worldFile(place, worlds), 'utf8'), text);
  const directory = join(folder(), 'worlds');
  let asked = 0, cost = -1;
  const broken = { key: fakeKey, backoff: [1], transport: (async (url, init) => { if (asked++) return new Response('{}', { status: 400 }); return fakeApi().transport!(url, init); }) as typeof fetch };
  const result = await foundWorlds({ directory, places: [place], server: { anthropic: broken }, tries: 3, waitMs: 1, spent: value => { cost = value; } });
  assert.equal(result.failed.length, 1);
  assert.equal(asked, 4);
  assert.ok(cost > 0);
  assert.equal(existsSync(worldFile(place, directory)), false);
});

test('the world digest notices any change of the start, and masks only founders’ values and temperament', () => {
  const world = loadWorld({ scenario: 'divided-founders', seed: 2 }, worlds), cell = byId('persona-cooperative-divided-founders-2');
  const state = initialSettlement(world.runSeed, setupFor(cell, foundingOf(world)));
  assert.equal(mismatch(world, state, cell), null);
  assert.match(mismatch(world, state, {})!, /does not match/);
  const household = Object.keys(state.households!)[0];
  state.households![household].stocks.food += 1;
  assert.match(mismatch(world, state, cell)!, /does not match/);
  assert.notEqual(worldDigest(state, true), world.maskedDigest);
});

// ---------------------------------------------------------------- one run

const offline = (cell: Cell, directory: string, change: Partial<CellOptions> = {}): CellOptions => ({ cell: cell.id, definition: cell, directory, worlds, launch: 1, apiCap: 5_000_000, key: fakeKey, plan: fakePlan(), api: fakeApi(), retryMs: 1, ...change });

test('a run pauses at a scene boundary, resumes from its database, and is complete only once it replays', async () => {
  const cell = { ...byId('mixed-haiku14-sonnet23-divided-founders-1'), years: 3 }, directory = folder();
  let looks = 0;
  const paused = await runCell(offline(cell, directory, { stopped: () => ++looks > 5 }));
  assert.deepEqual([paused!.status, paused!.code, paused!.scene], ['paused', 'stop', 5]);
  const done = await runCell(offline(cell, directory, { launch: 2 }));
  assert.deepEqual([done!.status, done!.year, done!.run, done!.uncertain], ['complete', 3, paused!.run, 0]);
  assert.deepEqual([done!.profile, Object.keys(done!.strategies), done!.versions.length, done!.world], ['default@19', ['plain'], 1, loadWorld(cell, worlds).digest]);
  assert.ok(done!.cost > 0 && done!.cost < done!.notional);
  const db = new DatabaseSync(paths(directory).run(cell.id).database, { readOnly: true });
  assert.equal(db.prepare('SELECT count(*) AS n FROM runs').get()!.n, 1);
  assert.equal(db.prepare('SELECT count(*)-count(DISTINCT binding) AS n FROM attempts WHERE run IS NOT NULL').get()!.n, 0);
  // A prompt edited since the run began ends it, and stays noticed.
  const file = paths(directory).run(cell.id).progress, strategies = { plain: 'another text' };
  writeJson(file, { ...done, strategies });
  for (const launch of [3, 4]) assert.match((await runCell(offline(cell, directory, { launch })))!.reason!, /prompt strategy changed/);
  writeJson(file, done);
  // Opening a finished run again changes nothing.
  assert.equal((await runCell(offline(cell, directory, { launch: 5 })))!.status, 'complete');
  db.close();
});

test('a cell already being played is left alone', async () => {
  const cell = byId('core-haiku-riverbank-1'), directory = folder(), file = paths(directory).run(cell.id), release = lock(file.lock)!;
  assert.equal(locked(file.lock), true);
  assert.equal(await runCell(offline(cell, directory)), null);
  assert.equal(existsSync(file.progress) || existsSync(file.database), false);
  release();
  assert.equal(locked(file.lock), false);
});

test('a preview is the start of the full run: same setup, play ends at its year, and it replays', async () => {
  const cell = { ...byId('core-sonnet-riverbank-1'), years: 4, until: 2 }, directory = folder();
  const done = await runCell(offline(cell, directory));
  assert.deepEqual([done!.status, done!.year, done!.years], ['complete', 2, 2]);
  const store = new Store(paths(directory).run(cell.id).database);
  assert.equal(store.list()[0].settlement!.years, 4);
  store.close();
  // Asked again, a finished preview plays no further.
  assert.equal((await runCell(offline(cell, directory, { launch: 2 })))!.scene, done!.scene);
  // No run of the grid stops early any more: Fable's previews were played on to year 50.
  assert.deepEqual(all.filter(item => item.until), []);
});

test('a run refuses a world that is missing or not the frozen one, before any call', async () => {
  const cell = { ...byId('core-haiku-riverbank-1'), years: 2 }, directory = folder(), bent = join(directory, 'worlds');
  const transport = (async () => { throw new Error('A call was made.'); }) as typeof fetch;
  const refused = (change: Partial<CellOptions>) => runCell(offline(cell, directory, { api: { transport }, ...change }));
  assert.match((await refused({ worlds: bent }))!.reason!, /No frozen world/);
  const world = loadWorld(cell, worlds);
  world.terrainSpec.resources[0].pool += 1;
  writeJson(worldFile(cell, bent), world);
  const result = await refused({ worlds: bent });
  assert.equal(result!.status, 'refused');
  assert.match(result!.reason!, /Scene 0 does not match/);
  assert.equal(existsSync(paths(directory).run(cell.id).database), false);
  // A run begun from one world does not go on from another, nor with another setup.
  assert.equal((await runCell(offline(cell, directory, { stopped: () => true })))!.code, 'stop');
  assert.match((await refused({ definition: { ...cell, hazard: 'harsh' } }))!.reason!, /another setup/);
});

test('a spent plan pauses the run with every answer kept; the API cap pauses it too', async () => {
  const cell = { ...byId('core-sonnet-riverbank-1'), years: 2 }, directory = folder(), plan = fakePlan();
  let calls = 0;
  const limited = { ...plan, query: (async function* (request) {
    if (++calls < 8) { yield* plan.query!(request); return; }
    yield { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rateLimitType: 'seven_day', resetsAt: 1 } };
    yield { type: 'assistant', error: 'rate_limit' }; yield { type: 'result', subtype: 'success', is_error: true, modelUsage: {}, total_cost_usd: 0 };
  }) as NonNullable<typeof plan.query> };
  const paused = await runCell(offline(cell, directory, { plan: limited }));
  assert.deepEqual([paused!.status, paused!.code], ['paused', 'plan_limit']);
  assert.equal((await runCell(offline(cell, directory, { launch: 2 })))!.status, 'complete');
  const capped = await runCell(offline({ ...byId('core-haiku-riverbank-1'), years: 2 }, directory, { apiCap: 500 }));
  assert.deepEqual([capped!.status, capped!.code], ['paused', 'api_cap']);
});

// ---------------------------------------------------------------- the queue, on a made-up clock

const begin = Date.parse('2026-12-16T00:00:00Z'), reset = Date.parse('2026-12-19T19:00:00Z');
/** A bench whose runs, plan windows and clock the test moves by hand. */
class Bench {
  now = begin; key: string | null = fakeKey; account: string | null = 'me'; probes = 0; resetsAt = reset; week = .05; fable = 0;
  running = new Map<string, { task: Task; done: boolean; code: number | null; stopped: boolean }>();
  started: string[] = [];
  directory = folder(); daemon!: Daemon;
  /** What the probe finds; null: nothing. */
  answer: (() => void) | null = () => this.reading();
  constructor(options: Partial<DaemonOptions> = {}) { this.boot(options); }
  boot(options: Partial<DaemonOptions> = {}) {
    this.daemon = new Daemon({ directory: this.directory, worlds, cells: benchCells(), now: () => this.now, key: () => this.key, account: async () => this.account,
      probe: async () => { this.probes++; this.answer?.(); }, launch: task => this.launch(task), ...options });
  }
  launch(task: Task): Handle {
    const run = { task, done: false, code: null as number | null, stopped: false };
    this.running.set(task.cell, run); this.started.push(task.cell);
    this.progress(task.cell, { status: 'running' });
    return { pid: 1, done: () => run.done, code: () => run.code, stop: () => { run.stopped = true; } };
  }
  progress(id: string, change: Partial<Progress>) {
    const { task } = this.running.get(id)!, file = paths(this.directory).run(id).progress;
    writeJson(file, { cell: id, launch: task.launch, pid: 1, at: this.now, scene: 0, year: 0, years: 50, startedAt: this.now, rate: 0, cost: 0, notional: 0, uncertain: 0, world: '', versions: [], memory: 0, strategies: {}, profile: '', metricsVersion: 0, ...change });
  }
  end(id: string, change: Partial<Progress> | null, code = 0) {
    const run = this.running.get(id)!;
    if (change) this.progress(id, change);
    run.done = true; run.code = code; this.running.delete(id);
  }
  line(file: string, value: object) { appendFileSync(file, JSON.stringify({ at: new Date(this.now).toISOString(), ...value }) + '\n'); }
  reading(file = paths(this.directory).probe, info: object = {}) {
    const resetsAt = this.resetsAt / 1000;
    this.line(file, { event: 'rate_limit', info: { status: 'allowed', rateLimitType: 'seven_day', resetsAt, unifiedWindows: { seven_day: { utilization: this.week, resetsAt, status: 'allowed' }, seven_day_overage_included: { utilization: this.fable, resetsAt, status: 'allowed' } }, ...info } });
  }
  async tick(wait = 0) { this.now += wait; return this.daemon.tick(); }
  state(id: string) { return this.daemon.state.cells[id]; }
  pool(pool: Cell['pool']) { return [...this.running.keys()].filter(id => byId(id).pool === pool); }
  /** The daemon dies; its runs with it unless they are said to live on. */
  crash() { this.daemon.close(); this.running.clear(); }
}

test('the queue starts four plan runs and ten API runs in order, and Fable gets its slot only after gate and pilot', async () => {
  const bench = new Bench({ settings: { fableRuns: 1 } });
  await bench.tick();
  assert.deepEqual(bench.pool('plan'), all.filter(cell => cell.pool === 'plan').slice(0, 4).map(cell => cell.id));
  assert.deepEqual(bench.pool('api'), all.filter(cell => cell.pool === 'api').slice(0, 10).map(cell => cell.id));
  assert.equal(bench.probes, 1);
  for (const id of bench.pool('plan')) bench.end(id, { status: 'complete', year: 50 });
  await bench.tick(1000);
  assert.deepEqual([...bench.pool('plan')], ['referee-sonnet-divided-founders-1', 'core-opus-divided-founders-1', 'core-opus-riverbank-1']);
  assert.deepEqual(bench.pool('fable'), ['core-fable-divided-founders-1']);
  await bench.tick(1000);
  assert.equal(bench.running.size, 14);
  bench.daemon.close();
});

test('with no slot of its own Fable waits until no other plan run does', async () => {
  const bench = new Bench({ only: 'core-fable,mixed' });
  assert.equal(limits.fableRuns, 0);
  await bench.tick();
  assert.deepEqual([bench.pool('plan').length, bench.pool('fable').length], [4, 0]);
  bench.end(bench.pool('plan')[0], { status: 'complete', year: 50 });
  await bench.tick(1000);
  assert.deepEqual([bench.pool('plan').length, bench.pool('fable')], [3, ['core-fable-divided-founders-1']]);
  bench.daemon.close();
});

test('--only limits the queue, outlives a crash, and the daemon ends when the selection is done', async () => {
  const bench = new Bench({ only: 'gate' });
  await bench.tick();
  assert.deepEqual([...bench.running.keys()].sort(), ['core-haiku-divided-founders-1', 'core-sonnet-divided-founders-1', 'route-haiku-divided-founders-1']);
  bench.crash(); bench.boot();
  assert.equal(bench.daemon.state.only, 'gate');
  assert.equal(bench.state('core-haiku-divided-founders-1').status, 'paused');
  await bench.tick();
  assert.equal(bench.running.size, 3);
  for (const id of [...bench.running.keys()]) bench.end(id, { status: 'complete', year: 50 });
  assert.equal(await bench.tick(), false);
  assert.equal(bench.daemon.state.status, 'finished');
  bench.daemon.close();
  assert.throws(() => bench.boot({ only: 'nonsense' }), /No cell or block/);
  // A refused start does not keep the lock.
  bench.boot({ only: 'all' });
  assert.equal(bench.daemon.state.only, null);
  assert.throws(() => bench.boot(), /already running/);
  assert.match(readStatus(bench.directory, all, bench.now), /gate {12} +3/);
  bench.daemon.close();
});

test('without a key every run that needs the API waits with a plain reason, and a key added later starts them', async () => {
  const bench = new Bench();
  bench.key = null;
  await bench.tick();
  assert.deepEqual([...bench.running.keys()], all.filter(cell => !uses(cell, 'api')).map(cell => cell.id));
  assert.match(bench.daemon.state.blocked.api!, /no ANTHROPIC_API_KEY/);
  assert.match(bench.daemon.state.blocked.plan!, /no ANTHROPIC_API_KEY/);
  bench.key = fakeKey;
  await bench.tick(5000);
  assert.equal(bench.pool('api').length, 10);
  bench.daemon.close();
});

test('at 95% of the week nothing new starts on the plan, the API goes on, and the reset opens it again', async () => {
  const bench = new Bench();
  bench.week = .95;
  await bench.tick();
  assert.deepEqual([bench.pool('plan').length, bench.pool('fable').length, bench.pool('api').length], [0, 0, 10]);
  assert.match(bench.daemon.state.blocked.plan!, /the week is at 95%/);
  await bench.tick(60 * 60_000);
  assert.equal(bench.probes, 1);
  bench.now = reset + 1; bench.resetsAt = reset + week; bench.week = 0;
  await bench.tick();
  assert.deepEqual([bench.probes, bench.pool('plan').length], [2, 4]);
  bench.daemon.close();
});

test('runs under way on the plan pause at 95% of the week, and resume after the reset', async () => {
  const bench = new Bench({ only: 'core-opus,core-haiku' });
  await bench.tick();
  const opus = bench.pool('plan');
  bench.week = .95; bench.reading(paths(bench.directory).run(opus[0]).plan);
  await bench.tick(1000);
  assert.ok(opus.every(id => bench.running.get(id)!.stopped));
  assert.ok(bench.pool('api').every(id => !bench.running.get(id)!.stopped));
  for (const id of opus) bench.end(id, { status: 'paused', code: 'stop' });
  await bench.tick(1000);
  assert.equal(bench.pool('plan').length, 0);
  bench.now = reset + 1; bench.resetsAt = reset + week; bench.week = 0;
  await bench.tick();
  assert.deepEqual(bench.pool('plan').sort(), [...opus].sort());
  assert.ok(bench.pool('plan').every(id => !bench.running.get(id)!.stopped));
  bench.daemon.close();
});

test('a full Fable window stops only Fable', async () => {
  const bench = new Bench({ only: 'core-fable,core-opus', settings: { fableRuns: 1 } });
  bench.fable = .96;
  await bench.tick();
  assert.deepEqual([bench.pool('plan').length, bench.pool('fable').length], [4, 0]);
  assert.match(bench.daemon.state.blocked.fable!, /the Fable week is at 96%/);
  bench.daemon.close();
});

test('a weekly limit waits for its reset and a short one for its own; half-played runs resume first', async () => {
  const bench = new Bench({ only: 'core-opus' });
  await bench.tick();
  const first = bench.pool('plan');
  const reject = (id: string, type: string, resetsAt: number) => { bench.reading(paths(bench.directory).run(id).plan, { status: 'rejected', rateLimitType: type, resetsAt: resetsAt / 1000, unifiedWindows: undefined }); bench.end(id, { status: 'paused', code: 'plan_limit', year: 10 }); };
  const soon = bench.now + 3 * 60 * 60_000;
  for (const id of first) reject(id, 'five_hour', soon);
  await bench.tick(1000);
  assert.equal(bench.running.size, 0);
  assert.match(bench.daemon.state.blocked.plan!, /five_hour/);
  // An answer already on its way when the limit struck does not lift it.
  bench.reading(paths(bench.directory).run(first[0]).plan);
  await bench.tick(1000);
  assert.equal(bench.running.size, 0);
  bench.now = soon + 1000;
  await bench.tick();
  assert.equal(bench.running.size, 0);
  await bench.tick(timing.resetMargin);
  assert.deepEqual(bench.pool('plan').sort(), [...first].sort());
  assert.equal(bench.state(first[0]).crashes, 0);
  for (const id of first) reject(id, 'seven_day', reset);
  await bench.tick(1000);
  await bench.tick(24 * 60 * 60_000);
  assert.equal(bench.running.size, 0);
  bench.now = reset + timing.resetMargin; bench.resetsAt = reset + week; bench.week = 0;
  await bench.tick();
  assert.deepEqual(bench.pool('plan').sort(), [...first].sort());
  bench.daemon.close();
});

test('a limit with no known end is asked about every half hour', async () => {
  const bench = new Bench({ only: 'core-opus' });
  await bench.tick();
  bench.answer = null;
  for (const id of bench.pool('plan')) bench.end(id, { status: 'paused', code: 'plan_limit' });
  await bench.tick(timing.poll);
  const asked = bench.probes;
  for (let look = 0; look < 12; look++) await bench.tick(5 * 60_000);
  assert.deepEqual([bench.probes - asked, bench.running.size], [2, 0]);
  bench.answer = () => bench.reading();
  await bench.tick(timing.poll);
  await bench.tick(1000);
  assert.equal(bench.running.size, 4);
  bench.daemon.close();
});

test('a crash is retried three times and then parked; a reboot is not a crash; an outage never parks', async () => {
  const bench = new Bench({ only: 'core-haiku-riverbank-1,core-haiku-terraced-bank-1' });
  await bench.tick();
  const [crashing, offline] = ['core-haiku-riverbank-1', 'core-haiku-terraced-bank-1'];
  for (let turn = 0; turn <= crashRetries; turn++) {
    assert.equal(bench.state(crashing).status, 'running');
    // Half the crashes say what happened, half say nothing at all.
    bench.end(crashing, turn % 2 ? { status: 'crashed', reason: 'disk full' } : null, 1);
    bench.end(offline, { status: 'paused', code: 'provider', reason: 'no network' });
    await bench.tick(1000);
    await bench.tick(timing.poll);
  }
  assert.deepEqual([bench.state(crashing).status, bench.state(crashing).launches], ['parked', 1 + crashRetries]);
  assert.match(bench.state(crashing).reason!, /disk full/);
  assert.equal(bench.state(offline).status, 'running');
  for (let reboot = 0; reboot < 5; reboot++) { bench.crash(); bench.boot(); await bench.tick(1000); }
  assert.deepEqual([bench.state(offline).status, bench.state(offline).crashes], ['running', 0]);
  bench.crash(); bench.boot({ retryParked: true });
  assert.deepEqual([bench.state(crashing).status, bench.state(crashing).crashes], ['paused', 0]);
  bench.daemon.close();
});

test('a run that fails to replay is reported and not counted; one that ended while no daemon watched is', async () => {
  const bench = new Bench({ only: 'core-haiku-riverbank-1,core-haiku-terraced-bank-1' });
  await bench.tick();
  bench.end('core-haiku-riverbank-1', { status: 'verify_failed', reason: 'The run does not replay exactly.' });
  bench.progress('core-haiku-terraced-bank-1', { status: 'complete', year: 50 });
  bench.crash(); bench.boot();
  assert.deepEqual([bench.state('core-haiku-riverbank-1').status, bench.state('core-haiku-terraced-bank-1').status], ['parked', 'complete']);
  assert.equal(await bench.tick(), false);
  assert.equal(bench.started.length, 2);
  bench.daemon.close();
});

test('a run whose process outlived the daemon is watched, not started twice', async () => {
  const bench = new Bench({ only: 'core-haiku-riverbank-1' }), id = 'core-haiku-riverbank-1';
  await bench.tick();
  const release = lock(paths(bench.directory).run(id).lock)!;
  bench.daemon.close(); bench.boot();
  await bench.tick(); await bench.tick(1000);
  assert.deepEqual([bench.state(id).status, bench.started.length], ['running', 1]);
  bench.progress(id, { status: 'complete', year: 50 }); release();
  assert.equal(await bench.tick(1000), false);
  assert.equal(bench.state(id).status, 'complete');
  bench.daemon.close();
});

test('a process that finds its cell taken changes nothing', async () => {
  const bench = new Bench({ only: 'core-haiku-riverbank-1' }), id = 'core-haiku-riverbank-1';
  await bench.tick();
  bench.end(id, null, busy);
  await bench.tick(1000);
  assert.deepEqual([bench.state(id).crashes, bench.state(id).status], [0, 'running']);
  bench.daemon.close();
});

test('API dollars are set aside before a start: the API pool stops at its line, everything at the last one', async () => {
  const bench = new Bench({ settings: { apiPoolDollars: 13, apiDollars: 20 } });
  const spend = paths(bench.directory).spend;
  writeFileSync(spend, JSON.stringify({ at: '', what: 'foundings', cost: 500_000 }) + '\n');
  await bench.tick();
  // Four plan runs put a dollar each aside for their referee; two API runs at $4 fit under $13 beside them, a third does not.
  assert.deepEqual([bench.pool('api').length, bench.pool('plan').length], [2, 4]);
  assert.match(bench.daemon.state.blocked.api!, /API dollars: \$0.50 spent and \$12.00 set aside of \$13.00/);
  assert.equal(apiReserveFor({ ...byId('core-haiku-riverbank-1'), years: 100 }), 8_000_000);
  assert.deepEqual([limits.apiPoolDollars, limits.apiDollars], [185, 185]);
  appendFileSync(spend, JSON.stringify({ at: '', what: 'judge', cost: 20_000_000 }) + '\n');
  await bench.tick(1000);
  assert.ok([...bench.running.values()].every(run => run.stopped));
  bench.daemon.close();
});

test('another signed-in account starts nothing, pauses what runs on the plan, and the saved state names nobody', async () => {
  const bench = new Bench({ only: 'core-opus' });
  bench.account = 'owner@example.com';
  await bench.tick();
  assert.equal(readFileSync(paths(bench.directory).state, 'utf8').includes('owner'), false);
  const [first, ...rest] = bench.pool('plan');
  bench.account = 'other@example.com';
  bench.end(first, { status: 'complete', year: 50 });
  await bench.tick(1000);
  assert.equal(bench.running.size, 3);
  await bench.tick(1000);
  assert.ok(rest.every(id => bench.running.get(id)!.stopped));
  assert.equal(bench.daemon.state.blocked.plan, accountProblem);
  bench.account = 'owner@example.com';
  await bench.tick(timing.account + 1000);
  assert.equal(bench.running.size, 4);
  bench.daemon.close();
});

test('a stop lets runs pause and the end of the period stops everything', async () => {
  const bench = new Bench({ only: 'core-haiku' });
  await bench.tick();
  bench.daemon.stop();
  assert.equal(await bench.tick(), true);
  assert.ok([...bench.running.values()].every(run => run.stopped));
  for (const id of [...bench.running.keys()]) bench.end(id, { status: 'paused', code: 'stop' });
  assert.equal(await bench.tick(), false);
  assert.equal(bench.daemon.state.status, 'stopped');
  bench.daemon.close(); bench.boot();
  await bench.tick();
  assert.equal(bench.running.size, 10);
  bench.now = limits.end;
  await bench.tick();
  assert.ok([...bench.running.values()].every(run => run.stopped));
  assert.match(bench.daemon.state.reason!, /period is over/);
  bench.daemon.close();
});

// ---------------------------------------------------------------- usage and trimming

test('a step of the weekly meter is divided among overlapping runs by list price', () => {
  const usage = new Usage(), window = (utilization: number, resetsAt = reset) => ({ at: '', event: 'rate_limit', info: { status: 'allowed', unifiedWindows: { seven_day: { utilization, resetsAt: resetsAt / 1000 } } } });
  const call = (model: string, notional: number) => ({ at: '', event: 'call', model, notional });
  usage.take('a', 1, call(models.opus, 5)); usage.take('a', 2, window(.10));
  // What came before the first reading cannot be placed.
  assert.equal(usage.share('shared', 'a'), 0);
  usage.take('a', 3, call(models.opus, 30)); usage.take('b', 4, call(models.sonnet, 10)); usage.take('b', 5, window(.14));
  assert.deepEqual(['a', 'b'].map(cell => Math.round(usage.share('shared', cell) * 1000)), [30, 10]);
  // Not yet on the meter: counted at the measured price, 1% for 10.
  usage.take('b', 6, call(models.sonnet, 10));
  assert.equal(Math.round(usage.share('shared', 'b') * 1000), 20);
  usage.take('b', 7, window(.02, reset + week));
  assert.equal(Math.round(usage.share('shared', 'b') * 1000), 30);
  assert.deepEqual([usage.reading('shared', reset)!.utilization, usage.reading('shared', reset + week + 1)!.utilization], [.02, 0]);
});

test('a reset used in the middle of a week does not hide what runs take after it', () => {
  const usage = new Usage(), window = (utilization: number) => ({ at: '', event: 'rate_limit', info: { status: 'allowed', unifiedWindows: { seven_day: { utilization, resetsAt: reset / 1000 } } } });
  const call = (notional: number) => ({ at: '', event: 'call', model: models.opus, notional });
  usage.take('a', 1, window(.80)); usage.take('a', 2, call(70)); usage.take('a', 3, window(.87));
  usage.take('a', 4, window(.45));
  assert.equal(usage.reading('shared', 5)!.utilization, .45);
  usage.take('b', 5, call(30)); usage.take('b', 6, window(.48));
  assert.deepEqual(['a', 'b'].map(cell => Math.round(usage.share('shared', cell) * 100)), [7, 3]);
});

test('the sweep’s capacity is the rest of this week and the two full weeks after it', () => {
  const at = (utilization: number, now = begin) => Math.round(capacity({ utilization, resetsAt: reset, at: now }, now, reset + 2 * week, .95) * 100);
  assert.deepEqual([at(.05), at(.95), at(.5, reset + 1)], [280, 190, 190]);
});

test('trimming drops mixed cells, then Sonnet prompts, never core or started runs', () => {
  const left = all.filter(cell => cell.pool === 'plan').map(cell => ({ cell, share: .04, started: cell.id === 'mixed-haiku14-sonnet23-riverbank-1' }));
  const total = left.length * .04;
  assert.deepEqual(trim(left, total + .001).trimmed, []);
  assert.deepEqual(trim(left, total - .07).trimmed, ['mixed-sonnet14-haiku23-divided-founders-1', 'mixed-haiku14-sonnet23-divided-founders-1']);
  const most = trim(left, 0);
  assert.equal(most.trimmed.length, 15);
  assert.equal(most.fits, false);
  assert.ok(most.trimmed.every(id => ['mixed', 'prompts-sonnet'].includes(byId(id).blocks[0])));
});

test('cells are trimmed only once four Opus runs are measured, and say why', async () => {
  const bench = new Bench({ only: 'core-opus', settings: { end: reset + 2 * week } });
  await bench.tick();
  const trimmed = () => Object.values(bench.daemon.state.cells).filter(cell => cell.status === 'trimmed').length;
  for (let done = 1; done <= 4; done++) {
    // Each run moves the meter by 15%: 14 more of those do not leave room for everything.
    const id = bench.pool('plan')[0], log = paths(bench.directory).run(id).plan;
    bench.line(log, { event: 'call', model: models.opus, status: 'ok', notional: 100 });
    bench.now += 1000; bench.week += .15; bench.reading(log);
    bench.end(id, { status: 'complete', year: 50 });
    await bench.tick(1000);
    if (done < 4) assert.equal(trimmed(), 0);
  }
  assert.equal(Math.round(bench.daemon.state.measured[models.opus].shared * 100), 15);
  assert.ok(trimmed() > 0);
  assert.match(bench.state('mixed-sonnet14-haiku23-divided-founders-1').reason!, /the forecast needs \d+% of a week and \d+% is left/);
  assert.ok(all.filter(cell => bench.state(cell.id).status === 'trimmed').every(cell => ['mixed', 'prompts-sonnet'].includes(cell.blocks[0])));
  assert.equal(Math.round(bench.state('core-opus-divided-founders-1').before!.shared! * 100), 5);
  assert.match(readStatus(bench.directory, all, bench.now), /claude-opus-5-5: 15.00%, 4 runs/);
  bench.daemon.close();
});

// ---------------------------------------------------------------- real processes

test('a session’s own variables never reach the daemon or its runs', () => {
  const env = processEnvironment({ PATH: '/bin', HOME: '/h', CLAUDECODE: '1', CLAUDE_CODE_OAUTH_TOKEN: 'x', ANTHROPIC_API_KEY: 'x', ANTHROPIC_BASE_URL: 'x', OPENAI_API_KEY: 'x', TMPDIR: '/gone' });
  assert.deepEqual(env, { PATH: '/bin', HOME: '/h' });
  assert.equal(processEnvironment({ CLAUDE_CODE_OAUTH_TOKEN: 'x' }).CLAUDE_CODE_OAUTH_TOKEN, 'x');
});

test('a real daemon killed half-way picks every run up again and plays each exactly once', { timeout: 120_000 }, async () => {
  const directory = folder(), files = paths(directory), entry = fileURLToPath(new URL('./fixtures/bench-child.ts', import.meta.url)), only = 'gate,mixed,scripted-greedy-riverbank-1';
  const wanted = all.filter(cell => selected(cell, only)).map(cell => cell.id);
  const launch = (): ChildProcess => spawn(process.execPath, [entry, 'daemon', directory, worlds, only], { stdio: 'ignore', env: { ...processEnvironment(), BENCH_FAKE_YEARS: '3' } });
  const until = async (done: () => boolean) => { while (!done()) await new Promise(next => setTimeout(next, 50)); };
  const progress = (id: string) => readJson<Progress>(files.run(id).progress);
  const first = launch(), gone = new Promise(done => first.on('exit', done));
  await until(() => wanted.some(id => (progress(id)?.scene ?? 0) >= 3));
  first.kill('SIGKILL');
  // One of its runs is killed as well; the others play on with nobody watching.
  const victim = wanted.find(id => progress(id)?.status === 'running' && locked(files.run(id).lock));
  if (victim) process.kill(progress(victim)!.pid, 'SIGKILL');
  await gone;
  const second = launch();
  assert.equal(await new Promise(done => second.on('exit', done)), 0);
  const state = readJson<State>(files.state)!;
  assert.deepEqual([state.status, ...new Set(wanted.map(id => state.cells[id].status))], ['finished', 'complete']);
  assert.deepEqual(readdirSync(join(directory, 'runs')).filter(name => name.endsWith('.sqlite')).sort(), wanted.map(id => id + '.sqlite').sort());
  for (const id of wanted) {
    const db = new DatabaseSync(files.run(id).database, { readOnly: true });
    assert.deepEqual([progress(id)!.year, db.prepare('SELECT count(*) AS n FROM runs').get()!.n, db.prepare('SELECT count(*)-count(DISTINCT binding) AS n FROM attempts WHERE run IS NOT NULL').get()!.n], [3, 1, 0], id);
    db.close();
  }
});
