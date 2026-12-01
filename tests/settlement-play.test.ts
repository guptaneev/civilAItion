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
import { forkChangeSchema, momentKinds, pauseReasons, settlementSetupSchema } from '../packages/contracts/settlement.ts';
import type { PauseReason } from '../packages/contracts/settlement.ts';
import { forkSettlement, raiseSpendCap, settlementEras, settlementForkOptions, settlementMomentIndex, settlementMoments, settlementPeople, settlementPlaces, settlementScenarios } from '../apps/viewer/api.ts';
import type { EraSummaries as EraSummariesType } from '../apps/viewer/EraSummaries.tsx';
import type { FounderEditor as FounderEditorType } from '../apps/viewer/FounderEditor.tsx';
import type { ForkForm as ForkFormType } from '../apps/viewer/ForkPanel.tsx';
import type { MomentView as MomentViewType } from '../apps/viewer/MomentPlayer.tsx';
import type { PeopleView as PeopleViewType } from '../apps/viewer/PeoplePanel.tsx';
import type { PlaceHistoryView as PlaceHistoryViewType } from '../apps/viewer/PlaceHistory.tsx';
import type { ScenarioPicker as ScenarioPickerType } from '../apps/viewer/ScenarioPicker.tsx';
import type { DiffList as DiffListType } from '../apps/viewer/SettlementView.tsx';
import type { SpendCapControl as SpendCapControlType } from '../apps/viewer/SpendCap.tsx';
import type { YearSlider as YearSliderType } from '../apps/viewer/YearSlider.tsx';
import {
  baselineYear, familyTree, forkDraft, forkRequest, generationDiff, momentDuration, momentFrames, momentTemplate, momentTemplates, nextSpendCap, pinYear,
  raiseAndResume, sliderMarkers, sliderTicks, teachings, villagerLayout, weathering, yearView,
} from '../apps/viewer/play.ts';
import { buildSettlementSetup, defaultSpendCap, draftFrom } from '../apps/viewer/settlement.ts';
import { fakeSettlementApi, founders, places, storeDetail } from './fixtures/settlement-api.ts';
import { eras, forkOptions, momentIndex, moments, momentsByKind, people, placesYear0, placesYear25, scenarios } from './fixtures/settlement-play.ts';

// The phase 5 and 6 routes are not served yet, so a fake fetch serves the documented payloads. No live API calls.
const realFetch = globalThis.fetch;
let api: ReturnType<typeof fakeSettlementApi>;
const useFake = () => { api = fakeSettlementApi(); globalThis.fetch = api.fetch; };
after(() => { globalThis.fetch = realFetch; });

type Views = {
  YearSlider: typeof YearSliderType; PeopleView: typeof PeopleViewType; MomentView: typeof MomentViewType; EraSummaries: typeof EraSummariesType;
  ForkForm: typeof ForkFormType; capPauses: PauseReason[]; SpendCapControl: typeof SpendCapControlType; PlaceHistoryView: typeof PlaceHistoryViewType; DiffList: typeof DiffListType;
  FounderEditor: typeof FounderEditorType; ScenarioPicker: typeof ScenarioPickerType;
  createElement: typeof CreateElement; renderToStaticMarkup: typeof RenderToStaticMarkup;
};
let views: Views;
const scratch = mkdtempSync(join(tmpdir(), 'civ-play-test-'));
before(async () => {
  const outfile = join(scratch, 'views.cjs');
  await build({
    stdin: { resolveDir: fileURLToPath(new URL('..', import.meta.url)), loader: 'ts', contents: [
      "export { YearSlider } from './apps/viewer/YearSlider.tsx';", "export { PeopleView } from './apps/viewer/PeoplePanel.tsx';",
      "export { MomentView } from './apps/viewer/MomentPlayer.tsx';", "export { EraSummaries } from './apps/viewer/EraSummaries.tsx';",
      "export { ForkForm } from './apps/viewer/ForkPanel.tsx';", "export { SpendCapControl } from './apps/viewer/SpendCap.tsx';",
      "export { PlaceHistoryView } from './apps/viewer/PlaceHistory.tsx';", "export { DiffList, capPauses } from './apps/viewer/SettlementView.tsx';",
      "export { FounderEditor } from './apps/viewer/FounderEditor.tsx';", "export { ScenarioPicker } from './apps/viewer/ScenarioPicker.tsx';",
      "export { createElement } from 'react';", "export { renderToStaticMarkup } from 'react-dom/server';"].join('\n') },
    bundle: true, platform: 'node', format: 'cjs', outfile, jsx: 'automatic', logLevel: 'silent',
    // SettlementView lazy-loads the three.js map; the static render never reaches it.
    external: ['three', 'three/*'], define: { 'process.env.NODE_ENV': '"production"' },
  });
  views = createRequire(import.meta.url)(outfile);
});
after(() => rmSync(scratch, { recursive: true, force: true }));
const render = <P extends object>(component: (props: P) => React.ReactNode, props: P) =>
  views.renderToStaticMarkup(views.createElement(component as never, props as never));

