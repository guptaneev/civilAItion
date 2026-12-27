import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';
import { ClaudePlan } from '../agency/claude-plan.ts';
import { providerSchema } from '../agency/provider.ts';
import type { Progress } from './cell.ts';
import { locked, paths, readJson, recordSpend, writeJson } from './files.ts';
import { readChoice } from './measures-v2.ts';
import { runMetrics } from './metrics.ts';
import { assertClean, machineIdentity, scrub } from './scrub.ts';
import { accountHash, accountProblem, claudeAccount, Daemon, launcher, processEnvironment } from './queue.ts';
import type { DaemonOptions, State } from './queue.ts';
import { benchCells, haikuReferee, limits, models, played, residents, scenarioOrder, seeds, selected } from './spec.ts';
import type { Cell } from './spec.ts';
import { estimates } from './usage.ts';
import { foundWorlds, worldFile } from './worlds.ts';

// The bench from the command line:
//   node packages/bench/cli.ts worlds [--force]           found and freeze the 15 founding worlds (live calls)
//   node packages/bench/cli.ts start [--only gate]        start the daemon, detached; after a crash the same line resumes
//   node packages/bench/cli.ts status | stop | list [--only block] | metrics
//   node packages/bench/cli.ts run <cell>                 one cell, in this terminal

const root = fileURLToPath(new URL('../../', import.meta.url));
export const benchDirectory = resolve(root, '.data/bench');
/** The API key as .env has it now; read again each time, so a key added later is found. */
export function apiKey(file = resolve(root, '.env')): string | null {
  const saved = existsSync(file) ? parseEnv(readFileSync(file, 'utf8')).ANTHROPIC_API_KEY?.trim() : undefined;
  return saved || null;
}
const stamp = (line: string) => console.log(new Date().toISOString() + ' ' + line);
/** One tiny Haiku call on the plan: its only use is the rate-limit event it logs. */
async function probe(directory: string) {
  await new ClaudePlan({ log: paths(directory).probe }).call({ model: models.haiku, instructions: 'Return the structured health check with ok set to true.', input: '"Connection health check."', schema: providerSchema('probe'), effort: 'low' }, { purpose: 'probe' });
}
const live = (directory: string): Pick<DaemonOptions, 'directory' | 'cells' | 'launch' | 'key' | 'account' | 'probe' | 'log'> => ({ directory, cells: benchCells(), launch: launcher(), key: () => apiKey(), account: claudeAccount, probe: () => probe(directory), log: stamp });

