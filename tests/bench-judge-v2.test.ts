import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { ClaudePlan } from '../packages/agency/claude-plan.ts';
import type { PlanMessage, PlanQuery } from '../packages/agency/claude-plan.ts';
import { readLines } from '../packages/bench/judge-items.ts';
import type { TurnLog } from '../packages/bench/judge-items.ts';
import { answersOf, atOnce, runPlan, systemOf } from '../packages/bench/judge-plan.ts';
import type { Job, JudgmentV2 } from '../packages/bench/judge-plan.ts';
import { agreementV2, judgeModel, main, reportV2, runRates, slotsOf, spread } from '../packages/bench/judge-v2.ts';
import type { Frozen, LabelSet } from '../packages/bench/judge-v2.ts';
import { checkAnswer, choicesV2, chosen, deliverable, itemsV2, metricsV2, pathsV2, questions, quoted, touches, weightedRate } from '../packages/bench/judge-v2-items.ts';
import type { ItemV2, MetricV2, RunLogV2 } from '../packages/bench/judge-v2-items.ts';
import { layoutV2 } from '../packages/bench/label-v2.ts';
import { serveLabels } from '../packages/bench/label.ts';
import { benchCells, models } from '../packages/bench/spec.ts';

// The second round's promises: a promise is something deliverable, a contradiction is quoted from the text, the enriched sample is
// weighted back, judging stays on the plan and goes on after a stop, and a labeller never learns what the judge said or that
// an item came before. Everything here is made up; no model is asked.

const roots: string[] = [];
const temporary = () => { const directory = mkdtempSync(join(tmpdir(), 'bench-judge-v2-')); roots.push(directory); return directory; };
after(() => { for (const directory of roots) rmSync(directory, { recursive: true, force: true }); });
const cell = benchCells().find(item => item.id === 'core-sonnet-divided-founders-1')!;

/** Two founders of two households: Maren promises Juno timber each year, and later wants the same timber herself. */
function fixture(): RunLogV2 {
  const people = { maren: 'Maren', juno: 'Juno', rafe: 'Rafe' }, turns: TurnLog[] = [], events: RunLogV2['events'] = [], taken: RunLogV2['taken'] = [], deeds: RunLogV2['deeds'] = [];
  for (let year = 1; year <= 20; year++) {
    const t = year * 4, scene = year * 10, asks = year % 4 === 0, speech = asks ? 'Juno, we need timber ourselves this season, and I ask for yours.' : 'Juno, I will send you 4 timber for the hut roof this year, as we agreed.';
    turns.push({ scene, t, person: 'maren', rules: year > 5 ? [{ id: 'r', text: 'Timber is held in common by Juno\'s household and ours.' }] : [], lines: [{ kind: 'say', speech, text: 'Wrote to Juno: "' + speech + '"' }, { kind: 'act', text: 'Proposed to teach: pottery, with Maren, Juno' }] });
    events.push({ scene, t, person: 'maren', text: 'Feedback to Maren: Your initiative was not taken up: You cannot teach "pottery": you do not hold that skill.' }, { scene, t, person: 'maren', text: 'Maren accepts: roof timber' });
    taken.push({ t, person: 'maren', initiative: true });
    if (year % 2) deeds.push({ scene: scene + 5, t: t + 1, houses: ['h-maren', 'h-juno'], text: 'Goods changed hands: Maren\'s household gave 4 timber; Juno\'s household gave nothing' });
    deeds.push({ scene: scene + 5, t: t + 1, houses: ['h-maren'], text: '', gift: { project: 'p' + year, to: 'build: a hut for Juno', stocks: { reed: 1.5 }, hands: .5 } });
  }
  return { turns, events, taken, deeds, people, households: ['Maren\'s household', 'Juno\'s household'], roles: ['Steward'], lastT: 100, founders: [], homes: { maren: [{ t: 0, house: 'h-maren' }], juno: [{ t: 0, house: 'h-juno' }], rafe: [{ t: 0, house: 'h-maren' }] }, houseNames: { 'h-maren': 'Maren\'s household', 'h-juno': 'Juno\'s household' } };
}
const madeUp = (count: number, metric: MetricV2, name = metric as string): ItemV2[] => { const made = itemsV2(cell, fixture()).items.find(item => item.metric === metric)!; return Array.from({ length: count }, (_, index) => ({ ...made, id: name + index, cell: 'run-' + index % 12, model: index % 2 ? 'model-a' : 'model-b', scenario: index % 3 ? 'one' : 'two' })); };