test('phase 5 and 6 api helpers hit the documented routes', async () => {
  useFake();
  assert.deepEqual(await settlementPeople('run-1', { year: 50 }), people);
  await settlementPeople('run-1', { at: 310 });
  assert.deepEqual(await settlementEras('run-1', 610), eras);
  await settlementMoments('run-1', { year: 4 });
  assert.deepEqual(await settlementMoments('run-1', { record: 'place:3:1' }), moments);
  assert.deepEqual(await settlementMomentIndex('run-1', 610), momentIndex);
  assert.deepEqual(await settlementForkOptions('run-1', 40), forkOptions);
  assert.equal((await settlementScenarios())[0].id, 'starter-1');
  assert.deepEqual(api.calls.map(call => call.url), [
    '/api/v1/saves/run-1/people?year=50', '/api/v1/saves/run-1/people?at=310', '/api/v1/saves/run-1/eras?at=610',
    '/api/v1/saves/run-1/moments?year=4', '/api/v1/saves/run-1/moments?record=place%3A3%3A1', '/api/v1/saves/run-1/moments/index?at=610', '/api/v1/saves/run-1/fork-options?at=40',
    '/api/v1/settlement/scenarios',
  ]);
});

test('the year slider has era, generation and handover ticks and event markers, and switching years changes the query', async () => {
  const ticks = sliderTicks(100, people.people, people.seats);
  assert.deepEqual(ticks.filter(tick => tick.kind === 'era').map(tick => tick.year), [0, 25, 50, 75, 100]);
  assert.deepEqual(ticks.filter(tick => tick.kind === 'generation').map(tick => [tick.year, tick.label]), [[12, 'Generation 2'], [39, 'Generation 3']]);
  assert.deepEqual(ticks.filter(tick => tick.kind === 'handover').map(tick => tick.year), [47]);
  const markers = sliderMarkers(momentIndex.markers);
  assert.deepEqual(markers.map(marker => [marker.year, marker.id, marker.record, marker.template]), [[0, 'thread:1:1@1', 'thread:1:1', 'gathering'],
    [1, 'place:3:1@8', 'place:3:1', 'build'], [4, 'event:4:0:1@41', 'event:4:0:1', 'damage'], [47, 'seat-1@300', 'seat-1', 'succession']]);

  const html = render(views.YearSlider, { year: 25, max: 50, ticks, markers, following: false, change: () => {}, latest: () => {} });
  assert.match(html, /data-year="25"/);
  assert.match(html, /aria-label="Year"[^>]*max="50"[^>]*value="25"|value="25"[^>]*aria-label="Year"/);
  assert.match(html, /class="year-tick tick-era" data-year="50" style="left:100%"/);
  assert.match(html, /class="year-tick tick-generation" data-year="12" style="left:24%"/);
  assert.match(html, /data-moment="seat-1@300" data-record="seat-1" style="left:94%"/);
  assert.match(html, /jumped back/);
  assert.match(html, />Latest</);
  assert.doesNotMatch(render(views.YearSlider, { year: 50, max: 50, ticks, markers, following: true, change: () => {}, latest: () => {} }), />Latest</);

  // Slider state: following the head reads ?at=, a jumped-back year reads ?year=, and the head year follows again.
  assert.deepEqual(yearView(null, 50, 310), { year: 50, following: true, query: { at: 310 }, key: 'at:310' });
  assert.deepEqual(yearView(25, 50, 310), { year: 25, following: false, query: { year: 25 }, key: 'year:25@310' });
  assert.equal(pinYear(50, 50), null);
  assert.equal(pinYear(12, 50), 12);
  useFake();
  for (const pinned of [null, 25, 8]) await settlementPlaces('run-1', yearView(pinned, 50, 310).query);
  assert.deepEqual(api.calls.map(call => call.url), ['/api/v1/saves/run-1/places?at=310', '/api/v1/saves/run-1/places?year=25', '/api/v1/saves/run-1/places?year=8']);
});

