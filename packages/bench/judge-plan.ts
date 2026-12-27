import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { ClaudePlan, PlanOutcome } from '../agency/claude-plan.ts';
import { lock, paths, readJson } from './files.ts';
import { readLines } from './judge-items.ts';
import { checkAnswer, chosen, pathsV2, questions, schemaV2 } from './judge-v2-items.ts';
import type { ItemV2, MetricV2, Wording } from './judge-v2-items.ts';
import type { State } from './queue.ts';
import { Usage } from './usage.ts';

// Bench judge, second round, part 2: asking the judge on the Claude plan. No API key is used or tolerated: the plan backend's
// environment is an allow list without one, and this refuses to start when one is set. Every answer is written when it
// arrives, so a stopped run goes on where it was, and nothing is asked twice.

/** Holding every later line against every earlier one takes some thought; the other two are read off. */
export const judgeEffort = { saydo: 'low', coherence: 'medium', citation: 'low' } as const satisfies Record<MetricV2, 'low' | 'medium'>;
/** Calls at once, and how full the shared week may be before judging stops (the runs of the bench go first). */
export const atOnce = 4, judgeWeekStop = .9;
/** An answer that does not fit its form, or quotes what is not there, is asked for once more. */
export const maxAttempts = 2;
/** Waits before asking again when the plan is throttled or overloaded, and how long to wait in all before stopping. */
const waits = [5_000, 20_000, 60_000];

export type Job = { item: ItemV2; model: string; wording: Wording };
export type JudgmentV2 = { id: string; metric: MetricV2; model: string; wording: Wording; effort: string; /** A hash of the exact question, so an answer to another text is never reused. */ asked: string;
  status: 'ok' | 'invalid'; choice?: string; reason?: string; earlier?: string; later?: string; why?: string; notional: number; at: string };

export const systemOf = (metric: MetricV2, wording: Wording = chosen[metric]) => { const text = questions[metric][wording]; if (!text) throw new Error('No wording ' + wording + ' for ' + metric + '.'); return text; };
const askedOf = ({ item, wording }: Pick<Job, 'item' | 'wording'>) => createHash('sha256').update(systemOf(item.metric, wording) + '\u0000' + item.prompt).digest('hex').slice(0, 16);
const keyOf = (id: string, model: string, asked: string) => id + '|' + model + '|' + asked;
/** The answers so far: `ok` by job, and how often each job was tried in vain. */
export function answersOf(file: string) {
  const ok = new Map<string, JudgmentV2>(), tried = new Map<string, number>();
  for (const line of readLines<JudgmentV2>(file)) { const key = keyOf(line.id, line.model, line.asked); if (line.status === 'ok') ok.set(key, line); else tried.set(key, (tried.get(key) ?? 0) + 1); }
  return { get: (job: Job) => ok.get(keyOf(job.item.id, job.model, askedOf(job))), tries: (job: Job) => tried.get(keyOf(job.item.id, job.model, askedOf(job))) ?? 0, count: ok.size };
}

/** Throws when an API key is in the environment: judging is paid by the plan or not at all. */
export function refuseKey(env: NodeJS.ProcessEnv = process.env) {
  if (Object.hasOwn(env, 'ANTHROPIC_API_KEY')) throw new Error('ANTHROPIC_API_KEY is set. This judge runs on the Claude plan only: unset the key (and do not use --env-file) and run it again.');
}
/** The API ledger outside the runs, as a fingerprint: it must read the same before and after judging. */
export const spendMark = (bench: string) => { const file = paths(bench).spend; return existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 16) : 'none'; };

export type PlanRun = { asked: number; ok: number; invalid: number; left: number; notional: number; stopped: string | null; week: { before: number | null; after: number | null }; spend: { before: string; after: string } };
export type PlanRunOptions = { directory: string; bench: string; jobs: Job[]; provider: Pick<ClaudePlan, 'call'>; env?: NodeJS.ProcessEnv; now?: () => number; wait?: (ms: number) => Promise<void>; parallel?: number };
/**
 * Asks the jobs that have no answer yet, a few at once. The first call goes alone, so the week's reading is fresh before more
 * follow. Ends early, with everything so far kept, at a plan limit, a lost sign-in or a week that is too full.
 */
