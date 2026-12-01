import { BookMarked, BookOpen, Clapperboard, GitCompare, GitFork, Landmark, LoaderCircle, Lock, Users } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import type { Run, Usage, World } from '../../packages/contracts/index.ts';
import type { PauseReason } from '../../packages/contracts/settlement.ts';
import type { ErasResponse, HistoryLine, Moment, PeopleResponse } from '../../packages/contracts/settlement.ts';
import { forkSettlement, raiseSpendCap, settlementBeats, settlementCodex, settlementEras, settlementForkOptions, settlementLaws, settlementMomentIndex, settlementMoments, settlementPeople, settlementPlaceViews } from './api.ts';
import type { BeatView, PlacesView } from './api.ts';
import { BeatTimeline, CodexPanel, LawsPanel, LiveFeed } from './WorldPanels.tsx';
import { EraPanel } from './EraSummaries.tsx';
import { ForkPanel } from './ForkPanel.tsx';
import { MomentPanel, useReducedMotion } from './MomentPlayer.tsx';
import { PeoplePanel } from './PeoplePanel.tsx';
import { PlaceHistoryPanel, PlaceList } from './PlaceHistory.tsx';
import { baselineYear, compareYear, eraOf, generationDiff, householdMarkers, momentLabel, peopleDiff, pinYear, raiseAndResume, sliderMarkers, sliderTicks, unbuiltSince, villagerLayout, yearView } from './play.ts';
import type { DiffEntry, PeopleDiff } from './play.ts';
import { whenLabel } from './settlement.ts';
import { SpendCapControl } from './SpendCap.tsx';
import { YearSlider } from './YearSlider.tsx';

const SettlementMap = lazy(() => import('./SettlementMap.tsx'));

type Side = { kind: 'places' } | { kind: 'people' } | { kind: 'eras' } | { kind: 'moments' } | { kind: 'fork' } | { kind: 'codex' } | { kind: 'laws' }
  | { kind: 'place'; id: string } | { kind: 'thread'; id: string } | { kind: 'moment'; moment: Moment };
const message = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;

/** Loads a value for a key, dropping stale responses. */
function useLoad<T>(key: string | null, load: () => Promise<T>) {
  const [state, setState] = useState<{ key: string | null; value: T | null; error: string }>({ key: null, value: null, error: '' });
  useEffect(() => {
    if (key === null) return;
    let current = true;
    load().then(value => { if (current) setState({ key, value, error: '' }); })
      .catch(failure => { if (current) setState(previous => ({ key, value: previous.value, error: message(failure, 'Could not load.') })); });
    return () => { current = false; };
  }, [key]);
  return state;
}

export function DiffList({ entries, baseline, open, people, openPerson, unbuilt = 0 }: { entries: DiffEntry[]; baseline: number; open: (id: string) => void; people?: PeopleDiff; openPerson?: (id: string) => void;
  /** Plans given up before they stood since the baseline: one count, not a row each. */
  unbuilt?: number }) {
  return <div className="diff-list" data-baseline={baseline}>
    <p className="place-summary">Since year {baseline}: {(['new', 'damaged', 'abandoned'] as const).map(kind => entries.filter(entry => entry.kind === kind).length + ' ' + kind).join(' · ')}
      {people && ' · ' + people.born.length + ' born · ' + people.died.length + ' died'}
      {unbuilt > 0 && <span data-unbuilt={unbuilt}> · {unbuilt} {unbuilt === 1 ? 'plan' : 'plans'} given up before {unbuilt === 1 ? 'it' : 'they'} stood</span>}</p>
    {people && (people.born.length > 0 || people.died.length > 0) && <ul className="place-list people-diff">
      {people.born.map(person => <li key={'b' + person.id} data-diff="born"><button type="button" onClick={() => openPerson?.(person.id)}><strong>{person.name}</strong><span>born year {person.born} · {person.householdName}</span></button></li>)}
      {people.died.map(person => <li key={'d' + person.id} data-diff="died"><button type="button" onClick={() => openPerson?.(person.id)}><strong>{person.name}</strong><span>died year {person.died} · {person.householdName}</span></button></li>)}
    </ul>}
    <ul className="place-list">{entries.map(entry => <li key={entry.id} data-diff={entry.kind}>
      <button type="button" onClick={() => open(entry.id)}><strong>{entry.name}</strong><span>{entry.kind} · {entry.detail}</span></button></li>)}</ul>
  </div>;
}