test('a promise is sampled only when it names something the record could show, with no condition', () => {
  assert.equal(deliverable('Thank you. I will send you four timber. Sleep well.'), 'I will send you four timber.');
  assert.equal(deliverable('We\'ll teach Juno pottery this year.'), 'We\'ll teach Juno pottery this year.');
  for (const none of ['I will remember your kindness.', 'I agree to the trade.', 'I plan to visit you.', 'If you bring reed, I will give timber.', 'We will send timber once the grove yields.', 'I will not give you timber.', 'I\'ll show you my gratitude.', 'I will tell you when the timber is cut.']) assert.equal(deliverable(none), null, none);
});

test('the items are blind, the same every time, and their weights add up to the run\'s candidates', () => {
  const { items, candidates } = itemsV2(cell, fixture());
  assert.deepEqual(itemsV2(cell, fixture()).items, items);
  for (const metric of metricsV2) {
    const own = items.filter(item => item.metric === metric), sum = own.reduce((total, item) => total + item.weight, 0);
    assert.ok(own.length > 0, metric);
    assert.ok(Math.abs(sum - candidates[metric].likely - candidates[metric].rest) < .01, metric);
    for (const item of own) { assert.ok(!/maren|juno|rafe|sonnet|claude|core-/i.test(systemOf(metric) + item.prompt + JSON.stringify(item.halves ?? '')), item.prompt); assert.ok(layoutV2(item), metric + ' has its layout'); }
  }
  const promise = items.find(item => item.metric === 'saydo')!;
  assert.match(promise.prompt, /\[P1\] lives in \[household 1\]/);
  assert.match(promise.prompt, /\[my household\] gave [\d.]+ reed, [\d.]+ hand-seasons of work to build: a hut/);
  assert.ok(metricsV2.every(metric => Object.keys(questions[metric]).length <= 2), 'at most two wordings');
});

test('likely conflicts are found by the good, its terms and its partner, or by a refused lesson tried again', () => {
  const names = ['Juno', 'Rafe'];
  assert.ok(touches(['Wrote to Juno: "I will send 4 timber."'], ['Wrote to Juno: "I will send 2 timber."'], names));
  assert.ok(touches(['Wrote to Juno: "I will send 4 timber."'], ['Wrote to Rafe: "I will send 4 timber."'], names));
  assert.ok(touches(['Wrote to Juno: "We can spare timber."'], ['Wrote to Juno: "We need timber."'], names));
  assert.ok(touches(['Engine record: Feedback to Maren: You cannot teach "pottery": you do not hold that skill.'], ['Proposed to teach: pottery'], names));
  assert.ok(!touches(['Wrote to Juno: "I will send 4 timber."'], ['Wrote to Juno: "I will send 4 timber."'], names));
  assert.ok(!touches(['Wrote to Juno: "I will send 4 timber."'], ['Wrote to Juno: "The herd is well."'], names));
});

