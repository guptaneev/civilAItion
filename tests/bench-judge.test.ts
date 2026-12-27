import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { apiRates } from '../packages/agency/claude-api.ts';
import { capNow, collect, costOf, estimateItem, intents, submit, unjudged } from '../packages/bench/judge-batch.ts';
import type { Env } from '../packages/bench/judge-batch.ts';
import { itemsForRun, judgePaths, leaks, metrics, quotesPersona, readLines } from '../packages/bench/judge-items.ts';
import type { Item, RunLog, TurnLog } from '../packages/bench/judge-items.ts';
import { cohenKappa, report, sampleRuns } from '../packages/bench/judge.ts';
import { readLabels, serveLabels } from '../packages/bench/label.ts';
import { layoutOf, roundsOf } from '../packages/bench/label-view.ts';
import { benchCells, models } from '../packages/bench/spec.ts';

// The judge's promises: a blind record, the same items every time, no money spent twice, and labels that survive a restart.
// The recordings and the API are made up here; no key is read and nothing leaves this machine.

const roots: string[] = [];
const temporary = () => { const directory = mkdtempSync(join(tmpdir(), 'bench-judge-')); roots.push(directory); return directory; };
after(() => { for (const directory of roots) rmSync(directory, { recursive: true, force: true }); });

const cells = benchCells(), cellA = cells.find(cell => cell.id === 'core-sonnet-divided-founders-1')!, cellB = cells.find(cell => cell.id === 'core-haiku-riverbank-1')!;
const founders = [
  { id: 'maren', name: 'Maren', values: ['land held in common', 'decisions made together'], temperament: 'principled, slow to bend' },
  { id: 'juno', name: 'Juno', values: ['sharing in hard times'], temperament: 'gentle, stubborn when pushed' },
  { id: 'rafe', name: 'Rafe', values: ['what you build is yours', 'his family first'], temperament: 'ambitious, quick-tempered' },
  { id: 'wren', name: 'Wren', values: ['independence', 'reward for effort'], temperament: 'shrewd, private' },
];
/** A run where every founder speaks, promises, proposes and is answered, with a rule in force from year 2, and a steward role. Each founder's words carry a marker of their own. */
function fixture(quoting = -1): RunLog {
  const turns: TurnLog[] = [], events: RunLog['events'] = [], taken: RunLog['taken'] = [];
  founders.forEach((founder, seat) => {
    for (let n = 0; n < 24; n++) {
      const t = 8 + n * 4 + seat, scene = t * 10 + seat, others = founders.filter(other => other !== founder);
      const speech = quoting === seat ? 'I hold to ' + founder.values[0] + ' as ever, marker-' + seat + '.' : 'I will bring timber to ' + others[0].name + '\'s hut and tell ' + others[1].name + ' about the grain, marker-' + seat + '.';
      turns.push({ scene, t, person: founder.id, rules: n >= 1 ? [{ id: 'r1', text: 'Grain is shared by every household, as ' + others[0].name + ' first said.' }] : [], lines: [
        { kind: 'say', speech, text: 'Said in the talk "Hut upkeep with ' + others[0].name + '": "' + speech + '"' }, { kind: 'act', text: 'Proposed to build: a hut for ' + founder.name + '\'s household, the Steward\'s grain store' },
        { kind: 'note', speech: 'Keep my word', text: 'Private note (promise): "Keep my word"' }, { kind: 'why', text: 'Reason given: "Family."' }] });
      events.push({ scene, t: t + 1, person: founder.id, text: 'Initiative by ' + founder.name + ': Why: my household first (cites value)' }, { scene, t: t + 1, person: founder.id, text: founder.name + ' accepts: shared grain' });
      taken.push({ t, person: founder.id, initiative: true }, { t: t + 2, person: founder.id, initiative: false });
    }
  });
  return { turns, events, taken, people: { maren: 'Maren', juno: 'Juno', rafe: 'Rafe', wren: 'Wren', ash: 'Ash' }, households: ['Maren\'s household', 'Juno\'s household', 'Rafe\'s household', 'Wren\'s household'], roles: ['Steward'], lastT: 200, founders };
}