/** The settlement-v1 play surface: year slider, map, places, people, eras, moments, generation diff and fork from here. */
/** Pauses that raising the run's dollar cap clears. */
export const capPauses: PauseReason[] = ['spend_cap', 'envelope'];
export function SettlementView({ save, revision, world, run, usage, pause, pauseText, resume, forked, watching = false, capOpen = false, closeCap, fixtures = false }: {
  save: string; revision: number; world: World; run?: Run; usage?: Usage | null; pause?: PauseReason | null; pauseText?: string;
  resume?: () => Promise<void> | void; forked?: (run: Run) => Promise<void> | void;
  /** The run is generating (playing): the live feed polls for new scenes. */
  watching?: boolean;
  /** The player asked to raise the spending cap from the toolbar, whether or not the run is paused at it. */
  capOpen?: boolean; closeCap?: () => void;
  /** The server runs on fixtures: only then does it accept scripted forks of a live run (a real server refuses them). */
  fixtures?: boolean;
}) {
  const settlement = world.settlement;
  const headYear = settlement?.clock.year ?? 0;
  const [pinned, setPinned] = useState<number | null>(null);
  const { year, following, query: at, key: atKey } = yearView(pinned, headYear, revision);
  const [side, setSideState] = useState<Side>({ kind: 'places' });
  const [momentRun, setMomentRun] = useState(0);
  const reducedMotion = useReducedMotion();
  /** Opening a moment plays it on the map at its own year (the map jumps there); closing it leaves the year where it is. */
  const setSide = (next: Side) => {
    setSideState(next);
    if (next.kind === 'moment') { setPinned(pinYear(next.moment.year, headYear)); setMomentRun(n => n + 1); }
  };
  const [diffOn, setDiffOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');

  const places = useLoad<PlacesView>(atKey, () => settlementPlaceViews(save, at));
  const people = useLoad<PeopleResponse>(atKey, () => settlementPeople(save, at));
  // Generation ticks need everyone born by the head year; when following the head, the year's people are that list.
  const headOnly = useLoad<PeopleResponse>(following ? null : 'head:' + revision, () => settlementPeople(save, { at: revision }));
  const headPeople = following ? people : headOnly;
  const eras = useLoad<ErasResponse>('eras:' + revision, () => settlementEras(save, revision));
  const yearMoments = useLoad(atKey, () => settlementMoments(save, { year }));
  const baseline = baselineYear(year);
  const previous = useLoad<PlacesView>(diffOn && baseline < year ? 'year:' + baseline + '@' + revision : null, () => settlementPlaceViews(save, { year: baseline }));
  // The map's header says what changed since a comparison year (at least ten years back).
  const since = compareYear(year);
  const before = useLoad<PlacesView>(since < year ? 'year:' + since + '@' + revision : null, () => settlementPlaceViews(save, { year: since }));
  const codex = useLoad(side.kind === 'codex' ? 'codex:' + atKey : null, () => settlementCodex(save, at));
  const laws = useLoad(side.kind === 'laws' ? 'laws' : null, settlementLaws);
  const beats = useLoad('beats:' + revision, () => settlementBeats(save, revision));
  const placeId = side.kind === 'place' ? side.id : null;
  const placeMoments = useLoad(placeId ? placeId + '@' + revision : null, () => settlementMoments(save, { record: placeId! }));

  const shown = places.value;
  const diff = useMemo(() => diffOn && previous.value && shown ? generationDiff(previous.value.places, shown.places) : null, [diffOn, previous.value, shown]);
  const unbuilt = useMemo(() => diffOn && previous.value && shown ? unbuiltSince(previous.value.places, shown.places) : 0, [diffOn, previous.value, shown]);
  const bornDied = useMemo(() => diffOn && people.value && baseline < year ? peopleDiff(people.value.people, baseline, year) : undefined, [diffOn, people.value, baseline, year]);
  const diffMap = useMemo(() => diff ? new Map(diff.map(entry => [entry.id, entry.kind])) : undefined, [diff]);
  const villagers = useMemo(() => people.value && shown ? villagerLayout(people.value.people, people.value.households, shown.places, settlement?.zones ?? {}) : [],
    [people.value, shown, settlement?.zones]);
  const households = useMemo(() => people.value && shown ? householdMarkers(people.value.households, villagers, shown.places) : [], [people.value, villagers, shown]);
  const changes = useMemo(() => {
    if (!before.value || !shown || !people.value || since >= year || before.key !== 'year:' + since + '@' + revision) return null;
    const entries = generationDiff(before.value.places, shown.places), moved = peopleDiff(people.value.people, since, year);
    return { since, built: entries.filter(entry => entry.kind === 'new').length, ruined: entries.filter(entry => entry.kind === 'abandoned').length, born: moved.born.length, died: moved.died.length };
  }, [before.value, before.key, shown, people.value, since, year, revision]);
  const ticks = useMemo(() => sliderTicks(settlement?.settings.years ?? headYear, headPeople.value?.people, headPeople.value?.seats), [headPeople.value, settlement?.settings.years, headYear]);
  const index = useLoad('index:' + revision, () => settlementMomentIndex(save, revision));
  const markers = useMemo(() => sliderMarkers(index.value?.markers ?? []), [index.value]);

  async function openRecord(id: string, inYear?: number, momentId?: string) {
    if (!momentId && id.startsWith('place:')) { setSide({ kind: 'place', id }); return; }
    if (!momentId && id.startsWith('thread:')) { setSide({ kind: 'thread', id }); return; }
    try {
      const found = await settlementMoments(save, { record: id });
      const moment = found.moments.find(item => item.id === momentId) ?? found.moments.find(item => inYear === undefined || item.year === inYear) ?? found.moments[0];
      if (moment) setSide({ kind: 'moment', moment }); else setActionError('No moment is recorded for ' + id + '.');
    } catch (failure) { setActionError(message(failure, 'The moment could not load.')); }
  }
  function openBeat(beat: BeatView) { setPinned(pinYear(beat.year, headYear)); void openRecord(beat.id, beat.year); }
  const momentFor = (line: HistoryLine) => placeMoments.value?.moments.find(moment => moment.year === line.year && moment.season === line.season)?.id;
  const playMoment = (id: string) => { const moment = placeMoments.value?.moments.find(item => item.id === id); if (moment) setSide({ kind: 'moment', moment }); };
  async function fork(request: Parameters<typeof forkSettlement>[1]) {
    setBusy(true); setActionError('');
    try { const branch = await forkSettlement(save, request); await forked?.(branch); }
    catch (failure) { setActionError(message(failure, 'The fork failed.')); } finally { setBusy(false); }
  }
  /** Raises the cap; resumes playback only when the run is paused at its cap (a cap raised from the toolbar just raises it). */
  async function raise(dollars: number) {
    setBusy(true); setActionError('');
    const atCap = !!pause && capPauses.includes(pause);
    try { await raiseAndResume(spendCap => raiseSpendCap(save, spendCap), () => atCap ? resume?.() : undefined, dollars, usage?.run?.spendCap ?? run?.spendCap); closeCap?.(); }
    catch (failure) { setActionError(message(failure, 'The cap could not be raised.')); } finally { setBusy(false); }
  }

  const live = run?.mode === 'live';
  const capReached = live && (capOpen || (!!pause && capPauses.includes(pause)));
  const subtitle = shown ? whenLabel(shown.year, shown.season) + ' · scene ' + shown.revision : 'Loading places';
  const forkAt = shown?.revision ?? revision;
  const tabs: [Side['kind'], string, typeof Landmark][] = [['places', 'Places', Landmark], ['people', 'People', Users], ['eras', 'Eras', BookOpen], ['moments', 'Moments', Clapperboard],
    ['codex', 'How it works', BookMarked], ['laws', 'Hardcoded', Lock], ['fork', 'Fork', GitFork]];
  return <>
    {capReached && <SpendCapControl spend={usage?.run?.spend} spendCap={usage?.run?.spendCap ?? run?.spendCap} reason={pause ? pauseText : 'Raise this run\'s spending cap.'} busy={busy}
      submit={dollars => void raise(dollars)} close={pause && capPauses.includes(pause) ? undefined : closeCap} startOpen={!(pause && capPauses.includes(pause))}/>}
    <YearSlider year={year} max={headYear} ticks={ticks} markers={markers} following={following}
      change={next => setPinned(pinYear(next, headYear))} latest={() => setPinned(null)} openMoment={marker => void openRecord(marker.record, marker.year, marker.id)}/>
    {actionError && <div className="notice danger" role="alert">{actionError}<button aria-label="Dismiss error" onClick={() => setActionError('')}>×</button></div>}
    <div className="chronicle-grid">
      <Suspense fallback={<div className="panel map-placeholder"><LoaderCircle className="spin" size={21}/><span>Loading settlement map</span></div>}>
        <SettlementMap world={world} places={shown?.places ?? []} villagers={villagers} households={households} diff={diffMap} changes={changes} year={year} subtitle={subtitle}
          selected={placeId} select={id => setSide({ kind: 'place', id })} reducedMotion={reducedMotion} season={shown?.season ?? 1}
          playing={side.kind === 'moment' ? { moment: side.moment, run: momentRun } : null} closeMoment={() => setSideState({ kind: 'moments' })} replayMoment={() => setMomentRun(n => n + 1)}/>
      </Suspense>
      <div className="side-stack">
        <div className="side-tabs" role="tablist">{tabs.map(([kind, text, Icon]) => <button key={kind} type="button" role="tab" aria-selected={side.kind === kind}
          onClick={() => setSide({ kind } as Side)}><Icon size={14}/> {text}</button>)}
          <button type="button" className={diffOn ? 'active' : ''} aria-pressed={diffOn} title={'Compare with year ' + baseline} onClick={() => setDiffOn(on => !on)}><GitCompare size={14}/> Diff</button></div>
        {side.kind === 'place' || side.kind === 'thread'
          ? <PlaceHistoryPanel save={save} place={side.kind === 'place' ? side.id : null} thread={side.kind === 'thread' ? side.id : undefined} at={shown?.revision ?? revision}
            close={() => setSide({ kind: 'places' })} momentFor={momentFor} playMoment={playMoment}/>
          : side.kind === 'people' ? <PeoplePanel data={people.value} year={year} error={people.error} openRecord={id => void openRecord(id)}/>
          : side.kind === 'eras' ? <EraPanel eras={eras.value?.eras ?? null} current={eraOf(year)} error={eras.error} open={id => void openRecord(id)} jump={next => setPinned(pinYear(next, headYear))}/>
          : side.kind === 'codex' ? <CodexPanel codex={codex.value} error={codex.error} play={id => void openRecord(id)} open={id => void openRecord(id)}/>
          : side.kind === 'laws' ? <LawsPanel laws={laws.value} error={laws.error}/>
          : side.kind === 'moment' ? <MomentPanel moment={side.moment} close={() => setSideState({ kind: 'moments' })}/>
          : side.kind === 'fork' ? <ForkPanel key={forkAt} load={settlementForkOptions.bind(null, save)} at={forkAt} year={year} defaultLabel={(run?.label ?? 'Settlement').slice(0, 60) + ' · year ' + year}
            mode={live ? 'live' : 'scripted'} live={live && fixtures} ended={following && world.minute >= world.horizon} busy={busy} submit={request => void fork(request)} close={() => setSide({ kind: 'places' })}/>
          : side.kind === 'moments' ? <section className="panel place-panel" aria-label="Moments">
            <div className="panel-heading"><div className="panel-title"><Clapperboard size={17}/><div><h2>Moments</h2><p>Year {year}</p></div></div></div>
            <div className="place-body">{yearMoments.error && <p className="place-summary">{yearMoments.error}</p>}
              {yearMoments.value?.moments.length ? <ul className="place-list">{yearMoments.value.moments.map(moment => <li key={moment.id}>
                <button type="button" data-moment={moment.id} onClick={() => setSide({ kind: 'moment', moment })}><strong>{moment.title}</strong><span>{momentLabel(moment)} · season {moment.season + 1}</span></button></li>)}</ul>
                : !yearMoments.error && <p className="place-summary">No moments are recorded in year {year}.</p>}</div>
          </section>
          : <section className="panel place-panel" aria-label="Places">
            <div className="panel-heading"><div className="panel-title"><Landmark size={17}/><div><h2>{diff ? 'Generation diff' : 'Places'}</h2><p>{subtitle}</p></div></div></div>
            <div className="place-body">
              {places.error && <div className="notice danger" role="alert">{places.error}</div>}
              {diffOn && baseline >= year && <p className="place-summary">No earlier era to compare with yet.</p>}
              {diff && <DiffList entries={diff} baseline={baseline} open={id => setSide({ kind: 'place', id })} people={bornDied} openPerson={id => void openRecord(id)} unbuilt={unbuilt}/>}
              {shown ? <PlaceList places={shown.places} select={id => setSide({ kind: 'place', id })}/> : !places.error && <p className="place-summary"><LoaderCircle className="spin" size={15}/> Loading places…</p>}
            </div>
          </section>}
      </div>
    </div>
    <BeatTimeline beats={beats.value?.beats ?? (beats.error ? [] : null)} max={Math.max(1, headYear)} year={year} open={openBeat}/>
    <LiveFeed key={save} save={save} revision={revision} watching={watching} open={(record, inYear, moment) => void openRecord(record, inYear, moment)}/>
  </>;
}
