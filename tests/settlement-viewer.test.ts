import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { createElement as CreateElement } from 'react';
import type { renderToStaticMarkup as RenderToStaticMarkup } from 'react-dom/server';
import { settlementSetupSchema } from '../packages/contracts/settlement.ts';
import { createSettlementRun, settlementFounders, settlementPlace, settlementPlaces, settlementThread } from '../apps/viewer/api.ts';
import type { FounderEditor as FounderEditorType } from '../apps/viewer/FounderEditor.tsx';
import type { PlaceHistoryView as PlaceHistoryViewType, PlaceList as PlaceListType, ThreadView as ThreadViewType } from '../apps/viewer/PlaceHistory.tsx';
import { buildSettlementSetup, checkSettlementSetup, draftFrom, oddsLabel, setRelationship, whenLabel } from '../apps/viewer/settlement.ts';
import { buildThread, fakeSettlementApi, founders, places, storeDetail } from './fixtures/settlement-api.ts';

// The settlement-v1 routes are not built yet, so these tests serve docs/settlement-v1-api.md payloads from a fake fetch.
const realFetch = globalThis.fetch;
let api: ReturnType<typeof fakeSettlementApi>;
const useFake = () => { api = fakeSettlementApi(); globalThis.fetch = api.fetch; };
after(() => { globalThis.fetch = realFetch; });

// The viewer components are .tsx, which node cannot strip, so bundle them once with esbuild and render to static markup.
type Views = {
  PlaceHistoryView: typeof PlaceHistoryViewType; ThreadView: typeof ThreadViewType; PlaceList: typeof PlaceListType; FounderEditor: typeof FounderEditorType;
  createElement: typeof CreateElement; renderToStaticMarkup: typeof RenderToStaticMarkup;
};
let views: Views;
const scratch = mkdtempSync(join(tmpdir(), 'civ-viewer-test-'));
before(async () => {
  const outfile = join(scratch, 'views.cjs');
  await build({
    stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts', contents: [
      "export { PlaceHistoryView, ThreadView, PlaceList } from './apps/viewer/PlaceHistory.tsx';",
      "export { FounderEditor } from './apps/viewer/FounderEditor.tsx';",
      "export { createElement } from 'react';", "export { renderToStaticMarkup } from 'react-dom/server';"].join('\n') },
    bundle: true, platform: 'node', format: 'cjs', outfile, jsx: 'automatic', logLevel: 'silent',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  views = createRequire(import.meta.url)(outfile);
});
after(() => rmSync(scratch, { recursive: true, force: true }));
const render = <P extends object>(component: (props: P) => React.ReactNode, props: P) =>
  views.renderToStaticMarkup(views.createElement(component as never, props as never));

test('api helpers hit the documented routes and URL-encode record ids', async () => {
  useFake();
  assert.deepEqual(await settlementFounders(), founders);
  assert.deepEqual(await settlementPlaces('run-1', { at: 42 }), places);
  await settlementPlaces('run-1', { year: 8 });
  await settlementPlaces('run-1');
  assert.deepEqual(await settlementPlace('run-1', 'place:3:1', 42), storeDetail);
  assert.deepEqual(await settlementThread('run-1', 'thread:1:1'), buildThread);
  assert.deepEqual(api.calls.map(call => call.url), [
    '/api/v1/settlement/founders', '/api/v1/saves/run-1/places?at=42', '/api/v1/saves/run-1/places?year=8', '/api/v1/saves/run-1/places',
    '/api/v1/saves/run-1/places/place%3A3%3A1?at=42', '/api/v1/saves/run-1/threads/thread%3A1%3A1',
  ]);
  await assert.rejects(settlementThread('run-1', 'thread:9:9'), /Not found/);
});