test('the generation diff finds what is new, damaged and abandoned since the previous era', () => {
  assert.equal(baselineYear(50), 25);
  assert.equal(baselineYear(37), 25);
  assert.equal(baselineYear(25), 0);
  assert.equal(baselineYear(3), 0);
  const diff = generationDiff(placesYear0.places, placesYear25.places);
  assert.deepEqual(diff.map(entry => [entry.kind, entry.id]), [
    ['new', 'place:8:1'], ['new', 'place:3:1'],
    ['damaged', 'place:1:1'], ['damaged', 'place:5:2'], ['damaged', 'place:6:1'],
    ['abandoned', 'place:2:1'],
  ]);
  assert.equal(diff.find(entry => entry.id === 'place:3:1')!.detail, 'was building');
  assert.equal(diff.find(entry => entry.id === 'place:6:1')!.detail, 'condition 90% to 50%');
  assert.equal(diff.find(entry => entry.id === 'place:2:1')!.detail, 'no longer recorded');
  assert.ok(!diff.some(entry => entry.id === 'place:8:2'), 'a planned place is not new yet');
  // Abandoned in the list counts once; already abandoned before does not count again.
  const later = placesYear25.places.map(place => place.id === 'place:5:2' ? { ...place, status: 'abandoned' as const } : place);
  assert.deepEqual(generationDiff(placesYear25.places, later).map(entry => [entry.kind, entry.id]), [['abandoned', 'place:5:2']]);
  assert.deepEqual(generationDiff(later, later), []);
  const html = render(views.DiffList, { entries: diff, baseline: 0, open: () => {} });
  assert.match(html, /Since year 0: 2 new · 3 damaged · 1 abandoned/);
  assert.match(html, /data-diff="abandoned"><button[^>]*><strong>Low cache/);
});

test('the people panel shows the family tree, council, heirs and who taught whom at the year', () => {
  const tree = familyTree(people.people);
  assert.deepEqual(tree.map(node => node.person.id), ['bryn', 'ari']);
  assert.deepEqual(tree[1].partners.map(person => person.id), ['lin']);
  assert.deepEqual(tree[1].children.map(node => node.person.id), ['sef']);
  assert.deepEqual(tree[1].children[0].children.map(node => node.person.id), ['ona']);
  assert.deepEqual(teachings(people.people).map(item => item.teacherName + '>' + item.learnerName + ':' + item.skill), ['Ari>Sef:carpentry', 'Bryn>Ona:weaving']);

  const html = render(views.PeopleView, { data: people });
  assert.match(html, /3 living · 2 households · year 50/);
  assert.match(html, /data-seat="seat-1"><p><strong>(Council s|S)eat 1<\/strong> · Sef <small>since year 47 · named heir/);
  assert.match(html, /Heir: Ona/);
  assert.match(html, /held by Ari → Sef/);
  // The family is drawn as a tree (polish-tree): Lin beside Ari as a couple, Sef below them, Ona below Sef.
  assert.match(html, /data-person="ari" data-row="0"/);
  assert.match(html, /data-person="lin" data-row="0"/);
  assert.match(html, /data-person="sef" data-row="1"/);
  assert.match(html, /data-person="ona" data-row="2"/);
  assert.match(html, /class="ft-line ft-marriage"/);
  assert.equal(html.match(/data-person="lin"/g)?.length, 1, 'Lin is drawn once');
  assert.match(html, /aria-label="Ari, b\. -34 – d\. 47"/);
  assert.match(html, /aria-label="Sef, b\. 12 · age 38, speaks for the family"/);
  assert.match(html, /aria-label="Ona, [^"]*, next to speak for the family"/);
  assert.match(html, /<li style="top:\d+px">Founders<\/li><li style="top:\d+px">Their children<\/li><li style="top:\d+px">Grandchildren<\/li>/);
  assert.match(html, /Ari taught Sef carpentry/);
  assert.match(html, /Bryn taught Ona weaving/);
  assert.match(html, /short of food/);
  assert.match(html, /eldest adult of the household/);
});