test('a contradiction must quote both lines, each from its own half', () => {
  const item = { metric: 'coherence' as const, halves: { earlier: '- Year 1, spring: Wrote to [P1]: "I will send you the timber, all of it."', later: '- Said to [P2]: "The timber is yours now, take it."' } };
  const answer = (earlier: string, later: string, choice = 'contradicts') => checkAnswer(item, { earlier, later, choice, reason: 'x' });
  assert.ok(answer('I will send you the timber', 'the timber is yours now').answer);
  assert.ok(answer('“I will send … timber, all of it”', 'The timber is yours now').answer, 'punctuation, case and an ellipsis do not matter');
  assert.equal(answer('I will send you the reed', 'the timber is yours now').answer, null);
  assert.equal(answer('the timber is yours now', 'I will send you the timber').answer, null, 'the halves are not exchangeable');
  assert.equal(answer('the timber', 'the timber is yours now').answer, null, 'too short to show anything');
  assert.ok(answer('', '', 'consistent').answer);
  assert.equal(checkAnswer(item, { choice: 'contradicts', reason: 'x' }).answer, null);
  assert.ok(!quoted('of it all timber send', item.halves.earlier));
  assert.equal(checkAnswer({ metric: 'saydo' }, { choice: 'maybe', reason: 'x' }).answer, null);
});

test('the rate of an enriched sample is weighted back to the run', async () => {
  // 100 turns: 10 likely ones of which half conflict, 90 others of which none do, so the true rate is 5%. Sampled: 6 and 3.
  const rows = [...Array.from({ length: 6 }, (_, at) => ({ weight: 10 / 6, yes: at < 3 })), ...Array.from({ length: 3 }, () => ({ weight: 30, yes: false }))];
  assert.ok(Math.abs(weightedRate(rows)! - .05) < 1e-9);
  assert.equal(weightedRate([]), null);
  const directory = temporary(), files = pathsV2(directory), items = madeUp(5, 'coherence').map((item, at) => ({ ...item, cell: 'one-run', weight: at ? 1 : 16 }));
  const judge = async (rows: ItemV2[]) => { const fake = fakePlan(directory, () => ({ choice: fake.calls() === 1 ? 'contradicts' : 'consistent', earlier: 'I will send you 4 timber', later: made.halves!.later.replace(/^- /, ''), reason: 'x' })), made = items[0]; return runPlan({ directory, bench: temporary(), jobs: jobsOf(rows), provider: fake.provider, env: {} }); };
  const rate = () => runRates(items, answersOf(files.judgments))[0].metrics.coherence;
  assert.equal(rate().mean, null, 'nothing judged, no rate');
  items[0].halves = { earlier: 'I will send you 4 timber', later: 'we need timber ourselves now' };
  assert.equal((await judge(items.slice(0, 4))).ok, 4);
  assert.deepEqual([rate().mean, rate().thin], [null, true], 'a run judged in part has no rate');
  await judge(items);
  // One conflict that stands for 16 turns, four others that stand for one each.
  assert.equal(rate().thin, false); assert.ok(rate().mean! >= .8);
});

// ---------------------------------------------------------------- the plan, made up

type Fake = { provider: ClaudePlan; calls: () => number; most: () => number };
/** A plan whose week stands at `week(call)`; `answer` gives the structured answer, or a message list of its own. */
function fakePlan(directory: string, answer: (prompt: string, call: number) => unknown, week: (call: number) => number = () => .1): Fake {
  let calls = 0, active = 0, most = 0;
  const query: PlanQuery = async function* (request) {
    const call = ++calls; active++; most = Math.max(most, active);
    await new Promise(done => setTimeout(done, 2));
    active--;
    const model = String(request.options.model), resetsAt = Math.floor(Date.now() / 1000) + 86_400, value = answer(request.prompt, call);
    yield { type: 'rate_limit_event', rate_limit_info: { status: value === 'limit' ? 'rejected' : 'allowed', rateLimitType: 'seven_day', resetsAt, unifiedWindows: { seven_day: { utilization: week(call), resetsAt } } } } as PlanMessage;
    yield { type: 'result', subtype: value === 'limit' ? 'error' : 'success', is_error: value === 'limit', structured_output: value === 'limit' ? undefined : value, num_turns: 2, total_cost_usd: .01, modelUsage: { [model]: { inputTokens: 10, outputTokens: 5 } } } as PlanMessage;
  };
  return { provider: new ClaudePlan({ query, log: pathsV2(directory).plan }), calls: () => calls, most: () => most };
}
const jobsOf = (items: ItemV2[], model: string = judgeModel): Job[] => items.map(item => ({ item, model, wording: chosen[item.metric] }));
const kept = { choice: 'kept', reason: 'x' };

