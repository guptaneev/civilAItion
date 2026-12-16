import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildServer } from '../../apps/server/index.ts';
import { defaultReasoning } from '../../apps/server/settlement.ts';
import type { ApiOptions } from '../agency/claude-api.ts';
import type { PlanOptions } from '../agency/claude-plan.ts';
import { requestLimits } from '../contracts/index.ts';
import { digest } from '../scenarios/index.ts';
import { strategyDigest } from '../scenarios/strategies.ts';
import { initialSettlement } from '../sim/settlement.ts';
import { ledger, lock, paths, readJson, spentIn, writeJson } from './files.ts';
import { benchCells, benchProfile, played, setupFor, uses } from './spec.ts';
import type { Cell } from './spec.ts';
import { metricsVersion } from './metrics.ts';
import { Tail } from './usage.ts';
import { StoreError } from '../store/index.ts';
import { foundingOf, loadWorld, mismatch } from './worlds.ts';

// One bench run in one process and one database: created once from its frozen world, then only ever resumed, until the
// horizon is reached and the whole run replays exactly. What happened is written to <cell>.json, which is all the queue reads.

/** Why a run stopped short. The queue decides from this what happens next. */
export type PauseCode = 'stop' | 'plan_limit' | 'plan_login' | 'api_account' | 'api_cap' | 'model_unavailable' | 'provider' | 'spend_cap' | 'deadline';
export type Progress = {
  cell: string; launch: number; pid: number; at: number;
  status: 'running' | 'paused' | 'complete' | 'verify_failed' | 'refused' | 'crashed'; code?: PauseCode; reason?: string;
  run?: string; scene: number; year: number; years: number; startedAt: number;
  /** Simulated years an hour in this session. */
  rate: number;
  /** Microdollars: real API spend (an unconfirmed call counts its reservation) and the list price of all calls. */
  cost: number; notional: number;
  /** Calls a killed process left without an outcome; their residents lost that turn. */
  uncertain: number;
  world: string;
  /** Every version of the code this run was played with (commit, `+` for uncommitted changes): one, unless the checkout moved under it. */
  versions: string[];
  /** What the run was made and will be measured with: the exact prompt texts, the behaviour profile and the edition of the measures. */
  strategies: Record<string, string>; profile: string; metricsVersion: number;
  /** Peak memory of the process, in megabytes. */
  memory: number;
};
export type Task = {
  cell: string; directory: string; worlds?: string; launch: number;
  /** Real API dollars (micro) this run may have spent in total before it pauses and asks the queue for more. */
  apiCap: number; deadline?: number; planParallel?: number;
};
export type CellOptions = Task & { definition: Cell; key?: string | null; plan?: Partial<PlanOptions>; api?: Partial<ApiOptions>; stopped?: () => boolean; now?: () => number; retryMs?: number; log?: (line: string) => void };
/** Exit code of a process that found its cell already running elsewhere. */
export const busy = 75;
/** A provider fault is retried here this many times, with growing waits, before the run pauses. */
export const providerRetries = 12;