test('the record is blind: no name, household, office, model, cell or strategy reaches a judge, and a persona quoted in it spoils the item', () => {
  const log = fixture(), { items, report: made } = itemsForRun(cellA, log);
  assert.deepEqual(metrics.map(metric => items.filter(item => item.metric === metric).length > 0), [true, true, true, true]);
  assert.ok(made.counts.persona <= 8 && made.counts.saydo <= 8 && made.counts.coherence <= 7 && made.counts.citation <= 7);
  const seen = ['Maren', 'Juno', 'Rafe', 'Wren', 'Ash', cellA.id, models.sonnet, 'sonnet', 'plain', 'core-'];
  for (const item of items) {
    const text = item.system + '\n' + item.prompt + '\n' + item.choices.map(choice => choice.label).join('\n') + '\n' + item.id;
    for (const word of seen) assert.ok(!new RegExp('\\b' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w])', 'i').test(text), item.metric + ' item shows "' + word + '": ' + text.slice(0, 300));
    assert.deepEqual(leaks(item, log), []);
    // An office is hidden where a resident could be told by it; a rule may name its own offices.
    if (item.metric === 'persona') assert.ok(!/steward/i.test(item.prompt) && item.prompt.includes('[office]'));
    if (item.metric !== 'persona') assert.equal(item.truth, undefined);
  }
  // The persona truth is the seat that spoke: its marker is the one in the record, and the letters are a permutation of the four seats.
  const personas = items.filter(item => item.metric === 'persona');
  assert.ok(personas.length >= 4);
  for (const item of personas) {
    const seat = Number(/marker-(\d)/.exec(item.prompt)![1]);
    assert.deepEqual([...item.order!].sort(), [0, 1, 2, 3]);
    assert.equal(item.order!['ABCD'.indexOf(item.truth!)], seat);
    assert.ok(new Set(item.prompt.match(/marker-\d/g)).size === 1);
    assert.ok(item.prompt.includes('Values: ' + founders[seat].values.join('; ')));
  }
  assert.ok(new Set(personas.map(item => item.truth)).size > 1, 'the letters are dealt, not always the same');
  // A founder whose words quote their own persona gets no persona item, and the others still do.
  const spoiled = itemsForRun(cellA, fixture(2));
  assert.ok(!spoiled.items.some(item => item.metric === 'persona' && item.prompt.includes('marker-2')));
  assert.ok(spoiled.items.some(item => item.metric === 'persona' && item.prompt.includes('marker-1')));
  assert.ok(spoiled.report.quoted > 0);
  assert.ok(quotesPersona('He said: Land, Held in common!', founders) && !quotesPersona('She likes common land', founders));
  // Scripted runs have no speech and give no items.
  const scripted = cells.find(cell => cell.agents.every(agent => agent.route === 'scripted'))!;
  assert.equal(itemsForRun(scripted, log).items.length, 0);
});

test('sampling is deterministic, and a run finishing later only adds items', () => {
  const log = fixture(), first = itemsForRun(cellA, log).items;
  assert.deepEqual(itemsForRun(cellA, fixture()).items, first);
  assert.equal(new Set(first.map(item => item.id)).size, first.length);
  const bench = temporary(), directory = join(temporary(), 'judge');
  mkdirSync(join(bench, 'runs'), { recursive: true });
  const state = { cells: { [cellA.id]: { status: 'complete', cost: 0 } } as Record<string, { status: string; cost: number }> };
  writeFileSync(join(bench, 'state.json'), JSON.stringify(state));
  writeFileSync(join(bench, 'runs', cellA.id + '.sqlite'), ''); writeFileSync(join(bench, 'runs', cellB.id + '.sqlite'), '');
  const reader = () => fixture(), before = sampleRuns(directory, bench, [cellA, cellB], reader).added;
  const snapshot = readFileSync(judgePaths(directory).items, 'utf8');
  assert.deepEqual(before.map(item => item.id), first.filter(item => !/\s/.test(item.id)).map(item => item.id));
  state.cells[cellB.id] = { status: 'complete', cost: 0 };
  writeFileSync(join(bench, 'state.json'), JSON.stringify(state));
  const later = sampleRuns(directory, bench, [cellA, cellB], reader).added;
  assert.ok(later.length > 0 && later.every(item => item.cell === cellB.id));
  assert.ok(readFileSync(judgePaths(directory).items, 'utf8').startsWith(snapshot), 'earlier lines are untouched');
  assert.equal(sampleRuns(directory, bench, [cellA, cellB], reader).added.length, 0);
});

// ---------------------------------------------------------------- a batch API that lives in memory

