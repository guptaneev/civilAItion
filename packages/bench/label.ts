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
import { labelPage } from './label-page.ts';
import { asked, layoutOf, roundsOf } from './label-view.ts';
import type { Layout, Place } from './label-view.ts';
import { sourceV2 } from './label-v2.ts';

// The labeling page: a small local page where a person answers the judge's questions, one at a time, to check the judge
// (docs/bench-judge.md). It lays out the text the judge gets so that it can be read (label-view.ts), with the exact text one click
// away, and never shows the judge's answer, the model or the run. Each label is saved at once to labels.jsonl; the last line for an item wins. It listens on 127.0.0.1 only
// and refuses any other Host or Origin, so a web page cannot reach it.
//   node packages/bench/label.ts --v2 [--port 4477] [--dir .data/bench-judge-v2] [--labels file]     the second round, a set frozen by judge-v2.ts
//   node packages/bench/label.ts [--port 4477] [--count 150] [--dir .data/bench-judge] [--labels file] [--set file]     the first round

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

export type View = { index: number; total: number; id: string; metric: Metric; system: string; prompt: string; choices: Item['choices']; label: string | null; skipped: boolean; note: string; layout: Layout | null; place: Place; question: string; tip: string; answers: Record<string, [string, string]> };
export type LabelServer = { server: Server; port: number; close: () => Promise<void>; set: string[] };
/** One showing on the page: all of it goes to the browser, so nothing here may say whose run it was or that it was shown before. */
export type Shown = Pick<View, 'metric' | 'system' | 'prompt' | 'choices' | 'layout' | 'question' | 'tip' | 'answers'>;
export type LabelSource = { ids: string[]; shown: Map<string, Shown>; order: readonly Metric[]; labels: string };
export type LabelOptions = { v2?: boolean; directory?: string; labels?: string; set?: string; count?: number; port?: number };

/** The labels as they stand: the last line for each item. */
export const readLabels = (file: string) => { const out = new Map<string, Label>(); for (const line of readLines<Label>(file)) out.set(line.id, line); return out; };

/** The first round: its set is made here, the first time the page is started. */
function sourceV1(options: LabelOptions): LabelSource {
  const files = judgePaths(resolve(options.directory ?? fileURLToPath(new URL('../../.data/bench-judge', import.meta.url)))), setFile = options.set ?? files.labelSet, items = readLines<Item>(files.items);
  if (!items.length) throw new Error('No items yet: run `node packages/bench/judge.ts sample` first.');
  const saved = readJson<{ ids: string[] }>(setFile)?.ids ?? [], ids = labelSet(items, saved, options.count ?? defaultCount);
  if (ids.length !== saved.length) writeJson(setFile, { version: 1, ids });
  return { ids, shown: new Map(items.map(item => [item.id, { metric: item.metric, system: item.system, prompt: item.prompt, choices: item.choices, layout: layoutOf(item), ...asked[item.metric] }])), order: ['saydo', 'coherence', 'citation', 'persona'], labels: files.labels };
}

export async function serveLabels(options: LabelOptions = {}): Promise<LabelServer> {
  const source = options.v2 ? sourceV2(resolve(options.directory ?? fileURLToPath(new URL('../../.data/bench-judge-v2', import.meta.url)))) : sourceV1(options), labelsFile = options.labels ?? source.labels, chosen = source.ids, byId = source.shown;
  const { ids: set, places } = roundsOf(chosen, id => byId.get(id)!.metric, source.order);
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
      if (request.method === 'GET' && url.pathname === '/') { const nonce = randomBytes(16).toString('base64'); return send(response, 200, labelPage(nonce), 'text/html', nonce); }
      const labels = readLabels(labelsFile);
      if (request.method === 'GET' && url.pathname === '/api/state') {
        const own = set.map(id => labels.get(id)), next = set.findIndex(id => !labels.has(id));
        return json(response, 200, { total: set.length, labeled: own.filter(label => label?.label).length, skipped: own.filter(label => label && !label.label).length, next: next < 0 ? Math.max(0, set.length - 1) : next });
      }
      if (request.method === 'GET' && url.pathname === '/api/item') {
        const index = Number(url.searchParams.get('i')), id = set[index], item = id ? byId.get(id) : undefined;
        if (!item || !Number.isInteger(index)) return json(response, 404, { error: 'no such item' });
        const label = labels.get(id);
        const view: View = { index, total: set.length, id, ...item, label: label?.label ?? null, skipped: !!label?.skipped && !label.label, note: label?.note ?? '', place: places[index] };
        return json(response, 200, view);
      }
      if (request.method === 'POST' && url.pathname === '/api/label') {
        if (origin === undefined || !/^application\/json/.test(request.headers['content-type'] ?? '')) return json(response, 403, { error: 'a same-origin JSON post is needed' });
        const input = JSON.parse(await body(request)) as { id?: unknown; label?: unknown; skip?: unknown; note?: unknown };
        const item = typeof input.id === 'string' ? byId.get(input.id) : undefined;
        if (!item || !set.includes(input.id as string)) return json(response, 400, { error: 'not an item of this set' });
        const note = typeof input.note === 'string' ? input.note.slice(0, 1000) : '';
        if (input.skip === true) appendFileSync(labelsFile, JSON.stringify({ id: input.id as string, skipped: true, ...(note ? { note } : {}), at: new Date().toISOString() } satisfies Label) + '\n');
        else if (typeof input.label === 'string' && item.choices.some(choice => choice.value === input.label)) appendFileSync(labelsFile, JSON.stringify({ id: input.id as string, label: input.label, ...(note ? { note } : {}), at: new Date().toISOString() } satisfies Label) + '\n');
        else return json(response, 400, { error: 'not one of the choices' });
        return json(response, 200, { ok: true });
      }
      return json(response, 404, { error: 'not found' });
    } catch (error) { return json(response, 400, { error: error instanceof Error && /Unexpected|JSON|large/.test(error.message) ? 'bad request' : 'error' }); }
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(options.port ?? defaultPort, '127.0.0.1', () => done()); });
  port = (server.address() as AddressInfo).port;
  return { server, port, set: chosen, close: () => new Promise<void>(done => { server.close(() => done()); server.closeAllConnections(); }) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { v2: { type: 'boolean' }, port: { type: 'string' }, count: { type: 'string' }, dir: { type: 'string' }, labels: { type: 'string' }, set: { type: 'string' } } });
  const running = await serveLabels({ v2: values.v2, port: values.port ? Number(values.port) : undefined, count: values.count ? Number(values.count) : undefined, directory: values.dir, labels: values.labels, set: values.set }).catch(error => { console.error(error instanceof Error ? error.message : String(error)); process.exit(1); });
  console.log('Labelling ' + running.set.length + ' items at http://127.0.0.1:' + running.port + '/ (Ctrl-C to stop). Labels go to ' + (values.labels ?? judgePaths(values.dir ?? (values.v2 ? '.data/bench-judge-v2' : '.data/bench-judge')).labels) + '.');
}