export async function runPlan(options: PlanRunOptions): Promise<PlanRun> {
  refuseKey(options.env);
  const files = pathsV2(options.directory), now = options.now ?? Date.now, wait = options.wait ?? (ms => new Promise<void>(done => setTimeout(done, ms)));
  mkdirSync(files.directory, { recursive: true });
  const release = lock(files.lock);
  if (!release) throw new Error('Another judge is running in ' + files.directory + '.');
  try {
    const answers = answersOf(files.judgments), seen = new Set<string>(), usage = new Usage(), spend = spendMark(options.bench);
    const jobs = options.jobs.filter(job => { const key = keyOf(job.item.id, job.model, askedOf(job)); if (seen.has(key) || answers.get(job) || answers.tries(job) >= maxAttempts) return false; seen.add(key); return true; });
    const read = () => { usage.update([['', paths(options.bench).probe], ['judge', files.plan]]); };
    // The bench's own reading may be newer than both logs; the fuller of the two decides.
    const week = () => { read(); const own = usage.reading('shared', now()), theirs = readJson<Pick<State, 'windows'>>(paths(options.bench).state)?.windows?.shared;
      const values = [own && !own.reset ? own.utilization : null, theirs && theirs.resetsAt > now() ? theirs.utilization : null].filter((value): value is number => value !== null); return values.length ? Math.max(...values) : own ? 0 : null; };
    const started = now(), before = week(), out: PlanRun = { asked: 0, ok: 0, invalid: 0, left: jobs.length, notional: 0, stopped: null, week: { before, after: before }, spend: { before: spend, after: spend } };
    const full = () => { const value = week(); if (value !== null && value >= judgeWeekStop) out.stopped ??= 'the shared week is at ' + Math.round(value * 100) + '%'; else if (usage.overageAt !== null && usage.overageAt >= started) out.stopped ??= 'the plan is drawing separately billed usage'; };
    const one = async (job: Job) => {
      const { item, model, wording } = job, asked = askedOf(job);
      for (let attempt = answers.tries(job); attempt < maxAttempts && !out.stopped; attempt++) {
        let outcome: PlanOutcome;
        for (let tries = 0; ; tries++) {
          outcome = await options.provider.call({ model, instructions: systemOf(item.metric, wording), input: item.prompt, schema: schemaV2(item.metric), effort: judgeEffort[item.metric] }, { purpose: 'judge', metric: item.metric });
          out.asked++; out.notional += outcome.usage?.notional ?? 0;
          full();
          if (outcome.ok || !['rate_limit', 'provider_unavailable', 'network', 'timeout'].includes(outcome.code)) break;
          if (tries >= waits.length) { out.stopped ??= 'the plan does not answer (' + outcome.code + ')'; break; }
          if (out.stopped) break;
          await wait(waits[tries]);
        }
        // Nothing was decided: the job stays open for the next start.
        if (!outcome.ok && !['invalid_response', 'incomplete', 'refused'].includes(outcome.code)) { out.stopped ??= outcome.code === 'plan_limit' ? 'the plan limit is reached' : outcome.code === 'plan_login' ? 'the plan sign-in is missing' : 'the call failed (' + outcome.code + ')'; return; }
        const checked = outcome.ok ? checkAnswer(item, outcome.value) : { answer: null, why: outcome.code };
        const line = { id: item.id, metric: item.metric, model, wording, effort: judgeEffort[item.metric], asked }, end = { notional: outcome.usage?.notional ?? 0, at: new Date(now()).toISOString() };
        appendFileSync(files.judgments, JSON.stringify((checked.answer ? { ...line, status: 'ok', ...checked.answer, ...end } : { ...line, status: 'invalid', why: checked.why, ...end }) satisfies JudgmentV2) + '\n');
        if (checked.answer) { out.ok++; out.left--; return; }
        out.invalid++;
      }
    };
    full();
    if (jobs.length && !out.stopped) await one(jobs[0]);
    let next = 1;
    await Promise.all(Array.from({ length: Math.min(atOnce, options.parallel ?? atOnce) }, async () => { while (!out.stopped && next < jobs.length) await one(jobs[next++]); }));
    out.week.after = week(); out.spend.after = spendMark(options.bench);
    return out;
  } finally { release(); }
}
export const runText = (run: PlanRun) => run.asked + ' plan calls: ' + run.ok + ' answers, ' + run.invalid + ' not usable, ' + run.left + ' left' + (run.stopped ? '; stopped: ' + run.stopped : '') + '. List price $' + (run.notional / 1e6).toFixed(2) + ' (not billed). Shared week '
  + [run.week.before, run.week.after].map(value => value === null ? 'unknown' : Math.round(value * 100) + '%').join(' to ') + '. API ledger ' + (run.spend.before === run.spend.after ? 'unchanged (' + run.spend.after + ')' : 'CHANGED during this run, by this or another process') + '.';