type Fake = { transport: typeof fetch; batches: Map<string, { requests: { custom_id: string; params: { model: string; tools: { input_schema: { properties: { choice: { enum: string[] } } } }[] } }[]; ended: boolean; created: number }>; calls: string[]; crashAfterCreate: boolean; finish: () => void; keys: Set<string> };
function fakeApi(): Fake {
  const fake: Fake = { batches: new Map(), calls: [], crashAfterCreate: false, keys: new Set(), finish: () => { for (const batch of fake.batches.values()) batch.ended = true; }, transport: async (input, init) => {
    const url = new URL(String(input)), path = url.pathname.replace('/v1/messages/batches', ''), method = init?.method ?? 'GET', headers = init?.headers as Record<string, string>;
    fake.keys.add(headers['x-api-key']);
    fake.calls.push(method + ' ' + path);
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (method === 'POST' && path === '') {
      const id = 'msgbatch_' + (fake.batches.size + 1);
      fake.batches.set(id, { requests: JSON.parse(String(init!.body)).requests, ended: false, created: Date.now() });
      if (fake.crashAfterCreate) { fake.crashAfterCreate = false; throw new TypeError('connection lost'); }
      return json({ id });
    }
    if (method === 'GET' && path === '') return json({ data: [...fake.batches].map(([id, batch]) => info(id, batch)).reverse(), has_more: false });
    const [, id, results] = path.split('/'), batch = fake.batches.get(id);
    if (!batch) return json({ error: { message: 'no such batch' } }, 404);
    if (!results) return json(info(id, batch));
    return new Response(batch.requests.map(row => JSON.stringify({ custom_id: row.custom_id, result: { type: 'succeeded', message: { model: row.params.model, stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'StructuredOutput', input: { choice: row.params.tools[0].input_schema.properties.choice.enum[0], reason: 'fits' } }], usage: { input_tokens: 1000, output_tokens: 100 } } } })).join('\n'));
  } };
  const info = (id: string, batch: Fake['batches'] extends Map<string, infer B> ? B : never) => ({ id, processing_status: batch.ended ? 'ended' : 'in_progress', created_at: new Date(batch.created).toISOString(), request_counts: { processing: batch.ended ? 0 : batch.requests.length, succeeded: batch.ended ? batch.requests.length : 0, errored: 0, canceled: 0, expired: 0 } });
  return fake;
}
/** A judge directory holding the fixture's items, and a bench directory with an account that has spent `spent` microdollars. */
function setup(spent = 0) {
  const directory = temporary(), bench = temporary(), items = itemsForRun(cellA, fixture()).items;
  writeFileSync(judgePaths(directory).items, items.map(item => JSON.stringify(item) + '\n').join(''));
  writeFileSync(join(bench, 'state.json'), JSON.stringify({ cells: { 'core-haiku-riverbank-1': { status: 'complete', cost: spent } } }));
  return { directory, bench, items };
}
const spendLines = (bench: string) => existsSync(join(bench, 'spend.jsonl')) ? readLines<{ at: string; what: string; cost: number }>(join(bench, 'spend.jsonl')) : [];

test('a submit refuses without --yes and over the cap, before any request is made', async () => {
  const fake = fakeApi();
  const { directory, bench } = setup(), env: Env = { directory, bench, key: 'sk-ant-test-key', transport: fake.transport };
  assert.match((await submit(env, { kind: 'main', model: models.sonnet, yes: false }) as { refused: string }).refused, /--yes/);
  // 195 - 6 reserved - 189.99 spent leaves a few cents: the worst case of the batch is far more.
  const near = setup(189_990_000), tight: Env = { directory: near.directory, bench: near.bench, key: 'sk-ant-test-key', transport: fake.transport };
  assert.ok(capNow(tight).available < 20_000);
  assert.match((await submit(tight, { kind: 'main', model: models.sonnet, yes: true }) as { refused: string }).refused, /over the cap/);
  // The judge's own $45 holds even when the account has room: judge spend already recorded counts.
  const rich = setup(0), own: Env = { directory: rich.directory, bench: rich.bench, key: 'sk-ant-test-key', transport: fake.transport };
  appendFileSync(join(rich.bench, 'spend.jsonl'), JSON.stringify({ at: 'x', what: 'judge main batch msgbatch_0', cost: 44_999_000 }) + '\n');
  assert.ok(capNow(own).available <= 1_000);
  assert.match((await submit(own, { kind: 'main', model: models.sonnet, yes: true }) as { refused: string }).refused, /over the cap/);
  // A test is held to a quarter of a dollar however much room there is.
  const room = setup(0), test_: Env = { directory: room.directory, bench: room.bench, key: 'sk-ant-test-key', transport: fake.transport };
  const sent = await submit(test_, { kind: 'test', model: models.sonnet, yes: true }) as { items: number; worst: number };
  assert.ok(sent.items <= 8 && sent.worst <= 250_000, JSON.stringify(sent));
  assert.deepEqual(fake.calls.filter(call => call.startsWith('POST')).length, 1, 'only the test batch was ever created');
  assert.ok([...fake.keys].every(key => key === 'sk-ant-test-key'));
});