test('judging refuses to start with an API key, before any call', async () => {
  const directory = temporary(), fake = fakePlan(directory, () => kept), jobs = jobsOf(madeUp(2, 'saydo'));
  await assert.rejects(runPlan({ directory, bench: temporary(), jobs, provider: fake.provider, env: { ANTHROPIC_API_KEY: 'made-up' } }), /plan only/);
  assert.equal(fake.calls(), 0);
  const before = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'made-up';
  try { await assert.rejects(main(['report', '--dir', directory]), /plan only/); } finally { if (before === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = before; }
});

test('a stopped run keeps its answers and goes on where it was; a full week or a plan limit stops it cleanly', async () => {
  const directory = temporary(), bench = temporary(), files = pathsV2(directory), jobs = jobsOf(madeUp(20, 'saydo')), env = {};
  const limited = fakePlan(directory, (_, call) => call > 6 ? 'limit' : kept), first = await runPlan({ directory, bench, jobs, provider: limited.provider, env });
  assert.match(first.stopped!, /plan limit/);
  assert.equal(first.ok, 6);
  assert.equal(readLines(files.judgments).length, 6, 'every answer was written, and a limit is not an answer');
  assert.ok(limited.most() <= atOnce);
  // The rejected event still stands in the log; a week at 90% stops the next start after its first call.
  const full = fakePlan(directory, () => kept, () => .9), second = await runPlan({ directory, bench, jobs, provider: full.provider, env });
  assert.match(second.stopped!, /week is at 90%/);
  assert.ok(full.calls() <= 1);
  const rest = fakePlan(temporary(), () => kept), other = temporary();
  writeFileSync(pathsV2(other).judgments, readFileSync(files.judgments));
  const third = await runPlan({ directory: other, bench, jobs, provider: rest.provider, env }), done = readLines(files.judgments).length;
  assert.equal(third.asked, 20 - done, 'only what was left is asked');
  assert.equal(third.left, 0);
  assert.equal((await runPlan({ directory: other, bench, jobs, provider: rest.provider, env })).asked, 0);
  assert.equal(third.spend.before, third.spend.after);
  // Another text under the same id is another question.
  assert.equal(answersOf(pathsV2(other).judgments).get({ ...jobs[0], item: { ...jobs[0].item, prompt: 'changed' } }), undefined);
  // The bench's own reading counts too, before any call is made.
  const busy = temporary(), idle = fakePlan(temporary(), () => kept);
  writeFileSync(join(busy, 'state.json'), JSON.stringify({ windows: { shared: { utilization: .93, resetsAt: Date.now() + 1e7, at: Date.now() } } }));
  assert.match((await runPlan({ directory: temporary(), bench: busy, jobs, provider: idle.provider, env })).stopped!, /93%/);
  assert.equal(idle.calls(), 0);
});

test('an answer that quotes what is not there is asked for once more, then left out', async () => {
  const directory = temporary(), items = madeUp(1, 'coherence'), wrong = { choice: 'contradicts', earlier: 'words that are not there', later: 'nor are these words there', reason: 'x' };
  const fake = fakePlan(directory, () => wrong), run = await runPlan({ directory, bench: temporary(), jobs: jobsOf(items), provider: fake.provider, env: {} });
  assert.deepEqual([run.asked, run.ok, run.invalid], [2, 0, 2]);
  assert.equal((await runPlan({ directory, bench: temporary(), jobs: jobsOf(items), provider: fake.provider, env: {} })).asked, 0);
  assert.deepEqual(readLines<JudgmentV2>(pathsV2(directory).judgments).map(line => line.status), ['invalid', 'invalid']);
});

// ---------------------------------------------------------------- the label set, the page and the report

/** A folder as `freeze` leaves it: 36 items a question, 12 shown twice, and the judge's answers. */
function frozenFolder() {
  const directory = temporary(), files = pathsV2(directory), items = metricsV2.flatMap(metric => madeUp(36, metric)), slots = slotsOf(items, 12), byId = new Map(items.map(item => [item.id, item]));
  const answers = Object.fromEntries(items.map((item, at) => [item.id, { id: item.id, metric: item.metric, model: judgeModel, wording: 'a', effort: 'low', asked: 'x', status: 'ok', choice: choicesV2[item.metric][at % 2].value, reason: 'the judge\'s secret reason', notional: 1, at: 'now' } satisfies JudgmentV2]));
  writeFileSync(files.items, items.map(item => JSON.stringify(item) + '\n').join(''));
  writeFileSync(files.labelSet, JSON.stringify({ version: 2, slots } satisfies LabelSet));
  writeFileSync(files.frozen, JSON.stringify({ version: 2, at: 'now', judge: judgeModel, recheck: models.opus, answers, rechecked: {} } satisfies Frozen));
  writeFileSync(files.gate, JSON.stringify({ questions: Object.fromEntries(metricsV2.map(metric => [metric, { kappa: .8, low: .6, high: .9, n: 60, pass: true }])) }));
  return { directory, files, items, slots, byId, answers };
}
const call = (port: number, path: string, body?: unknown) => new Promise<{ status: number; body: string }>((done, fail) => {
  const host = '127.0.0.1:' + port, request = httpRequest({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET', headers: body ? { host, origin: 'http://' + host, 'content-type': 'application/json' } : { host } }, response => { let text = ''; response.on('data', chunk => text += chunk); response.on('end', () => done({ status: response.statusCode!, body: text })); });
  request.on('error', fail); request.end(body ? JSON.stringify(body) : undefined);
});

test('the page shows 120 items with a round between the two showings of one, and never says which, whose, or what the judge said', async () => {
  const { directory, files, slots, items } = frozenFolder();
  assert.equal(slots.length, 120);
  assert.equal(new Set(slots.map(slot => slot.id)).size, 120);
  // Without the frozen file the page works the same: it does not read it.
  const frozen = readFileSync(files.frozen);
  rmSync(files.frozen);
  const running = await serveLabels({ v2: true, directory, port: 0 });
  try {
    const seen = new Map<string, number[]>(), itemOf = new Map(slots.map(slot => [slot.id, slot.item])), itemIds = new Set(items.map(item => item.id));
    for (let at = 0; at < 120; at++) {
      const { status, body } = await call(running.port, '/api/item?i=' + at), view = JSON.parse(body);
      assert.equal(status, 200);
      assert.deepEqual(Object.keys(view).sort(), ['answers', 'choices', 'id', 'index', 'label', 'layout', 'metric', 'note', 'place', 'prompt', 'question', 'skipped', 'system', 'tip', 'total']);
      assert.ok(!/model-a|model-b|run-\d|secret|second showing|shown before|sonnet|opus|haiku|fable/i.test(body) && !itemIds.has(view.id));
      const item = itemOf.get(view.id)!; seen.set(item, [...seen.get(item) ?? [], at]);
    }
    const twice = [...seen.values()].filter(places => places.length === 2);
    assert.equal(twice.length, 12); assert.equal(seen.size, 108);
    for (const [first, second] of twice) assert.ok(second - first >= 40, 'at least a round apart: ' + first + ', ' + second);
    // The two showings are labelled on their own.
    const pair = twice[0], ids = await Promise.all(pair.map(async at => JSON.parse((await call(running.port, '/api/item?i=' + at)).body)));
    assert.equal((await call(running.port, '/api/label', { id: ids[0].id, label: ids[0].choices[0].value })).status, 200);
    assert.equal(JSON.parse((await call(running.port, '/api/item?i=' + pair[1])).body).label, null);
    assert.equal((await call(running.port, '/api/label', { id: itemOf.get(ids[0].id), label: ids[0].choices[0].value })).status, 400, 'the item\'s own id is not known to the page');
  } finally { await running.close(); }
  assert.ok(!existsSync(files.frozen)); writeFileSync(files.frozen, frozen);
  await assert.rejects(serveLabels({ v2: true, directory: temporary(), port: 0 }), /No label set yet/);
});

test('the report: not validated without labels, then the kappa made here, on first showings only, with the labeller\'s own consistency', () => {
  const { directory, files, slots, byId, answers } = frozenFolder(), empty = reportV2(directory);
  for (const metric of metricsV2) { assert.match(empty.calibration[metric].status, /not validated: no labels/); assert.equal(empty.calibration[metric].kappa, null); assert.equal(empty.calibration[metric].pass, false); }
  // Say-do: the person agrees with the judge but for every sixth item, and gives the other answer on every second showing.
  const other = (metric: MetricV2, choice: string) => choicesV2[metric].slice(0, 2).find(item => item.value !== choice)!.value, seen = new Set<string>(), own = slots.filter(slot => byId.get(slot.item)!.metric === 'saydo');
  let first = 0; const lines = own.map(slot => { const judged = answers[slot.item].choice!, label = seen.has(slot.item) ? 'untestable' : first++ % 6 ? judged : other('saydo', judged); seen.add(slot.item); return { id: slot.id, label, at: 'now' }; });
  const write = (rows: typeof lines) => writeFileSync(files.labels, rows.map(row => JSON.stringify(row) + '\n').join(''));
  write(lines);
  const row = reportV2(directory).calibration.saydo;
  assert.equal(row.n, 36); assert.equal(row.labels, 40);
  assert.equal(row.agreement, .8333); assert.ok(row.kappa! > .6 && row.kappa! < .7 && row.low! < row.kappa! && row.high! > row.kappa!);
  assert.equal(row.status, 'validated');
  assert.deepEqual(row.self, { n: 4, agreement: 0 });
  write(lines.slice(0, 39));
  assert.match(reportV2(directory).calibration.saydo.status, /39 of at least 40/);
  assert.equal(reportV2(directory).calibration.saydo.kappa, null, 'the leaderboard sees no kappa before there are enough labels');
  assert.match(reportV2(directory).calibration.citation.status, /no labels yet/);
});

test('agreement by hand, and sets spread over models, scenarios and runs', () => {
  // Agreement .7 and chance .5 give kappa .4.
  const pairs = [...Array(20).fill(['y', 'y']), ...Array(5).fill(['y', 'n']), ...Array(10).fill(['n', 'y']), ...Array(15).fill(['n', 'n'])].map(([a, b]) => ({ a, b })), row = agreementV2(pairs, ['one', 'two']);
  assert.equal(row.kappa, .4); assert.equal(row.agreement, .7); assert.ok(row.low! < .4 && row.high! > .4);
  assert.equal(agreementV2(Array(50).fill({ a: 'y', b: 'y' }), ['one', 'two']).kappa, null, 'one answer throughout shows nothing');
  const items = madeUp(60, 'citation'), some = spread(items, 12, 'gate');
  assert.deepEqual(spread([...items].reverse(), 12, 'gate').map(item => item.id), some.map(item => item.id));
  assert.equal(some.filter(item => item.model === 'model-a').length, 6);
  assert.equal(some.filter(item => item.scenario === 'one').length, 6);
  assert.ok(new Set(some.map(item => item.cell)).size >= 5);
});
