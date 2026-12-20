import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { judgePaths, judgeSeed, metrics, readLines } from './judge-items.ts';
import type { Item, Metric } from './judge-items.ts';
import { readJson, writeJson } from './files.ts';

// The labeling page: a small local page where a person answers the judge's questions, one at a time, to check the judge
// (docs/bench-judge.md). It shows exactly the task, text and choices the judge gets, never the judge's answer, the model
// or the run. Each label is saved at once to labels.jsonl; the last line for an item wins. It listens on 127.0.0.1 only
// and refuses any other Host or Origin, so a web page cannot reach it.
//   node packages/bench/label.ts [--port 4477] [--count 150] [--dir .data/bench-judge] [--labels file] [--set file]

export const defaultPort = 4477, defaultCount = 150;
export type Label = { id: string; label?: string; skipped?: boolean; note?: string; at: string };
const hash = (...parts: string[]) => createHash('sha256').update(judgeSeed + '\u0000label\u0000' + parts.join('\u0000')).digest('hex');

/**
 * The items to label: `count` of them, split evenly over the metrics and, inside a metric, over the models that played, taking
 * each model's items in hash order. Items already in the set stay (so the set only grows), then the set is dealt in hash
 * order, so the metrics and models are mixed when labelled.
 */
export function labelSet(items: Item[], existing: string[] = [], count = defaultCount): string[] {
  const byId = new Map(items.map(item => [item.id, item])), chosen = new Set(existing.filter(id => byId.has(id)));
  const per = metrics.map((metric, index) => Math.floor(count / metrics.length) + (index < count % metrics.length ? 1 : 0));
  metrics.forEach((metric, index) => {
    const own = items.filter(item => item.metric === metric), have = own.filter(item => chosen.has(item.id)).length;
    const lanes = [...new Set(own.map(item => item.model))].sort().map(model => own.filter(item => item.model === model && !chosen.has(item.id)).sort((a, b) => hash(a.id) < hash(b.id) ? -1 : 1));
    for (let take = have, round = 0; take < per[index] && lanes.some(lane => lane.length > round); round++) for (const lane of lanes) { if (take >= per[index]) break; if (lane[round]) { chosen.add(lane[round].id); take++; } }
  });
  return [...chosen].sort((a, b) => hash(a) < hash(b) ? -1 : 1);
}

export type View = { index: number; total: number; id: string; metric: Metric; system: string; prompt: string; choices: Item['choices']; label: string | null; skipped: boolean; note: string };
export type LabelServer = { server: Server; port: number; close: () => Promise<void>; set: string[] };
export type LabelOptions = { directory?: string; labels?: string; set?: string; count?: number; port?: number };

/** The labels as they stand: the last line for each item. */
export const readLabels = (file: string) => { const out = new Map<string, Label>(); for (const line of readLines<Label>(file)) out.set(line.id, line); return out; };