test('the founder editor draft builds a SettlementSetup the contract schema accepts', async () => {
  useFake();
  const draft = draftFrom(await settlementFounders());
  assert.equal(draft.founders.length, 4);
  assert.notEqual(draft.founders[0], founders[0], 'the draft must not share objects with the defaults');
  // Edits the way the editor makes them: padded text, blank rows, a new relationship, a removed one.
  const [ari, bryn, cato, dara] = draft.founders;
  draft.founders = [
    { ...setRelationship(setRelationship(ari, 'seat-4', -2, 'took the landing'), 'seat-3', 0), name: '  Ari ', values: ['fairness', '', ' thrift '],
      skills: [...ari.skills, { name: '  ', level: 1 }], household: { ...ari.household, members: [...ari.household.members, { name: '', age: 20 }] } },
    { ...bryn, age: 45, stocks: { ...bryn.stocks, stone: 4 } }, cato, { ...dara, temperament: ' gentle ' },
  ];
  draft.years = 50; draft.hazard = 'harsh';
  const setup = buildSettlementSetup(draft, 'scripted');
  assert.deepEqual(settlementSetupSchema.parse(setup), setup);
  assert.equal(setup.script, 'grain-store');
  assert.equal(setup.spendCap, undefined);
  assert.equal(setup.founders[0].name, 'Ari');
  assert.deepEqual(setup.founders[0].values, ['fairness', 'thrift']);
  assert.equal(setup.founders[0].skills.length, 2);
  assert.equal(setup.founders[0].household.members.length, 3);
  assert.deepEqual(setup.founders[0].relationships, [{ seat: 'seat-2', score: 2, note: 'old friend' }, { seat: 'seat-4', score: -2, note: 'took the landing' }]);
  assert.equal(setup.founders[3].temperament, 'gentle');
  assert.equal(setup.founders[1].stocks.stone, 4);
  assert.ok(checkSettlementSetup(setup).ok);

  const live = buildSettlementSetup({ ...draft, spendDollars: 8 }, 'live');
  assert.equal(live.spendCap, 8_000_000);
  assert.equal(live.script, undefined);
  assert.deepEqual(settlementSetupSchema.parse(live), live);

  const broken = buildSettlementSetup({ ...draft, founders: draft.founders.map((founder, index) => index === 2 ? { ...founder, name: ' ', age: 12 } : founder) }, 'scripted');
  const check = checkSettlementSetup(broken);
  assert.equal(check.ok, false);
  if (!check.ok) assert.ok(check.issues.some(issue => issue.startsWith('Founder 3 · name')) && check.issues.some(issue => issue.includes('age')), check.issues.join('\n'));

  // POST /saves carries the doc's body: the run fields, engine settlement-v1, and the setup.
  const run = await createSettlementRun({ label: 'Grain store', seed: 'river-042', mode: 'scripted', variant: 'riverbank', policy: 'selective', cap: 2000, settlement: setup });
  assert.equal(run.engine, 'settlement-v1');
  const post = api.calls.find(call => call.method === 'POST')!;
  const body = post.body as Record<string, unknown>;
  assert.match(String(body.commandId), /^[0-9a-f-]{36}$/);
  assert.equal(body.engine, 'settlement-v1');
  assert.deepEqual(settlementSetupSchema.parse(body.settlement), setup);
  assert.deepEqual(Object.keys(body).sort(), ['cap', 'commandId', 'engine', 'label', 'mode', 'policy', 'seed', 'settlement', 'variant']);
});

test('the founder editor renders all four seats and the current founder fields', async () => {
  const html = render(views.FounderEditor, { draft: draftFrom(founders), mode: 'scripted', change: () => {} });
  for (const name of ['Ari', 'Bryn', 'Cato', 'Dara']) assert.match(html, new RegExp('seat-\\d · ' + name));
  assert.match(html, /value="Ari&#x27;s household"/);
  assert.match(html, /value="building"/);
  assert.match(html, /Grain store/);
  assert.doesNotMatch(html, /Spend cap/);
  assert.match(render(views.FounderEditor, { draft: draftFrom(founders), mode: 'live', change: () => {} }), /Spend cap/);
});

test('place history flow: places, then a place history with odds and roll, then the thread that built it', async () => {
  useFake();
  const listed = await settlementPlaces('run-1', { at: 42 });
  const list = render(views.PlaceList, { places: listed.places, select: () => {} });
  assert.match(list, /Raised grain store/);
  assert.match(list, /Reed landing/);

  const store = listed.places.find(place => place.archetype === 'store')!;
  const detail = await settlementPlace('run-1', store.id, listed.revision);
  const html = render(views.PlaceHistoryView, { detail, openThread: () => {} });
  assert.match(html, /data-place="place:3:1"/);
  // Each line: year, text, odds and roll where present.
  assert.match(html, /Year 1 · season 3/);
  assert.match(html, /Built year 1 by Ari and Bryn/);
  assert.match(html, /62% success, rolled success/);
  assert.match(html, /roll 41/);
  assert.equal(html.match(/% success/g)?.length, 1, 'only the line with odds shows odds');
  assert.match(html, /Survived the spring flood/);
  assert.match(html, /Maintained years 1 to present by Bryn&#x27;s household/);
  assert.match(html, /Only owner households may draw grain/);
  // Lines link to their threads by topic, and the ranked list keeps significance order.
  assert.match(html, /data-thread="thread:1:1"[^>]*>.*build a raised grain store/i);
  assert.match(html, /data-thread="thread:4:2"[^>]*>.*who may draw from the store/i);
  const ranked = html.slice(html.indexOf('The discussions behind it'));
  assert.ok(ranked.indexOf('thread:1:1') < ranked.indexOf('thread:4:2'));

  const built = detail.history.find(line => line.kind === 'built')!;
  const thread = await settlementThread('run-1', built.threads[0], detail.revision);
  const view = render(views.ThreadView, { detail: thread });
  assert.match(view, /data-thread="thread:1:1"/);
  assert.match(view, /<strong>Ari<\/strong> <small>proposed<\/small>/);
  assert.match(view, /The low cache flooded/);
  assert.match(view, /<strong>Bryn<\/strong> <small>agreed<\/small>/);
  assert.match(view, /Build a raised grain store, with Ari and Bryn/);
  assert.match(view, /Version 1 · Year 0 · season 1/);
  assert.ok(api.calls.some(call => call.url === '/api/v1/saves/run-1/threads/thread%3A1%3A1?at=42'));
});

test('history labels follow the API doc format', () => {
  assert.equal(oddsLabel({ odds: { success: 62, partial: 28, failure: 10 }, rolled: 'success' }), '62% success, rolled success');
  assert.equal(oddsLabel({ odds: { success: 40, partial: 30, failure: 30 } }), '40% success');
  assert.equal(oddsLabel({}), null);
  assert.equal(whenLabel(8, 1), 'Year 8 · season 2');
});