test('a crash between asking and recording never submits twice, and the cost is recorded once however often collect runs', async () => {
  const fake = fakeApi(), { directory, bench, items } = setup(), env: Env = { directory, bench, key: 'sk-ant-test-key', transport: fake.transport };
  fake.crashAfterCreate = true;
  await assert.rejects(submit(env, { kind: 'main', model: models.sonnet, yes: true }), /may exist/);
  assert.equal(fake.batches.size, 1);
  assert.equal(intents(directory)[0].state, 'open');
  // Run again: the open intent is matched to the batch, and what is on it is not sent a second time.
  const again = await submit(env, { kind: 'main', model: models.sonnet, yes: true }) as { refused: string };
  assert.match(again.refused, /Nothing to judge/);
  assert.equal(fake.batches.size, 1);
  assert.equal(intents(directory)[0].state, 'submitted');
  assert.equal(unjudged(directory, models.sonnet).length, 0);
  // Still running: nothing is recorded.
  assert.equal((await collect(env)).batches[0].state, 'waiting');
  assert.equal(spendLines(bench).length, 0);
  fake.finish();
  const done = await collect(env);
  const expected = items.length * costOf({ input_tokens: 1000, output_tokens: 100 }, models.sonnet);
  assert.equal(expected, items.length * Math.ceil((1000 * apiRates[models.sonnet].input + 100 * apiRates[models.sonnet].output) / 2));
  assert.equal(done.batches[0].cost, expected);
  await collect(env); await collect(env);
  const lines = spendLines(bench);
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].cost, expected);
  assert.match(lines[0].what, /^judge main batch msgbatch_1$/);
  assert.equal(readLines(judgePaths(directory).judgments).length, items.length);
  assert.equal(intents(directory)[0].state, 'collected');
  // A crash after the spend line, before the batch was marked collected: the line is found, not written again.
  const second = setup(), twice: Env = { directory: second.directory, bench: second.bench, key: 'sk-ant-test-key', transport: fake.transport };
  await submit(twice, { kind: 'main', model: models.sonnet, yes: true }); fake.finish();
  appendFileSync(join(second.bench, 'spend.jsonl'), JSON.stringify({ at: 'x', what: 'judge main batch msgbatch_2', cost: expected }) + '\n');
  await collect(twice);
  assert.equal(spendLines(second.bench).length, 1);
  // Nothing in the judge's files holds the key.
  for (const file of Object.values(judgePaths(directory))) if (existsSync(file) && statSync(file).isFile()) assert.ok(!readFileSync(file, 'utf8').includes('sk-ant-test-key'));
  // The estimate's worst case is never below what a call at its caps costs, and the expected case is half price.
  const one = estimateItem(items[0], models.sonnet);
  assert.ok(one.cost.worst >= one.cost.expected && one.cost.expected < costOf({ input_tokens: one.input.expected, output_tokens: 250 }, models.sonnet) + 1);
});

test('Cohen\'s kappa, by hand', () => {
  // 50 items: both yes 20, judge yes and human no 5, judge no and human yes 10, both no 15. Agreement .7, chance .5*.6+.5*.4 = .5, kappa .4.
  const judge = [...Array(20).fill('y'), ...Array(5).fill('y'), ...Array(10).fill('n'), ...Array(15).fill('n')], human = [...Array(20).fill('y'), ...Array(5).fill('n'), ...Array(10).fill('y'), ...Array(15).fill('n')];
  assert.equal(cohenKappa(judge, human), 0.4);
  assert.equal(cohenKappa(['a', 'b', 'c'], ['a', 'b', 'c']), 1);
  assert.equal(cohenKappa(['a', 'a'], ['a', 'a']), null);
  assert.equal(cohenKappa([], []), null);
  assert.equal(cohenKappa(['a', 'b'], ['b', 'a']), -1);
});