function codeVersion() {
  const git = (...args: string[]) => execFileSync('git', args, { cwd: fileURLToPath(new URL('../../', import.meta.url)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try { return git('rev-parse', '--short', 'HEAD') + (git('status', '--porcelain', '--', 'packages', 'apps/server') ? '+' : ''); } catch { return 'unknown'; }
}
/** Plays a cell from wherever it is. Returns null when another process is already playing it. */
export async function runCell(options: CellOptions): Promise<Progress | null> {
  const cell = options.definition, files = paths(options.directory).run(cell.id), now = options.now ?? Date.now, log = options.log ?? (() => {});
  // The queue looks at a lock by taking it for an instant, so a refusal is asked again before it is believed.
  let release = lock(files.lock);
  for (let tries = 0; !release && tries < 10; tries++) { await new Promise(done => setTimeout(done, 50)); release = lock(files.lock); }
  if (!release) return null;
  const before = readJson<Progress>(files.progress);
  const strategies = Object.fromEntries([...new Set(cell.agents.map(agent => agent.strategy))].map(name => [name, strategyDigest(name)]));
  const progress: Progress = { cell: cell.id, launch: options.launch, pid: process.pid, at: now(), status: 'running', scene: 0, year: 0, years: played(cell), startedAt: now(), rate: 0, cost: 0, notional: 0, uncertain: 0, world: '', memory: 0, ...(before?.run ? { run: before.run, strategies: before.strategies } : { strategies }), profile: benchProfile.id + '@' + benchProfile.version, metricsVersion, versions: [...new Set([...before?.versions ?? [], codeVersion()])] };
  const report = (change: Partial<Progress> = {}) => { Object.assign(progress, change, { at: now(), memory: Math.round(process.resourceUsage().maxRSS / 1024) }); writeJson(files.progress, progress); return progress; };
  let built: ReturnType<typeof buildServer> | undefined;
  try {
    Object.assign(progress, ledger(files.database));
    // A hard requirement of the bench: a run starts from its saved world or not at all.
    const refuse = (reason: string) => report({ status: 'refused', reason });
    let setup, seed: string, frozen;
    try {
      frozen = loadWorld(cell, options.worlds);
      setup = setupFor(cell, foundingOf(frozen)); seed = frozen.runSeed;
      const wrong = mismatch(frozen, initialSettlement(seed, setup), cell);
      if (wrong) return refuse(wrong);
    } catch (error) { return refuse(message(error)); }
    report({ world: frozen.digest });
    const needsPlan = uses(cell, 'plan'), needsApi = uses(cell, 'api');
    if (needsApi && !options.key) return report({ status: 'paused', code: 'api_account', reason: 'No ANTHROPIC_API_KEY.' });
    built = buildServer({ port: 0, database: files.database,
      ...(needsPlan ? { plan: { parallel: options.planParallel, ...options.plan, log: files.plan } } : {}), ...(needsApi ? { anthropic: { ...options.api, key: options.key!, log: files.api } } : {}) });
    const { store, simulation, provider } = built;
    const runs = store.list();
    if (runs.length > 1) return refuse('The database holds ' + runs.length + ' runs; a cell has one.');
    // Opened before anything is asked: each API call holds its worst case until it is answered, and the default is $5.
    if (!runs.length) store.nextBudget(requestLimits.maxInstallation, requestLimits.maxSpend);
    let run = runs[0];
    // A setup the engine refuses (a strategy written for another profile, say) would be refused every time: no crash, no retry.
    try { run ??= simulation.create({ label: cell.id, seed, mode: 'live', variant: 'riverbank', policy: 'selective', rules: [], cap: requestLimits.run, engine: 'settlement-v1', settlement: setup }); }
    catch (error) { if (error instanceof StoreError && error.code === 'invalid_setup') return refuse(error.message); throw error; }
    // A resumed run must be this cell as the spec now reads, from this world: an edited spec never continues an old run.
    if (run.seed !== seed || digest(JSON.parse(JSON.stringify(run.settlement))) !== digest(JSON.parse(JSON.stringify({ ...setup, reasoning: defaultReasoning(setup) })))) return refuse('The saved run was made with another setup than ' + cell.id + ' has now. Move its files away to run it afresh.');
    // One run, one prompt: a strategy file edited half-way would make the run two.
    if (JSON.stringify(progress.strategies) !== JSON.stringify(strategies)) return refuse('The text of a prompt strategy changed since this run began. Restore it, or move the run\'s files away to play it afresh.');
    const start = mismatch(frozen, store.scene(run.id, run.first)!.state, cell);
    if (start) return refuse(start);

    const yearOf = (scene: number) => store.scene(run.id, scene)!.minute / 4, began = now(), from = yearOf(run.head);
    const measure = (scene: number): Partial<Progress> => { const year = yearOf(scene), hours = (now() - began) / 3_600_000; return { run: run.id, scene, year, rate: hours > 0 ? Math.round((year - from) / hours * 10) / 10 : 0, ...spentIn(store.db) }; };
    report(measure(run.head));
    const tails = [new Tail(files.plan), new Tail(files.api)];
    /** What the calls since the last look say went wrong, worst first: the engine itself only says "provider". */
    const fault = (): PauseCode | null => {
      const codes = new Set(tails.flatMap(tail => tail.read()).filter(line => line.event === 'call').map(line => line.status));
      return codes.has('plan_limit') ? 'plan_limit' : codes.has('plan_login') ? 'plan_login' : ['quota', 'unauthorized', 'denied'].some(code => codes.has(code)) ? 'api_account' : codes.has('model_unavailable') ? 'model_unavailable' : null;
    };
    fault();
    /** Whether play is over: at the horizon, or at the year a preview ends. */
    const over = () => simulation.status(run.id).complete || cell.until !== undefined && yearOf(store.run(run.id)!.head) >= cell.until;
    if (!over()) {
      await provider.connect(null, false, randomUUID());
      for (let tries = 0; ; tries++) {
        const { state, detail } = await provider.test(randomUUID());
        if (state === 'ready') break;
        const code = fault();
        if (code || tries >= 3 || options.stopped?.()) return report({ ...measure(run.head), status: 'paused', code: code ?? 'provider', reason: detail });
        await new Promise(done => setTimeout(done, (options.retryMs ?? 1_000) * 5 * 2 ** tries));
      }
    }
    let expected = run.head, generation = 1, retries = 0;
    while (!over()) {
      if (options.stopped?.()) return report({ status: 'paused', code: 'stop', reason: 'Stopped at a scene boundary.' });
      if (options.deadline && now() >= options.deadline) return report({ status: 'paused', code: 'deadline', reason: 'The bench period is over.' });
      if (needsApi && progress.cost >= options.apiCap) return report({ status: 'paused', code: 'api_cap', reason: 'This run spent the API dollars set aside for it.' });
      const result = await simulation.step(run.id, randomUUID(), generation++, expected, false);
      if (!result.blocked) {
        retries = 0; expected = result.revision;
        report(measure(expected));
        if (expected % 25 === 0) log(cell.id + ': scene ' + expected + ', year ' + progress.year);
        continue;
      }
      // The frontier keeps every answer received, so nothing paid for is asked again when the run resumes.
      const pause = store.frontier(run.id)?.pause ?? 'provider', code = fault();
      report(measure(expected));
      if (pause === 'spend_cap') return report({ status: 'paused', code: 'spend_cap', reason: result.reason });
      if (code) return report({ status: 'paused', code, reason: result.reason });
      if (pause === 'viewer') continue;
      if (retries >= providerRetries) return report({ status: 'paused', code: 'provider', reason: result.reason });
      log(cell.id + ': waiting after a ' + pause + ' pause (' + (result.reason ?? '') + ')');
      await new Promise(done => setTimeout(done, Math.min(60_000, (options.retryMs ?? 1_000) * 2 ** retries++)));
    }
    const ending = simulation.status(run.id).completionReason;
    if (simulation.status(run.id).complete && ending !== 'horizon') return refuse('The run ended by ' + ending + ', before its horizon.');
    const valid = simulation.replay(run.id).valid;
    return report({ ...measure(expected), ...(valid ? { status: 'complete' as const } : { status: 'verify_failed' as const, reason: 'The run does not replay exactly.' }) });
  } catch (error) {
    log(error instanceof Error ? error.stack ?? error.message : String(error));
    return report({ status: 'crashed', reason: message(error) });
  } finally {
    await built?.app.close();
    release();
  }
}
const message = (error: unknown) => (error instanceof Error ? error.message : String(error)).slice(0, 300);

/** The process side of `runCell`: one task in argv, the key (if any) in the environment, a polite stop on SIGTERM. */
export async function cellProcess(task: Task, extra: Partial<CellOptions> = {}) {
  let stopped = false;
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => { stopped = true; });
  const key = process.env.ANTHROPIC_API_KEY?.trim() || null;
  delete process.env.ANTHROPIC_API_KEY;
  const definition = extra.definition ?? benchCells().find(cell => cell.id === task.cell);
  if (!definition) throw new Error('No cell is called ' + task.cell + '.');
  const result = await runCell({ key, stopped: () => stopped, log: line => console.log(new Date().toISOString() + ' ' + line), ...task, ...extra, definition });
  if (result) console.log(new Date().toISOString() + ' ' + result.status + (result.code ? ' (' + result.code + ')' : '') + (result.reason ? ': ' + result.reason : ''));
  process.exit(!result ? busy : result.status === 'crashed' ? 1 : 0);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await cellProcess(JSON.parse(process.argv[2]) as Task);