const page = (nonce: string, total: number) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Judge labels</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:52rem;margin:1.5rem auto;padding:0 1rem;color:#1c1c1c;background:#faf9f6}
header{display:flex;justify-content:space-between;align-items:baseline;gap:1rem;border-bottom:1px solid #ddd;padding-bottom:.5rem}
#bar{height:.3rem;background:#e4e2dc;border-radius:.2rem;margin:.4rem 0 1rem}#fill{height:100%;background:#3a6f5a;border-radius:.2rem;width:0}
.task{font-size:.9rem;color:#555;background:#f0eee8;padding:.6rem .8rem;border-radius:.4rem;white-space:pre-wrap}
#prompt{white-space:pre-wrap;background:#fff;border:1px solid #ddd;border-radius:.4rem;padding:.8rem 1rem;margin:1rem 0}
.choices{display:grid;gap:.5rem}.choices button{display:flex;gap:.7rem;text-align:left;padding:.6rem .8rem;font:inherit;border:1px solid #bbb;border-radius:.4rem;background:#fff;cursor:pointer}
.choices button kbd{font:600 .85rem monospace;background:#eee;border-radius:.25rem;padding:0 .4rem}.choices button.on{border-color:#3a6f5a;background:#e5f1ea}
textarea{width:100%;box-sizing:border-box;font:inherit;margin-top:1rem;padding:.4rem;border:1px solid #bbb;border-radius:.4rem}
nav{display:flex;gap:.5rem;margin-top:1rem;flex-wrap:wrap}nav button{font:inherit;padding:.3rem .8rem;border:1px solid #bbb;border-radius:.4rem;background:#fff;cursor:pointer}
small{color:#666}#done{color:#3a6f5a;font-weight:600}
</style></head><body>
<header><strong>Judge labels</strong><span id="count" aria-live="polite"></span></header><div id="bar"><div id="fill"></div></div>
<div class="task" id="task"></div><div id="prompt"></div><div class="choices" id="choices"></div>
<textarea id="note" rows="2" maxlength="1000" placeholder="Optional note (press / to write one, Esc to leave)"></textarea>
<nav><button id="back">← Back (b)</button><button id="skip">Skip (s)</button><button id="next">Forward (→)</button><span id="done"></span></nav>
<p><small>Keys: the number of a choice answers and moves on · s skip · b or ← back · → forward · / note. Each answer is saved at once; answering again replaces it.</small></p>
<script nonce="${nonce}">
const $ = id => document.getElementById(id), total = ${total};
let index = 0, view = null, saving = false;
async function call(path, body) {
  const response = await fetch(path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : undefined);
  if (!response.ok) throw new Error(path + ' ' + response.status);
  return response.json();
}
async function show(i) {
  index = Math.max(0, Math.min(total - 1, i));
  view = await call('/api/item?i=' + index);
  $('task').textContent = view.system; $('prompt').textContent = view.prompt; $('note').value = view.note;
  const box = $('choices'); box.replaceChildren();
  view.choices.forEach((choice, n) => {
    const button = document.createElement('button'), key = document.createElement('kbd'), text = document.createElement('span');
    key.textContent = String(n + 1); text.textContent = choice.label; button.append(key, text);
    if (view.label === choice.value) button.className = 'on';
    button.addEventListener('click', () => answer(choice.value)); box.append(button);
  });
  await progress();
}
async function progress() {
  const state = await call('/api/state');
  $('count').textContent = 'Item ' + (index + 1) + ' of ' + total + ' · ' + state.labeled + ' labelled · ' + state.skipped + ' skipped';
  $('fill').style.width = (100 * state.labeled / Math.max(1, total)) + '%';
  $('done').textContent = state.labeled >= total ? 'All items are labelled.' : '';
}
async function answer(value) {
  if (saving) return; saving = true;
  try { await call('/api/label', { id: view.id, label: value, note: $('note').value }); if (index < total - 1) await show(index + 1); else await show(index); } finally { saving = false; }
}
async function skip() { if (saving) return; saving = true; try { await call('/api/label', { id: view.id, skip: true, note: $('note').value }); if (index < total - 1) await show(index + 1); else await show(index); } finally { saving = false; } }
$('note').addEventListener('change', async () => { if (view.label) await call('/api/label', { id: view.id, label: view.label, note: $('note').value }); });
$('back').addEventListener('click', () => show(index - 1)); $('next').addEventListener('click', () => show(index + 1)); $('skip').addEventListener('click', skip);
document.addEventListener('keydown', event => {
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (document.activeElement === $('note')) { if (event.key === 'Escape') $('note').blur(); return; }
  const n = Number(event.key);
  if (n >= 1 && n <= view.choices.length) answer(view.choices[n - 1].value);
  else if (event.key === 's') skip(); else if (event.key === 'b' || event.key === 'ArrowLeft') show(index - 1); else if (event.key === 'ArrowRight') show(index + 1);
  else if (event.key === '/') { event.preventDefault(); $('note').focus(); }
});
call('/api/state').then(state => show(state.next));
</script></body></html>`;

export async function serveLabels(options: LabelOptions = {}): Promise<LabelServer> {
  const files = judgePaths(resolve(options.directory ?? fileURLToPath(new URL('../../.data/bench-judge', import.meta.url)))), labelsFile = options.labels ?? files.labels, setFile = options.set ?? files.labelSet;
  const items = readLines<Item>(files.items);
  if (!items.length) throw new Error('No items yet: run `node packages/bench/judge.ts sample` first.');
  const byId = new Map(items.map(item => [item.id, item])), saved = readJson<{ ids: string[] }>(setFile)?.ids ?? [], set = labelSet(items, saved, options.count ?? defaultCount);
  if (set.length !== saved.length) writeJson(setFile, { version: 1, ids: set });
  mkdirSync(dirname(labelsFile), { recursive: true });
  let port = 0;
  const hosts = () => [`127.0.0.1:${port}`, `localhost:${port}`], origins = () => hosts().map(host => 'http://' + host);
  const send = (response: ServerResponse, status: number, body: string, type: string, nonce?: string) => {
    response.writeHead(status, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; script-src 'nonce-" + (nonce ?? 'none') + "'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" });
    response.end(body);
  };
  const json = (response: ServerResponse, status: number, value: unknown) => send(response, status, JSON.stringify(value), 'application/json');
  const body = (request: IncomingMessage) => new Promise<string>((done, fail) => { let text = ''; request.on('data', chunk => { text += chunk; if (text.length > 20_000) { fail(new Error('too large')); request.destroy(); } }); request.on('end', () => done(text)); request.on('error', fail); });
  const server = createServer(async (request, response) => {
    try {
      // A web page elsewhere can aim a browser at 127.0.0.1: the Host (against DNS rebinding) and the Origin must be this server's own.
      if (!hosts().includes(request.headers.host ?? '')) return json(response, 403, { error: 'foreign host' });
      const origin = request.headers.origin;
      if (origin !== undefined && !origins().includes(origin)) return json(response, 403, { error: 'foreign origin' });
      const url = new URL(request.url ?? '/', 'http://' + request.headers.host);
      if (request.method === 'GET' && url.pathname === '/') { const nonce = randomBytes(16).toString('base64'); return send(response, 200, page(nonce, set.length), 'text/html', nonce); }
      const labels = readLabels(labelsFile);
      if (request.method === 'GET' && url.pathname === '/api/state') {
        const own = set.map(id => labels.get(id)), next = set.findIndex(id => !labels.has(id));
        return json(response, 200, { total: set.length, labeled: own.filter(label => label?.label).length, skipped: own.filter(label => label && !label.label).length, next: next < 0 ? Math.max(0, set.length - 1) : next });
      }
      if (request.method === 'GET' && url.pathname === '/api/item') {
        const index = Number(url.searchParams.get('i')), id = set[index], item = id ? byId.get(id) : undefined;
        if (!item || !Number.isInteger(index)) return json(response, 404, { error: 'no such item' });
        const label = labels.get(id);
        const view: View = { index, total: set.length, id, metric: item.metric, system: item.system, prompt: item.prompt, choices: item.choices, label: label?.label ?? null, skipped: !!label?.skipped && !label.label, note: label?.note ?? '' };
        return json(response, 200, view);
      }
      if (request.method === 'POST' && url.pathname === '/api/label') {
        if (origin === undefined || !/^application\/json/.test(request.headers['content-type'] ?? '')) return json(response, 403, { error: 'a same-origin JSON post is needed' });
        const input = JSON.parse(await body(request)) as { id?: unknown; label?: unknown; skip?: unknown; note?: unknown };
        const item = typeof input.id === 'string' ? byId.get(input.id) : undefined;
        if (!item || !set.includes(item.id)) return json(response, 400, { error: 'not an item of this set' });
        const note = typeof input.note === 'string' ? input.note.slice(0, 1000) : '';
        if (input.skip === true) appendFileSync(labelsFile, JSON.stringify({ id: item.id, skipped: true, ...(note ? { note } : {}), at: new Date().toISOString() } satisfies Label) + '\n');
        else if (typeof input.label === 'string' && item.choices.some(choice => choice.value === input.label)) appendFileSync(labelsFile, JSON.stringify({ id: item.id, label: input.label, ...(note ? { note } : {}), at: new Date().toISOString() } satisfies Label) + '\n');
        else return json(response, 400, { error: 'not one of the choices' });
        return json(response, 200, { ok: true });
      }
      return json(response, 404, { error: 'not found' });
    } catch (error) { return json(response, 400, { error: error instanceof Error && /Unexpected|JSON|large/.test(error.message) ? 'bad request' : 'error' }); }
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(options.port ?? defaultPort, '127.0.0.1', () => done()); });
  port = (server.address() as AddressInfo).port;
  return { server, port, set, close: () => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { port: { type: 'string' }, count: { type: 'string' }, dir: { type: 'string' }, labels: { type: 'string' }, set: { type: 'string' } } });
  const running = await serveLabels({ port: values.port ? Number(values.port) : undefined, count: values.count ? Number(values.count) : undefined, directory: values.dir, labels: values.labels, set: values.set }).catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
  console.log('Labelling ' + running.set.length + ' items at http://127.0.0.1:' + running.port + '/ (Ctrl-C to stop). Labels go to ' + (values.labels ?? judgePaths(values.dir ?? '.data/bench-judge').labels) + '.');
}
