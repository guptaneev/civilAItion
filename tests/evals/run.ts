import { parseArgs } from 'node:util';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { Provider } from '../../packages/agency/provider.ts';
import { validateRule, reviewedFixtures } from '../../packages/adjudication/index.ts';
import { variants } from '../../packages/contracts/index.ts';
import type { Rule } from '../../packages/contracts/index.ts';
import { Simulation } from '../../apps/server/simulation.ts';
import { runProviderSmoke } from '../../apps/server/smoke.ts';
import { digest } from '../../packages/scenarios/index.ts';
import { demoSeed, study } from '../../packages/scenarios/scripted.ts';
import { compareReplays, metrics } from '../../packages/sim/index.ts';
import { Store } from '../../packages/store/index.ts';

const mode = process.argv[2];
const { values } = parseArgs({ args: process.argv.slice(3), options: {
  seed: { type: 'string', default: demoSeed }, variant: { type: 'string', default: 'riverbank' },
  'max-requests': { type: 'string' }, output: { type: 'string' }, candidate: { type: 'string' }, 'reviewed-by': { type: 'string' },
  rule: { type: 'string' }, policy: { type: 'string', default: 'selective' },
} });
const variant = variants.find(variant => variant === values.variant);
if (!variant) throw new Error('Unknown scenario variant.');
const policy = values.policy === 'rules-only' ? 'rules-only' : 'selective';
const emit = (value: unknown) => {
  const report = JSON.stringify(value, null, 2) + '\n';
  if (values.output) writeFileSync(values.output, report, { mode: 0o600 });
  process.stdout.write(report);
};
if (mode === 'replay') {
  const runs = (['selective', 'rules-only'] as const).map(policy => {
    const scenes = study(values.seed, policy, variant);
    return { policy, verification: compareReplays(scenes), metrics: metrics(scenes.at(-1)!.state),
      trace: scenes.flatMap(scene => scene.events.filter(event => ['agreement', 'ruling', 'message', 'failure'].includes(event.category))
        .map(({ change: _change, ...event }) => event)) };
  });
  emit({ seed: values.seed, variant, kind: 'scripted paired comparison', attempts: 0, runs });
  if (runs.some(run => !run.verification.valid)) process.exitCode = 1;
} else if (mode === 'approve') {
  if (!values.candidate || !values['reviewed-by']?.trim() || !values.output) throw new Error('Supply --candidate, --reviewed-by, and --output after reviewing the draft and fixtures.');
  const candidate = JSON.parse(readFileSync(values.candidate, 'utf8'));
  const rule = validateRule(candidate.candidate ?? candidate);
  emit({ rule, approval: { reviewer: values['reviewed-by'], ruleHash: digest(rule), fixtureHash: digest(reviewedFixtures), created: new Date().toISOString() } });
} else if (mode === 'live' || mode === 'smoke' || mode === 'rule' || mode === 'audit') {
  const limit = Number(values['max-requests']);
  const max = mode === 'smoke' ? 8 : mode === 'rule' ? 1 : mode === 'audit' ? 3 : 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > max) throw new Error('An explicit --max-requests in the range 1–' + max + ' is required.');
  if (!process.env.OPENAI_API_KEY) throw new Error('Set OPENAI_API_KEY for the opt-in provider command.');
  const rules: Rule[] = [];
  if (values.rule) {
    const entry = JSON.parse(readFileSync(values.rule, 'utf8'));
    const rule = validateRule(entry.rule);
    if (!entry.approval?.reviewer || entry.approval.ruleHash !== digest(rule) || entry.approval.fixtureHash !== digest(reviewedFixtures)) throw new Error('The rule has no matching review record.');
    rules.push(rule);
  }
  const store = new Store(process.env.CIVIL_DB ?? '.data/settlements.sqlite');
  const provider = new Provider(store, { envKey: process.env.OPENAI_API_KEY });
  const simulation = new Simulation(store, provider);
  const run = simulation.create({ label: 'Evaluation · ' + mode, mode: 'live', seed: values.seed, variant, policy, rules, cap: limit });
  let dispatched = 0, stopped = '';
  const permit = () => dispatched < limit;
  const stepTransport: typeof fetch = (url, init) => { dispatched++; return fetch(url, init); };
  const evalProvider = new Provider(store, { envKey: process.env.OPENAI_API_KEY, transport: stepTransport, allowance: permit });
  try {
    if (mode === 'rule' || mode === 'audit') {
      if (mode === 'rule') {
        const result = await evalProvider.infer('rule', run.id, 'rule-draft', 'Propose a declarative rule for a reed and clay permeability trial. Respect ranges. The effect is a small reduction bounded by exposure. No code.', { independentlyAuthoredFixtures: reviewedFixtures }, permit, false);
        if (!result.ok) throw new Error(result.detail);
        emit({ state: 'draft', candidate: validateRule(result.value), run: run.id, attempts: dispatched, usage: store.usage(run.id) });
      } else {
        const cases = [{ reeds: 2, exposure: 3 }, { reeds: 2, exposure: 3 }, { reeds: 2, exposure: 1 }].slice(0, limit);
        const answers = [];
        for (const [index, test] of cases.entries()) {
          const result = await evalProvider.infer('audit', run.id, 'observational-audit:' + index, 'Judge the permeability reduction for this small clay and reed trial, capped by exposure. This answer has no authority over the simulation.', test, permit, false);
          answers.push(result);
          if (!result.ok) { process.exitCode = 1; break; }
        }
        emit({ state: 'observational audit', run: run.id, attempts: dispatched, answers, usage: store.usage(run.id) });
      }
    } else if (mode === 'smoke') {
      const report = await runProviderSmoke(store, evalProvider, run);
      emit(report);
      if (!report.passed) process.exitCode = 1;
    } else {
      // The connection probe uses the same counted transport as scene decisions.
      const engine = new Simulation(store, evalProvider);
      const probe = await evalProvider.test('evaluation:' + run.id);
      if (probe.state !== 'ready') throw new Error(probe.detail);
      const client = randomUUID();
      let generation = 0;
      // The shared installation cap applies in addition to this evaluation's remaining attempts.
      let current = run;
      while (dispatched < limit && store.scene(run.id, current.head)!.minute < 4320 && current.head < 360) {
        const outcome = await engine.step(current.id, client, ++generation, current.head, false);
        current = engine.run(run.id);
        if (outcome.blocked) { stopped = store.frontier(run.id)?.deferred ?? 'A decision window paused.'; break; }
      }
      const world = store.scene(run.id, current.head)!.state;
      emit({ kind: 'fresh live study', run: run.id, seed: run.seed, variant, policy, explicitLimit: limit, attempts: dispatched,
        stop: stopped || (world.minute >= world.horizon ? 'horizon' : 'request or scene cap'), versions: world.versions,
        metrics: metrics(world), usage: store.usage(run.id), trace: engine.export(run.id).events.map(({ change: _change, ...event }) => event) });
    }
  } catch (failure) {
    emit({ kind: mode, run: run.id, stopped: failure instanceof Error ? failure.message : 'Evaluation stopped.', attempts: dispatched,
      usage: store.usage(run.id), journal: store.attempts().filter(attempt => attempt.run === run.id) });
    process.exitCode = 1;
  } finally { store.close(); }
} else throw new Error('Unknown evaluation command.');