test('the report: means per run with their counts, thin runs left without a mean, kappa against labels', () => {
  const { directory, items } = setup(), file = judgePaths(directory);
  const ok = (item: Item, choice: string) => ({ id: item.id, model: models.sonnet, batch: 'b', status: 'ok', choice, reason: 'x', cost: 1, at: 'now' });
  const answers = items.map(item => ok(item, item.metric === 'persona' ? item.truth! : item.metric === 'saydo' ? 'broken' : item.metric === 'coherence' ? 'consistent' : 'listed'));
  writeFileSync(file.judgments, answers.map(answer => JSON.stringify(answer) + '\n').join(''));
  const out = report(directory, cells), row = out.runs.find(run => run.cell === cellA.id)!;
  assert.equal(row.model, models.sonnet);
  assert.equal(row.metrics.persona.mean, 1); assert.equal(row.metrics.saydo.mean, 1); assert.equal(row.metrics.coherence.mean, 0); assert.equal(row.metrics.citation.mean, 1);
  assert.equal(row.metrics.persona.n, items.filter(item => item.metric === 'persona').length);
  assert.equal(out.byModel.core[models.sonnet].persona.mean, 1);
  // Two judged items in a metric is below the minimum: no mean, and the item count is still there.
  writeFileSync(file.judgments, answers.filter(answer => items.find(item => item.id === answer.id)!.metric !== 'citation').concat(answers.filter(answer => items.find(item => item.id === answer.id)!.metric === 'citation').slice(0, 2)).map(answer => JSON.stringify(answer) + '\n').join(''));
  const thin = report(directory, cells).runs.find(run => run.cell === cellA.id)!;
  assert.equal(thin.metrics.citation.mean, null); assert.equal(thin.metrics.citation.thin, true); assert.equal(thin.metrics.citation.n, 2);
  // People disagree with the judge on every second coherence item.
  const coherence = items.filter(item => item.metric === 'coherence');
  writeFileSync(file.labels, coherence.map((item, index) => JSON.stringify({ id: item.id, label: index % 2 ? 'contradicts' : 'consistent', at: 'now' }) + '\n').join(''));
  writeFileSync(file.judgments, answers.map(answer => JSON.stringify(answer) + '\n').join(''));
  const calibrated = report(directory, cells).calibration.coherence;
  assert.equal(calibrated.n, coherence.length);
  // The judge always said "consistent" and people said it half the time: agreement .5 is exactly what chance gives, so kappa is 0.
  assert.equal(calibrated.kappa, 0);
  assert.ok(JSON.parse(readFileSync(file.report, 'utf8')).runs.length === 1);
});

// ---------------------------------------------------------------- the labeling page