const percent = (value: number | null | undefined, places = 0) => value === null || value === undefined ? '–' : (value * 100).toFixed(places) + '%';
const money = (micro: number) => '$' + (micro / 1_000_000).toFixed(2);
const when = (time: number) => new Date(time).toISOString().slice(0, 16).replace('T', ' ') + 'Z';
/** The whole state in words, from files alone. */
export function readStatus(directory: string, cells: Cell[], now = Date.now()): string {
  const files = paths(directory), state = readJson<State>(files.state);
  if (!state) return 'The bench has not been started (no ' + files.state + ').';
  const alive = locked(files.lock), lines = ['Bench daemon: ' + (alive ? state.status + ' (process ' + state.pid + ', last look ' + Math.round((now - state.heartbeat) / 1000) + ' s ago)' : state.status === 'finished' ? 'finished' : state.status === 'stopped' ? 'stopped' : 'NOT RUNNING: it ended unexpectedly; `start` resumes') +
    (state.reason ? ' · ' + state.reason : '') + (state.only ? ' · limited to ' + state.only : '')];
  const blocks = [...new Set(cells.flatMap(cell => cell.blocks))], pad = (value: unknown, width: number) => String(value).padStart(width);
  lines.push('', 'block            done running paused queued parked trimmed');
  for (const block of blocks) {
    const counts = (status: string) => cells.filter(cell => cell.blocks.includes(block) && (state.cells[cell.id]?.status ?? 'queued') === status).length;
    lines.push(block.padEnd(15) + pad(counts('complete'), 6) + pad(counts('running'), 8) + pad(counts('paused'), 7) + pad(counts('queued'), 7) + pad(counts('parked'), 7) + pad(counts('trimmed'), 8));
  }
  const by = (status: string) => cells.filter(cell => state.cells[cell.id]?.status === status), progress = (cell: Cell) => readJson<Progress>(files.run(cell.id).progress);
  if (by('running').length) lines.push('', 'Running:');
  for (const cell of by('running')) { const item = progress(cell); lines.push('  ' + cell.id + ': ' + (item ? 'year ' + item.year + ' of ' + item.years + ', ' + item.rate + ' years an hour, ' + item.memory + ' MB, last scene ' + Math.round((now - item.at) / 1000) + ' s ago' : 'starting')); }
  if (by('paused').length) lines.push('', 'Paused:');
  for (const cell of by('paused')) lines.push('  ' + cell.id + ': year ' + (progress(cell)?.year ?? 0) + ' · ' + state.cells[cell.id].reason + (state.cells[cell.id].resumeAt > now ? ' · again at ' + when(state.cells[cell.id].resumeAt) : ''));
  if (by('parked').length) lines.push('', 'Parked (`start --retry-parked` once mended):');
  for (const cell of by('parked')) lines.push('  ' + cell.id + ': ' + state.cells[cell.id].reason);
  lines.push('');
  for (const [name, window] of [['Week, all models', state.windows.shared], ['Week, Fable', state.windows.fable]] as const) lines.push(name + ': ' + (window ? percent(window.utilization) + ', resets ' + when(window.resetsAt) + ' (read ' + when(window.at) + ')' : 'not read yet'));
  if (state.windows.limit) lines.push('Limit reached: ' + state.windows.limit);
  lines.push('API: ' + money(state.api.spent) + ' spent, ' + money(state.api.reserved) + ' set aside; API-pool runs stop starting at $' + limits.apiPoolDollars + ', everything at $' + limits.apiDollars);
  for (const [pool, reason] of Object.entries(state.blocked)) lines.push('Blocked, ' + pool + ' pool: ' + reason);
  lines.push('', 'Share of a week per finished 50-year plan run:');
  for (const [model, item] of Object.entries(state.measured)) lines.push('  ' + model + ': ' + percent(item.shared, 2) + (item.fable ? ' (Fable window ' + percent(item.fable, 2) + ')' : '') + ', ' + item.runs + ' run' + (item.runs === 1 ? '' : 's'));
  for (const [model, share] of Object.entries(estimates)) if (!state.measured[model]) lines.push('  ' + model + ': ' + percent(share, 1) + ' (estimate, none finished)');
  const forecast = state.forecast;
  if (forecast) lines.push('Forecast of ' + when(forecast.at) + ': the plan runs left need ' + percent(forecast.demand) + ' of a week, ' + percent(forecast.capacity) + ' is available' + (forecast.fits ? '' : ': IT DOES NOT FIT; the last core runs will not be reached') + (forecast.trimmed.length ? '; ' + forecast.trimmed.length + ' runs trimmed' : '') +
    (forecast.unmeasuredFable ? '. Not counted: Fable, perhaps ' + percent(forecast.unmeasuredFable) + ' more (no Fable run measured yet)' : ''));
  if (state.next.length) lines.push('', 'Next: ' + state.next.join(', '));
  return lines.join('\n');
}