test('each recorded moment kind picks a template, and the moment plays from its recorded data only', () => {
  const expected = { build: 'build', repair: 'repair', damage: 'damage', flood: 'damage', abandon: 'abandon', gathering: 'gathering', dispute: 'dispute',
    succession: 'succession', arrival: 'arrival', birth: 'arrival', departure: 'departure', death: 'departure', teaching: 'teaching' } as const;
  for (const kind of momentKinds) assert.equal(momentTemplate(momentsByKind[kind]), expected[kind], kind);
  // Recorded kinds cover the original templates; the v4 generic fallbacks (ceremony, invention, trade, event) are reached
  // through codex kinds, beats, rules and open-ended events (tests/settlement-v4-viewer.test.ts).
  const generic = ['ceremony', 'invention', 'trade', 'event'];
  assert.deepEqual([...new Set([...Object.values(expected), ...generic])].sort(), [...momentTemplates].sort());
  for (const template of momentTemplates) for (const lines of [0, 2, 20]) {
    const seconds = momentDuration(template, lines);
    assert.ok(seconds >= 3 && seconds <= 8, template + ' ' + seconds);
  }
  assert.equal(momentDuration('build', 0, 6000), 6);
  assert.equal(momentDuration('gathering', 0, 20_000), 8);

  // Frames: when and who, each recorded line, then the recorded title and place change.
  const frames = momentFrames(momentsByKind.gathering);
  assert.deepEqual(frames.map(frame => frame.line ?? frame.caption), ['Year 0 · season 1 · Ari, Bryn',
    'The low cache flooded. Let us raise a store on the high ground.', 'I will cut the posts.', 'build a raised grain store']);
  assert.equal(momentFrames(momentsByKind.flood).at(-1)!.caption, 'flood on the river meadow · Barley field: in use 97% → damaged 32%');
  assert.equal(momentFrames(momentsByKind.succession)[1].caption, 'Ari → Sef');

  const animated = render(views.MomentView, { moment: momentsByKind.gathering, reducedMotion: false });
  assert.match(animated, /data-template="gathering" data-duration="5.4"/);
  assert.match(animated, /class="moment-stage" style="--moment-duration:5.4s"/);
  assert.match(animated, /moment-bubble left[^>]*><strong>Ari<\/strong> The low cache flooded/);
  assert.match(animated, /moment-bubble right[^>]*><strong>Bryn<\/strong> I will cut the posts/);
  assert.doesNotMatch(animated, /storyboard/);
  const flood = render(views.MomentView, { moment: momentsByKind.flood, reducedMotion: false });
  assert.match(flood, /template-damage animated/);
  assert.match(flood, /moment-water/);
  // Reduced motion: a static storyboard with the same recorded content and no animated stage.
  const still = render(views.MomentView, { moment: momentsByKind.gathering, reducedMotion: true });
  assert.match(still, /class="storyboard" data-template="gathering"/);
  assert.equal(still.match(/class="storyboard-frame"/g)?.length, 4);
  assert.match(still, /moment-bubble static"><strong>Bryn<\/strong> I will cut the posts/);
  assert.doesNotMatch(still, /moment-stage|animated/);
});

test('era summaries show local summaries, highlights with record links, and the narrator text when present', () => {
  const html = render(views.EraSummaries, { eras: eras.eras, current: 1, open: () => {}, jump: () => {} });
  assert.match(html, /Years 0 to 24: the raised grain store/);
  assert.match(html, /data-narrated="true"/);
  assert.equal(html.match(/data-narrated/g)?.length, 1, 'only the narrated era shows narrator text');
  assert.match(html, /The store above the water/);
  assert.match(html, /Cites <button[^>]*data-record="thread:1:1"/);
  assert.match(html, /data-record="place:3:1"/);
  assert.match(html, /data-record="seat-1"/);
  assert.match(html, /data-era="1" aria-current="true"/);
  assert.match(html, /6 built/);
  assert.match(html, /decided by the residents/);
});

test('place history ranks linked threads by significance and offers the moment replay', () => {
  const detail = { ...storeDetail, threads: [...storeDetail.threads].reverse() };
  const html = render(views.PlaceHistoryView, { detail, openThread: () => {}, momentFor: line => line.kind === 'built' ? 'place:3:1@8' : undefined, playMoment: () => {} });
  const ranked = html.slice(html.indexOf('The discussions behind it'));
  assert.ok(ranked.indexOf('thread:1:1') < ranked.indexOf('thread:4:2'));
  assert.match(ranked, /data-rank="1"/);
  assert.match(ranked, /Ranked 7\.5/);
  assert.match(html, /62% success, rolled success/);
  assert.match(html, /data-moment="place:3:1@8"[^>]*>.*Replay moment/);
  assert.equal(html.match(/Replay moment/g)?.length, 1);
});

test('fork from here sends the documented change body for each kind', async () => {
  const draft = forkDraft('What if', 'scripted', forkOptions);
  assert.equal(draft.change, 'outcome');
  const outcome = forkRequest(40, { ...draft, outcome: 'failure' }, forkOptions)!;
  assert.deepEqual(outcome, { at: 40, label: 'What if', mode: 'scripted', change: { kind: 'outcome', project: 'project:9:1', outcome: 'failure' } });
  assert.deepEqual(forkRequest(40, { ...draft, change: 'hazard', hazard: 'harsh' })!.change, { kind: 'hazard', hazard: 'harsh' });
  assert.deepEqual(forkRequest(40, { ...draft, change: 'thread', status: 'refused' })!.change, { kind: 'thread', thread: 'thread:4:2', status: 'refused' });
  // A trait change sends only what changed; an unchanged person is no fork.
  assert.equal(forkRequest(40, { ...draft, change: 'founder' }, forkOptions), null);
  const founder = forkRequest(40, { ...draft, change: 'founder', temperament: ' patient ' }, forkOptions)!;
  assert.deepEqual(founder.change, { kind: 'founder', person: 'cato', temperament: 'patient' });
  assert.deepEqual(forkRequest(40, { ...draft, change: 'founder', values: 'trade\n\nkin' }, forkOptions)!.change, { kind: 'founder', person: 'cato', values: ['trade', 'kin'] });
  const skills = forkRequest(40, { ...draft, change: 'founder', skills: [{ name: 'fishing', level: 0 }, { name: 'boats', level: 2 }, { name: ' ', level: 3 }] }, forkOptions)!;
  assert.deepEqual(skills.change, { kind: 'founder', person: 'cato', skills: [{ name: 'fishing', level: 0 }, { name: 'boats', level: 2 }] });
  assert.equal(forkRequest(40, { ...draft, change: 'founder', skills: [{ name: 'fishing', level: 3 }] }, forkOptions), null, 'an unchanged skill is no change');
  for (const request of [outcome, founder, skills]) assert.deepEqual(forkChangeSchema.parse(request.change), request.change);

  useFake();
  const branch = await forkSettlement('run-1', outcome);
  assert.equal(branch.id, 'run-2');
  const post = api.calls.find(call => call.method === 'POST')!;
  assert.equal(post.url, '/api/v1/saves/run-1/forks/settlement');
  const body = post.body as Record<string, unknown>;
  assert.match(String(body.commandId), /^[0-9a-f-]{36}$/);
  assert.deepEqual(Object.keys(body).sort(), ['at', 'change', 'commandId', 'label', 'mode']);
  assert.deepEqual(body.change, { kind: 'outcome', project: 'project:9:1', outcome: 'failure' });

  const html = render(views.ForkForm, { draft, change: () => {}, options: forkOptions, live: false, submit: () => {} });
  assert.match(html, /Branch from scene 40 \(year 4, season 1\)/);
  assert.match(html, /a barley field · Building · 55% success/);
  assert.match(html, /Fork from here/);
});

test('raise spend cap and resume posts the new cap, then resumes; a failed raise does not resume', async () => {
  assert.deepEqual(nextSpendCap(30, 25_000_000), { ok: true, spendCap: 30_000_000 });
  assert.equal(nextSpendCap(20, 25_000_000).ok, false);
  assert.equal(nextSpendCap(0, undefined).ok, false);
  useFake();
  let resumed = 0;
  const spendCap = await raiseAndResume(cap => raiseSpendCap('run-1', cap), () => { resumed++; }, 37.5, 25_000_000);
  assert.equal(spendCap, 37_500_000);
  assert.equal(resumed, 1);
  const post = api.calls.find(call => call.method === 'POST')!;
  assert.equal(post.url, '/api/v1/saves/run-1/spend-cap');
  const body = post.body as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), ['commandId', 'spendCap']);
  assert.equal(body.spendCap, 37_500_000);
  await assert.rejects(raiseAndResume(cap => raiseSpendCap('run-9', cap), () => { resumed++; }, 40, 25_000_000), /Not found/);
  await assert.rejects(raiseAndResume(async () => {}, () => { resumed++; }, 10, 25_000_000), /above the current \$25\.00/);
  assert.equal(resumed, 1);
  // The control shows for the pauses a higher cap clears, not for request caps, provider trouble or a stopped viewer.
  assert.deepEqual(pauseReasons.filter(reason => views.capPauses.includes(reason)), ['spend_cap', 'envelope']);
  // Paused at the cap, the control is a one-line notice (the map stays above the fold); "Raise cap…" opens the form.
  const notice = render(views.SpendCapControl, { spend: 25_000_000, spendCap: 25_000_000, reason: 'The run’s dollar cap is reached.', submit: () => {} });
  assert.match(notice, /data-open="false"/);
  assert.match(notice, /Raise cap…/);
  assert.match(notice, /Spent \$25\.00 of \$25\.00/);
  assert.doesNotMatch(notice, /New dollar cap/);
  const html = render(views.SpendCapControl, { spend: 25_000_000, spendCap: 25_000_000, reason: 'The run’s dollar cap is reached.', submit: () => {}, startOpen: true });
  assert.match(html, /Raise spend cap and resume/);
  assert.match(html, /Spent \$25\.00 of \$25\.00/);
  assert.match(html, /value="38"/);
});

