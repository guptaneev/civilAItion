// The Claude plan pilot: `usage` prints the plan's utilization, `smoke` sends one real engine prompt of each shape,
// `report` tables any study databases (Claude plan or OpenAI) by purpose and model.
//   node tests/evals/plan-pilot.ts usage [--log file]
//   node tests/evals/plan-pilot.ts smoke [--model haiku] [--log file]
//   node tests/evals/plan-pilot.ts report <database>...
import { parseArgs } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { ClaudePlan, planModel } from '../../packages/agency/claude-plan.ts';
import { Provider, settlementShapes, shapeName } from '../../packages/agency/provider.ts';
import type { SettlementShape } from '../../packages/agency/provider.ts';
import { Store } from '../../packages/store/index.ts';
import { settlementTransport } from '../fixtures/settlement.ts';
import { chattyAgents } from '../fixtures/settlement-study-agents.ts';
import { runSettlementStudy } from './settlement-study.ts';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { model: { type: 'string', default: 'haiku' }, log: { type: 'string' } } });
const [command, ...files] = positionals;

if (command === 'usage') console.log(JSON.stringify(await new ClaudePlan({ log: values.log }).utilization(), null, 1));
else if (command === 'smoke') {
  const model = planModel(values.model!);
  if (!model) throw new Error('Choose a Claude model.');
  const asked = new Map<SettlementShape, { instructions: string; view: unknown }>();
  const offline = settlementTransport(chattyAgents);
  await runSettlementStudy({ seeds: ['smoke'], years: 26, maxDollars: 10, repeats: 1, variantSeat: null, scenario: 'riverbank', live: false, parallel: false, narrator: true, verify: false, transport: async (url, init) => {
    if (init?.body) {
      const body = JSON.parse(String(init.body));
      const shape = settlementShapes.find(item => shapeName(item) === body.text?.format?.name);
      // The largest prompt of each shape, as the hardest case.
      if (shape && JSON.stringify(asked.get(shape)?.view ?? '').length < body.input.length) asked.set(shape, { instructions: body.instructions, view: JSON.parse(body.input) });
    }
    return offline(url, init);
  } });
  const store = new Store(':memory:'), provider = new Provider(store, { plan: { log: values.log, probeModel: model } });
  for (const shape of settlementShapes) {
    const request = asked.get(shape);
    if (!request) { console.log(shape + ': the offline run never asked for this shape'); process.exitCode = 1; continue; }
    const result = await provider.infer(shape, null, 'smoke:' + shape, request.instructions, request.view, () => true, true, { model });
    const row = store.attempts().find(item => item.id === result.attempts.at(-1));
    console.log(shape + ': ' + (result.ok ? 'ok' : result.code + ' ' + result.detail) + (row ? ' · in ' + row.input + ' (cached ' + row.cached + ') out ' + row.output + ' · ' + row.elapsed + ' ms' : ''));
    if (!result.ok) process.exitCode = 1;
  }
} else if (command === 'report' && files.length) {
  for (const file of files) {
    const db = new DatabaseSync(file, { readOnly: true });
    const plan = db.prepare('PRAGMA table_info(attempts)').all().some(row => row.name === 'notional');
    for (const row of db.prepare("SELECT id,data FROM runs WHERE id IN (SELECT run FROM attempts)").all()) {
      const run = JSON.parse(String(row.data));
      const head = db.prepare('SELECT minute FROM scenes WHERE run=? AND number=?').get(row.id as string, run.head);
      console.log('\n' + file + ' · ' + run.label + ' · year ' + Number(head?.minute ?? 0) / 4 + ' of ' + run.settlement?.years + ' · reasoning ' + JSON.stringify(run.settlement?.reasoning));
      // The founding call belongs to no run; it is listed with the run its database holds.
      console.table(db.prepare(`SELECT purpose,model,count(*) calls,sum(status<>'accepted') failed,round(avg(input)) input,round(avg(cached)) cached,round(avg(output)) output,round(avg(reasoning)) reasoning,
        round(avg(elapsed)) ms,round(sum(cost)/1e6,4) real_usd${plan ? ',round(sum(notional)/1e6,4) notional_usd,round(sum(pace)/1e6,4) pacing_usd' : ''} FROM attempts WHERE (run=? OR run IS NULL) AND purpose NOT IN ('probe','metadata') GROUP BY purpose,model`).all(row.id as string));
    }
    db.close();
  }
} else throw new Error('Use: usage, smoke or report <database>...');