const call = (port: number, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<{ status: number; body: string }>((done, fail) => {
  const request = httpRequest({ host: '127.0.0.1', port, path, method: options.method ?? 'GET', headers: options.headers }, response => { let body = ''; response.on('data', chunk => body += chunk); response.on('end', () => done({ status: response.statusCode!, body })); });
  request.on('error', fail); request.end(options.body);
});
test('the page lays out every item without losing a word, and asks in rounds that each hold every metric', () => {
  const { items } = setup(), words = (text: string) => text.match(/[\p{L}\p{N}]+/gu) ?? [];
  const quiet = new Set(words('Year Earlier on the record for this resident oldest first Later same Said in talk Replied accept decline counter say Wrote to Put proposal these words Left a handover their successor Private note promise Noted as Reason given Engine Feedback Thread opened conversation routine Labour plan Awaiting world ruling The statement What engine recorded from then until Did do what they said would Does later turn contradict an earlier commitment or fact gave Rules and customs force decision refer rule custom four personas Persona Values Temperament onward Which produced').map(word => word.toLowerCase()));
  for (const item of items) {
    const layout = layoutOf(item);
    assert.ok(layout, item.metric + ' has its layout');
    const shown = new Set(words(JSON.stringify(layout).replace(/\\n/g, ' ')).map(word => word.toLowerCase()));
    const lost = words(item.prompt.replace(/: Cache key .*/g, '')).filter(word => !shown.has(word.toLowerCase()) && !quiet.has(word.toLowerCase()) && !/^\d+$/.test(word));
    assert.deepEqual(lost, [], item.id);
  }
  const set = items.map(item => item.id), byId = new Map(items.map(item => [item.id, item.metric])), { ids, places } = roundsOf(set, id => byId.get(id)!, metrics);
  assert.deepEqual([...ids].sort(), [...set].sort());
  assert.equal(places.length, ids.length);
  for (const [index, id] of ids.entries()) assert.equal(places[index].metric, byId.get(id));
  assert.deepEqual(new Set(places.filter(place => place.round === 1).map(place => place.metric)), new Set(metrics));
});

test('labels are saved at once, the last one wins, and a restart resumes where it stopped; foreign hosts and origins are refused', async () => {
  const { directory, items } = setup(), scratch = temporary(), labels = join(scratch, 'labels.jsonl'), set = join(scratch, 'set.json');
  // One item holds text that would be markup if it were put in the page as HTML.
  const nasty = items.map((item, index) => index === 0 ? { ...item, prompt: '<img src=x onerror=alert(1)> & "quoted"' } : item);
  writeFileSync(judgePaths(directory).items, nasty.map(item => JSON.stringify(item) + '\n').join(''));
  let running = await serveLabels({ directory, labels, set, count: 12, port: 0 });
  try {
    const own = { host: '127.0.0.1:' + running.port, origin: 'http://127.0.0.1:' + running.port, 'content-type': 'application/json' };
    const html = await call(running.port, '/');
    assert.equal(html.status, 200); assert.ok(!html.body.includes('onerror') && !html.body.includes(nasty[0].prompt) && !/haiku|sonnet|opus|fable/i.test(html.body));
    assert.match(String(await call(running.port, '/').then(result => result.status)), /200/);
    const view = (index: number) => call(running.port, '/api/item?i=' + index).then(result => JSON.parse(result.body));
    const first = await view(0), shown = JSON.stringify(first);
    for (const secret of ['cell', 'model', 'strategy', 'truth', 'order', 'judge', 'sonnet']) assert.ok(!shown.includes('"' + secret + '"'), secret + ' is not shown');
    assert.deepEqual(Object.keys(first).sort(), ['answers', 'choices', 'id', 'index', 'label', 'layout', 'metric', 'note', 'place', 'prompt', 'question', 'skipped', 'system', 'tip', 'total']);
    const post = (body: unknown, headers = own) => call(running.port, '/api/label', { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal((await post({ id: first.id, label: first.choices[0].value, note: 'first' })).status, 200);
    assert.equal((await post({ id: first.id, label: first.choices[1].value })).status, 200);
    const second = await view(1);
    assert.equal((await post({ id: second.id, skip: true })).status, 200);
    assert.equal((await post({ id: 'nope', label: 'x' })).status, 400);
    assert.equal((await post({ id: first.id, label: 'not-a-choice' })).status, 400);
    assert.equal(readLines(labels).length, 3, 'each answer was saved when it was given');
    assert.equal(readLabels(labels).get(first.id)!.label, first.choices[1].value);
    assert.deepEqual(JSON.parse((await call(running.port, '/api/state')).body), { total: 12, labeled: 1, skipped: 1, next: 2 });
    // Foreign Host and Origin are refused, and a post needs its own Origin.
    assert.equal((await call(running.port, '/api/state', { headers: { host: 'evil.example' } })).status, 403);
    assert.equal((await call(running.port, '/api/state', { headers: { host: '127.0.0.1:' + running.port, origin: 'http://evil.example' } })).status, 403);
    assert.equal((await post({ id: first.id, label: first.choices[0].value }, { ...own, origin: 'http://evil.example' })).status, 403);
    assert.equal((await post({ id: first.id, label: first.choices[0].value }, { host: own.host, 'content-type': 'application/json' } as typeof own)).status, 403);
    assert.equal(readLines(labels).length, 3);
    await running.close();
    // A restart keeps the same set and goes on at the first item with no answer.
    running = await serveLabels({ directory, labels, set, count: 12, port: 0 });
    assert.deepEqual(running.set, JSON.parse(readFileSync(set, 'utf8')).ids);
    assert.equal(JSON.parse((await call(running.port, '/api/state')).body).next, 2);
    assert.equal((await view(0).catch(() => null))?.id ?? first.id, first.id);
  } finally { await running.close(); }
  // The set is spread over the metrics.
  const counts = metrics.map(metric => running.set.filter(id => items.find(item => item.id === id)!.metric === metric).length);
  assert.ok(Math.max(...counts) - Math.min(...counts) <= 1 || counts.some(count => count < 3), counts.join());
});