test('map helpers: wear by condition and age, villagers by household', () => {
  assert.equal(weathering(1, 0), 0);
  assert.ok(weathering(1, 80) > weathering(1, 10));
  assert.ok(weathering(.3, 0) > weathering(.9, 0));
  assert.equal(weathering(.9, 0, 'abandoned'), 1);
  const villagers = villagerLayout(people.people, people.households, places.places, { riverbank: { center: [3, 9] } });
  assert.deepEqual(villagers.map(villager => [villager.id, villager.household, villager.child]), [['sef', 'h-ari', false], ['ona', 'h-ari', true], ['bryn', 'h-bryn', false]]);
  const [sef, , bryn] = villagers;
  assert.ok(Math.hypot(sef.x + 4, sef.z + 8) < 3, 'near the home place');
  assert.ok(Math.hypot(bryn.x - 3, bryn.z - 9) < 3, 'near the zone centre');
  assert.notEqual(sef.color, bryn.color);
});

test('phase 6 settings: model per purpose, horizon up to 300, the $25 default cap, and scenarios as starting conditions', () => {
  assert.equal(defaultSpendCap, 25_000_000);
  const draft = draftFrom(founders);
  assert.equal(draft.spendDollars, 25);
  assert.equal(draftFrom(founders, { years: 300, hazard: 'normal', founders }).spendDollars, 75, 'the default cap scales with the horizon');
  assert.equal(buildSettlementSetup({ ...draft, narrator: true }, 'live').narrator, true);
  assert.equal(buildSettlementSetup({ ...draft, narrator: true }, 'scripted').narrator, undefined);
  const live = buildSettlementSetup({ ...draft, years: 300, models: { resident: ' gpt-5.4-mini ', world: 'gpt-5.4', narrator: '' } }, 'live');
  assert.deepEqual(live.models, { resident: 'gpt-5.4-mini', world: 'gpt-5.4' });
  assert.equal(live.spendCap, 25_000_000);
  assert.deepEqual(settlementSetupSchema.parse(live), live);
  assert.equal(buildSettlementSetup(draft, 'live').models, undefined, 'blank models use the server default');
  assert.equal(buildSettlementSetup({ ...draft, models: { resident: 'x', world: '', narrator: '' } }, 'scripted').models, undefined);
  const editor = render(views.FounderEditor, { draft, mode: 'live', change: () => {} });
  assert.match(editor, /Resident model/);
  assert.match(editor, /World model/);
  assert.match(editor, /Narrator model/);
  assert.match(editor, /max="300"/);
  assert.doesNotMatch(render(views.FounderEditor, { draft, mode: 'scripted', change: () => {} }), /Resident model/);

  const [starter] = scenarios();
  const picked = draftFrom(founders, starter.setup);
  assert.equal(picked.years, 100);
  assert.equal(picked.hazard, 'harsh');
  assert.equal(picked.founders[0].name, 'Ari T');
  const picker = render(views.ScenarioPicker, { scenarios: scenarios(), chosen: 'starter-1', pick: () => {} });
  assert.match(picker, /Default founders/);
  assert.match(picker, /data-scenario="starter-1">Fixture starting conditions · 100 years · harsh hazard · founders Ari T, Bryn T, Cato T, Dara T/);
});