async function start(directory: string, flags: string[], accept: boolean) {
  const files = paths(directory);
  if (locked(files.lock)) { console.log('The bench is already running. Stop it first to change what it may run.'); process.exitCode = 1; return; }
  const missing = scenarioOrder.flatMap(scenario => seeds.map(seed => ({ scenario, seed }))).filter(place => !existsSync(worldFile(place)));
  if (missing.length) console.log(missing.length + ' founding worlds are missing; runs on them wait until `worlds` has made them.');
  const state = readJson<State>(files.state), identity = await claudeAccount();
  if (!identity) console.log('Nobody is signed in to Claude (or `claude` is not on the PATH): plan runs wait until someone is.');
  if (identity && state?.account && !accept && accountHash(state.salt, identity) !== state.account) { console.log(accountProblem); process.exitCode = 1; return; }
  mkdirSync(directory, { recursive: true });
  const log = openSync(files.log, 'a');
  // Detached: a session of its own, so closing the terminal (or a Claude session) does not end it.
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'daemon', '--dir', directory, ...flags], { detached: true, stdio: ['ignore', log, log], env: processEnvironment(), cwd: root });
  closeSync(log);
  let ended = false;
  child.on('exit', () => { ended = true; });
  child.unref();
  for (let wait = 0; wait < 100 && !ended; wait++) {
    await new Promise(done => setTimeout(done, 100));
    if (readJson<State>(files.state)?.pid === child.pid) { console.log('The bench daemon is running (process ' + child.pid + '). Log: ' + files.log); return; }
  }
  console.log('The bench daemon did not start. The end of ' + files.log + ':\n' + readFileSync(files.log, 'utf8').split('\n').slice(-8).join('\n'));
  process.exitCode = 1;
}
async function stop(directory: string) {
  const files = paths(directory);
  if (!locked(files.lock)) { console.log('The bench is not running.'); return; }
  process.kill(Number(readFileSync(files.pid, 'utf8')), 'SIGTERM');
  console.log('Asked the bench to stop; each run pauses after the scene it is playing.');
  for (let wait = 0; wait < 600 && locked(files.lock); wait++) await new Promise(done => setTimeout(done, 500));
  console.log(locked(files.lock) ? 'Some runs are still finishing a scene; `status` shows when they are done.' : 'Stopped.');
}
/** The daemon in this process, until it is done or told to stop. */
export async function serve(options: DaemonOptions) {
  const daemon = new Daemon(options);
  for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => daemon.stop());
  process.on('SIGHUP', () => {});
  await daemon.run();
  return daemon;
}
/** Measures the finished runs. Nothing is written that still names whose machine or account made them. */
async function metrics(directory: string) {
  const files = paths(directory), state = readJson<State>(files.state), [email] = (await claudeAccount())?.split('\n') ?? [], identity = { ...machineIdentity(), ...(email ? { account: { email } } : {}) };
  // The new measures only once the choice on the scripts is made (docs/bench-v1-addendum.md, section 2).
  const v2 = !!readChoice(directory), skipped: string[] = [], runs = benchCells().filter(cell => state?.cells[cell.id]?.status === 'complete').flatMap(cell => {
    const { share, cost } = state!.cells[cell.id], run = files.run(cell.id), progress = readJson<Progress>(run.progress)!;
    try { return [{ cell, ranked: !cell.blocks.some(block => block.startsWith('preview')), share, cost, versions: progress.versions, strategies: progress.strategies, profile: progress.profile, world: progress.world, metrics: runMetrics(run.database, undefined, { v2 }) }]; }
    catch (error) { skipped.push(cell.id + ': ' + (error instanceof Error ? error.message : String(error))); return []; }
  });
  const { value } = scrub(JSON.parse(JSON.stringify({ at: new Date().toISOString(), runs, skipped })) as object, identity);
  assertClean(value, identity, 'The measures');
  writeJson(files.metrics, value);
  console.log(runs.length + ' finished runs measured: ' + files.metrics + skipped.map(line => '\nNot measured: ' + line).join(''));
  if (skipped.length) process.exitCode = 1;
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { only: { type: 'string' }, dir: { type: 'string', default: benchDirectory }, force: { type: 'boolean', default: false }, 'accept-account': { type: 'boolean', default: false }, 'retry-parked': { type: 'boolean', default: false } } });
  const [command, name] = positionals, directory = resolve(values.dir!), cells = benchCells();
  const options = { ...(values.only === undefined ? {} : { only: values.only }), acceptAccount: values['accept-account'], retryParked: values['retry-parked'] };
  if (values.only !== undefined && values.only !== 'all') for (const part of values.only.split(',')) if (!cells.some(cell => selected(cell, part))) throw new Error('No cell or block is called ' + part + '. `list` shows them.');
  if (command === 'worlds') {
    const key = apiKey();
    if (!key) throw new Error('The foundings are made by Haiku on the API: set ANTHROPIC_API_KEY in .env.');
    const result = await foundWorlds({ force: values.force, server: { anthropic: { key } }, log: stamp, spent: cost => recordSpend(paths(directory).spend, 'foundings', cost) });
    console.log(result.founded.length + ' worlds founded by ' + haikuReferee.model + '.' + (result.failed.length ? ' FAILED:\n' + result.failed.join('\n') : ''));
    if (result.failed.length) process.exitCode = 1;
  } else if (command === 'start') await start(directory, process.argv.slice(3).filter((item, index, all) => item !== '--dir' && all[index - 1] !== '--dir'), values['accept-account']!);
  else if (command === 'daemon') await serve({ ...live(directory), ...options });
  else if (command === 'stop') await stop(directory);
  else if (command === 'status') console.log(readStatus(directory, cells));
  else if (command === 'list') for (const cell of cells.filter(cell => selected(cell, values.only))) console.log(cell.id.padEnd(50) + cell.pool.padEnd(6) + (played(cell) + ' years').padEnd(10) + cell.blocks.join(', ').padEnd(24) + residents(cell) + ' · ' + [...new Set(cell.agents.map(agent => agent.strategy))].join(' + '));
  else if (command === 'metrics') await metrics(directory);
  else if (command === 'run') {
    if (!cells.some(cell => cell.id === name)) throw new Error('Name one cell; `list` shows them.');
    const daemon = await serve({ ...live(directory), ...options, only: name, foreground: true });
    const state = daemon.state.cells[name];
    console.log(name + ': ' + state.status + (state.reason ? ' (' + state.reason + ')' : '') + (Object.values(daemon.state.blocked).length ? ' · ' + Object.values(daemon.state.blocked).join('; ') : ''));
    if (state.status !== 'complete') process.exitCode = 1;
  } else throw new Error('Use: worlds, start, status, stop, run <cell>, list or metrics.');
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main().catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
