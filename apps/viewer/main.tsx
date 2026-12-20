import { createRoot } from 'react-dom/client';
import { Boxes, ChevronDown, CircleAlert, CircleCheck, Clock3, CloudRain, Download, FlaskConical, GitCompareArrows, GitFork, History, KeyRound, Layers3, LoaderCircle, Pause, Play, Plus, SkipForward, Zap } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { ChronicleSetup, Connector, Projection, ProjectionDelta, ProjectionStatus, RouteClosure, Run, Usage } from '../../packages/contracts/index.ts';
import { reduce } from '../../packages/sim/reducer.ts';
import { createSettlementRun, initialize, read, send, stream } from './api.ts';
import { defaultSave } from './runs.ts';
import { rememberedKey } from './ownKey.ts';
import { Compare } from './Compare.tsx';
import { EventDialog, ProviderDialog, RunDialog } from './Dialogs.tsx';
import type { NewRun } from './Dialogs.tsx';
import { day, dollars, modeLabel, sceneNumber, time, year } from './display.ts';
import type { Selection } from './display.ts';
import { NetworkView } from './Network.tsx';
import { ChronicleOverview, CollaborationThreads, Inspector, Milestones, Timeline, WorldStatus } from './Records.tsx';
import { SettlementView } from './SettlementView.tsx';
import './style.css';
import './prod.css';
import { applyTheme, Gallery, storedTheme } from './Gallery.tsx';
import { RunPage } from './RunPage.tsx';
import { developerFlag, navigate, useRoute } from './router.ts';
import { CreatePage } from './CreatePage.tsx';
import { ensureSession } from './gallery.ts';
import { isPublic, staticSite } from './api.ts';
import { StaticOnlyPage } from './StaticNotice.tsx';

// The bench pages (local server with CIVIL_BENCH=1) load only when asked for, and the static gallery never routes to them.
const BenchPages = lazy(() => import('./BenchRoutes.tsx'));

const MapView = lazy(() => import('./Map.tsx'));
type Dialog = 'new' | 'variant' | 'provider' | 'fork' | 'event' | null;
const speeds = [{ title: '0.5×', ms: 2500 }, { title: '1×', ms: 1250 }, { title: '2×', ms: 650 }, { title: '4×', ms: 325 }];
function Brand() {
  return <a href="#/" className="brand" title="All settlements"><span className="brand-icon"><Boxes size={19}/></span><span>civil<span>AI</span>tion</span></a>;
}

/** The developer studio: the full console (playback, scenes, forks, keys and limits), at `#/studio`. */
function App() {
  const [societyVersion, setSocietyVersion] = useState<ChronicleSetup['society']>('v2');
  const [fixtures, setFixtures] = useState(false);
  const [saves, setSaves] = useState<Run[]>([]);
  const [active, setActive] = useState('');
  const activeId = useRef('');
  const [head, setHead] = useState<Projection | null>(null);
  const [history, setHistory] = useState<Projection | null>(null);
  const [scrub, setScrub] = useState<number | null>(null);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [initialMode, setInitialMode] = useState<NewRun['mode']>('scripted');
  const [tab, setTab] = useState<'overview' | 'compare'>('overview');
  const [connector, setConnector] = useState<Connector | null>(null);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [paceIndex, setPace] = useState(1);
  const [capOpen, setCapOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [online, setOnline] = useState(true);
  const viewer = useRef(crypto.randomUUID());
  const generation = useRef(0);
  const mine = useRef(false);
  const manual = useRef(false);
  const seekSerial = useRef(0);
  const inspector = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const pace = speeds[paceIndex].ms;
  const projection = history ?? head;
  const fail = (failure: unknown) => setError(failure instanceof Error ? failure.message : 'The command failed.');
  const scoped = (id = active) => '/saves/' + id;
  const control = () => ({ viewer: viewer.current, generation: ++generation.current, visible: !document.hidden });
  const refreshSaves = async () => { const result = await read<{ saves: Run[] }>('/saves'); setSaves(result.saves); };
  function updateProjection(value: Projection) {
    if (value.run.id !== activeId.current) return;
    setHead(previous => previous?.run.id === value.run.id && previous.revision > value.revision ? previous : value);
  }
  async function refreshUsage(id = active) { setUsage(await read<Usage>('/usage' + (id ? '?run=' + encodeURIComponent(id) : ''))); }
  async function revoke(id = active) {
    const wasPlaying = mine.current || manual.current;
    mine.current = false;
    manual.current = false;
    if (id && wasPlaying) await send(scoped(id) + '/playback', { ...control(), visible: false, action: 'pause' }, true);
  }

  useEffect(() => {
    let alive = true;
    void initialize().then(async session => {
      const [result, status] = await Promise.all([read<{ saves: Run[] }>('/saves'), read<Connector>('/provider/status')]);
      if (!alive) return;
      const stored = sessionStorage.getItem('civil:save');
      setSaves(result.saves);
      setFixtures(session.fixtures);
      setSocietyVersion(session.societyVersion ?? 'v2');
      // Open the run the tab last had open, else the newest settlement run (never a legacy save while one exists).
      activeId.current = defaultSave(result.saves, stored, session.demo);
      setActive(activeId.current);
      if (!result.saves.length) void refreshUsage().catch(fail);
      setConnector(status);
      // A key the player chose to remember in this browser reconnects on load (it never leaves this machine or enters an export).
      const key = rememberedKey.read();
      if (key && status.state === 'disconnected') void send<Connector>('/provider/connect', { secret: key, verify: false }).then(next => { if (alive) setConnector(next); }).catch(() => {});
    }).catch(fail);
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    if (!active) return;
    const events = stream(scoped() + '/stream?viewer=' + viewer.current);
    let current = true;
    let streamRevision: number | undefined;
    events.addEventListener('projection', event => {
      if (!current) return;
      const value = JSON.parse(event.data) as Projection;
      streamRevision = value.revision;
      setOnline(true);
      updateProjection(value);
    });
    events.addEventListener('status', event => {
      if (!current) return;
      const update = JSON.parse(event.data) as ProjectionStatus;
      setHead(previous => previous?.run.id === active && previous.revision === update.revision ? { ...previous, ...update } : previous);
    });
    events.addEventListener('scene', event => {
      if (!current) return;
      const { events: batch, scene, ...update } = JSON.parse(event.data) as ProjectionDelta;
      if (streamRevision !== update.revision - 1) {
        void read<Projection>(scoped() + '/snapshot').then(projection => { if (current) { streamRevision = projection.revision; updateProjection(projection); } }).catch(fail);
        return;
      }
      streamRevision = update.revision;
      setHead(previous => previous?.run.id === update.run.id && previous.revision === update.revision - 1 ? {
        ...previous, ...update, world: batch.reduce(reduce, previous.world), scenes: [...previous.scenes, scene],
        events: [...previous.events, ...batch.map(({ change: _change, ...item }) => item)],
      } : previous);
    });
    events.onerror = () => { if (current) { setOnline(false); mine.current = false; } };
    void read<Projection>(scoped() + '/snapshot').then(value => { if (current) updateProjection(value); }).catch(fail);
    const hide = () => { if (document.hidden) void revoke(active).catch(() => {}); };
    const exit = () => { void revoke(active).catch(() => {}); };
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', exit);
    const interval = window.setInterval(() => {
      if ((mine.current || manual.current) && !document.hidden) void send(scoped(active) + '/playback', { viewer: viewer.current, generation: generation.current, visible: true, action: 'renew' })
        .catch(() => { mine.current = false; });
    }, 3000);
    return () => {
      current = false; events.close(); window.clearInterval(interval);
      window.removeEventListener('pagehide', exit); document.removeEventListener('visibilitychange', hide);
    };
  }, [active]);
  useEffect(() => {
    if (!active) return;
    void refreshUsage(active).catch(fail);
  }, [active, head?.revision, head?.frontier?.opportunities.filter(item => item.state !== 'eligible').length]);
  useEffect(() => {
    if (head && head.activeViewer !== viewer.current && mine.current && !pending.current) mine.current = false;
  }, [head]);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(''), 4500);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  function inspect(item: Selection) {
    setSelection(item);
    if (window.matchMedia('(max-width: 850px)').matches) requestAnimationFrame(() => inspector.current?.scrollIntoView({ block: 'start', behavior: 'instant' }));
  }
  async function openSave(id: string) {
    if (id === active) return;
    await revoke().catch(() => {});
    seekSerial.current++;
    activeId.current = id;
    setActive(id); setHead(null); setHistory(null); setScrub(null); setSelection(null); setTab('overview'); setCapOpen(false);
    sessionStorage.setItem('civil:save', id);
  }
  async function step(routines = false) {
    if (!head || busy || document.hidden) return;
    setError(''); setBusy(true); manual.current = true;
    try {
      const result = await send<{ revision: number; blocked: boolean }>(scoped() + '/scenes/next', { ...control(), expected: head.revision, routines });
      const value = await read<Projection>(scoped() + '/snapshot');
      updateProjection(value);
      if (result.blocked) setNotice('The scene is paused at its decision window.');
    } catch (failure) { fail(failure); } finally { setBusy(false); manual.current = false; }
  }
  async function playback(newPace = pace) {
    if (!head || document.hidden) return;
    setError('');
    if (head.playing && head.activeViewer === viewer.current && newPace === pace) {
      try { await revoke(); } catch (failure) { fail(failure); }
      return;
    }
    if (pending.current) return;
    try {
      pending.current = true;
      mine.current = true;
      await send(scoped() + '/playback', { ...control(), action: 'play', pace: newPace });
    } catch (failure) { mine.current = false; fail(failure); }
    finally { pending.current = false; }
  }
  async function seek(at: number) {
    if (!head) return;
    const serial = ++seekSerial.current;
    const id = head.run.id;
    if (at === head.revision) { setHistory(null); setScrub(null); setSelection(null); return; }
    setScrub(at);
    void revoke().catch(fail);
    try {
      const value = await read<Projection>(scoped(id) + '/snapshot?at=' + at);
      if (seekSerial.current === serial) { setHistory(value); setSelection(null); }
    } catch (failure) { fail(failure); }
  }
  async function create(input: NewRun) {
    if (busy) return;
    setError(''); setBusy(true);
    try {
      const run = dialog === 'fork' && projection
        ? await send<Run>(scoped() + '/forks', { at: projection.revision, mode: input.mode, label: input.label })
        : input.engine === 'settlement-v1' && input.settlement ? await createSettlementRun({ ...input, settlement: input.settlement })
        : await send<Run>('/saves', input);
      await refreshSaves(); await openSave(run.id); setDialog(null);
      setNotice(run.label + ' is ready and paused.');
    } catch (failure) { fail(failure); } finally { setBusy(false); }
  }
  async function smokeConnection() {
    setConnectionBusy(true); setError('');
    try {
      const report = await send<{ passed: boolean; attempts: number; stage?: string; detail?: string }>('/provider/smoke');
      await Promise.all([refreshUsage(), refreshSaves(), read<Connector>('/provider/status').then(setConnector)]);
      if (!report.passed) setError(report.stage + ' · ' + report.detail);
      return report.passed ? 'Verified request, linked reply, and replay in ' + report.attempts + ' OpenAI attempts.' : '';
    } catch (failure) { fail(failure); return ''; } finally { setConnectionBusy(false); }
  }
  async function connection(action: string, body: object = {}) {
    setConnectionBusy(true); setError('');
    try {
      if (action === 'run-allowance') setUsage(await send<Usage>(scoped() + '/allowance', body));
      else if (action === 'budget') setUsage(await send<Usage>('/usage/periods', body));
      else {
        const { remember, ...rest } = body as { remember?: boolean; secret?: string | null };
        setConnector(await send<Connector>('/provider/' + action, rest));
        if (action === 'connect' && rest.secret) { if (remember) rememberedKey.write(rest.secret); else rememberedKey.clear(); }
        if (action === 'disconnect') rememberedKey.clear();
      }
      await refreshUsage();
      return true;
    } catch (failure) { fail(failure); return false; } finally { setConnectionBusy(false); }
  }
  async function inject(text: string, remote: boolean, closure?: RouteClosure) {
    if (!head || busy) return;
    setError(''); setBusy(true); manual.current = true;
    try {
      await send(scoped() + '/interventions', { ...control(), expected: head.revision, text, remote, closure });
      setDialog(null); setNotice('Event scheduled in the world journal.');
    } catch (failure) { fail(failure); } finally { setBusy(false); manual.current = false; }
  }
  async function verify() {
    try {
      const report = await read<{ valid: boolean; scenes: unknown[] }>(scoped() + '/replay');
      if (!report.valid) setError('A recorded hash diverged during verification.');
      else setNotice('Verified ' + report.scenes.length + ' scene hashes.');
    } catch (failure) { fail(failure); }
  }
  const run = projection?.run;
  const liveBlocked = run?.mode === 'live' && connector?.state !== 'ready';
  const complete = head?.complete ?? false;
  const controlling = head?.playing && head.activeViewer === viewer.current;
  const playbackOff = !head || !!history || scrub !== null || busy || !online || !!liveBlocked || complete;
  const at = scrub ?? projection?.revision ?? 0;
  const showModal = (view: Dialog, mode: NewRun['mode'] = 'scripted') => {
    setError(''); setInitialMode(mode); setDialog(view);
    if (view === 'provider') void read<Connector>('/provider/status').then(setConnector).catch(fail);
  };
  const atHead = history === null && scrub === null;
  const chronicle = projection?.world.chronicle;
  // settlement-v1 worlds have no legacy actors, so they get their own map and place panels.
  const settled = projection?.world.engine === 'settlement-v1' ? projection.world.settlement ?? null : undefined;
  const scenarioTime = projection && (settled !== undefined ? 'year ' + (settled?.settings.years ?? '?') : chronicle ? year(projection.world.horizon) : day(projection.world.horizon) + ', ' + time(projection.world.horizon));
  const completionLabel = head?.completionReason === 'collapse' ? 'Settlement collapsed' : head?.completionReason === 'horizon' ? 'Observation window ended' : head?.completionReason === 'scene_limit' ? 'Scene limit reached' : 'Recording ended';
  const setupLabel = connector?.state === 'ready' ? 'Start live settlement' : connector && connector.state !== 'disconnected' ? 'Test OpenAI connection' : 'Set up OpenAI';

  return <>
    <header className="topbar"><div className="top-inner"><Brand/><div className="top-separator"/>
      <nav aria-label="Main navigation"><button className={tab === 'overview' ? 'active' : ''} onClick={() => setTab('overview')}><Layers3 size={15}/> Settlement</button>
        <button className={tab === 'compare' ? 'active' : ''} onClick={() => { void revoke().catch(fail); setTab('compare'); }}><GitCompareArrows size={15}/> Compare runs</button></nav>
      <button className="button header-connect" aria-label={connector?.state === 'ready' ? 'OpenAI connected' : 'Connect OpenAI key'} title="OpenAI connection" onClick={() => showModal('provider')}>{connector?.state === 'ready' ? <CircleCheck size={15}/> : <KeyRound size={15}/>}<span>{connector?.state === 'ready' ? 'OpenAI connected' : 'Connect OpenAI key'}</span></button>
    </div></header>

    <main className="workspace">
      <div className="heading"><div><h1>{run?.label ?? 'civilAItion'}</h1>
        {run && <div className="run-meta"><span className={'mode-tag ' + run.mode}><FlaskConical size={12}/>{modeLabel[run.mode]}</span><span className="metadata-divider"/><span>Seed <code>{run.seed}</code></span><span className="metadata-divider"/><span>4 residents</span></div>}</div>
      <div className="run-actions">{saves.length > 0 && <div className="save-switch"><select aria-label="Open settlement" value={active} onChange={event => void openSave(event.target.value)}>{saves.map(save => <option value={save.id} key={save.id}>{save.id === 'riverbank-demo' ? 'Riverbank demo' : save.label}</option>)}</select><ChevronDown size={14}/></div>}
        <button className="button primary" onClick={() => showModal('new')}><Plus size={17}/> New settlement</button></div></div>

      {error && !dialog && <div className="notice danger" role="alert"><CircleAlert size={16}/>{error}<button aria-label="Dismiss error" onClick={() => setError('')}>×</button></div>}
      {!projection && (active || !connector ? <div className="panel loading"><LoaderCircle className="spin" size={24}/><p>{error ? 'The settlement could not load.' : 'Opening settlement…'}</p></div>
        : <section className="panel welcome"><div><Boxes size={24}/><h2>Found a settlement</h2>
          <p>Configure four founders, then watch their society take shape across generations.</p>
          <button className="button primary" onClick={() => showModal(connector.state === 'ready' ? 'new' : 'provider')}>
            {connector.state === 'ready' ? 'Set up founders' : 'Connect OpenAI key'}</button></div></section>)}
      {run && projection && tab === 'compare' && <Compare key={active} active={run} saves={saves} createVariant={() => showModal('variant', 'live')}/>}
      {run && projection && tab === 'overview' && <>
        <section className={'panel playback' + (settled !== undefined ? ' compact' : '')} aria-label="Scene playback">
          <div className="playback-top"><div className="play-controls">
            <button className={'button play-btn ' + (controlling ? 'playing' : '')} disabled={!controlling && playbackOff} onClick={() => void playback()}>{controlling ? <Pause size={15} fill="currentColor"/> : <Play size={15} fill="currentColor"/>}{controlling ? 'Pause' : head?.playing ? 'Take control' : 'Play'}</button>
            <button className="button next-btn" onClick={() => void step()} disabled={playbackOff || !!head?.playing}><SkipForward size={16}/> Next scene</button>
            <select aria-label="Playback speed" value={paceIndex} onChange={event => { const next = Number(event.target.value); setPace(next); if (controlling) void playback(speeds[next].ms); }}>{speeds.map(({ title }, index) => <option key={index} value={index}>{title}</option>)}</select>
          </div>
          <div className="clock"><Clock3 size={16}/><strong>{settled !== undefined ? 'Year ' + (settled?.clock.year ?? 0) : chronicle ? year(projection.world.minute) : day(projection.world.minute) + ', ' + time(projection.world.minute)}</strong><span>Scene {sceneNumber(projection.revision)}</span></div>
          <div className="playback-right"><span className={'status-tag' + (head?.playing ? ' running' : '')}><i/>{!online ? 'Reconnecting' : history || scrub !== null ? 'Viewing history' : complete ? completionLabel : head?.playing ? 'Playing' : 'Paused'}</span>
            {!chronicle && settled === undefined && <button className="button ghost event-btn" onClick={() => showModal('event')} disabled={run.mode === 'recorded' || !!head?.playing || !!head?.frontier || !!history || busy || complete} title={run.mode === 'recorded' ? 'Fork the recording to inject events' : 'Schedule a local event'}><Zap size={15}/> Inject event</button>}</div></div>
          <div className="scrubber"><History size={14}/><label htmlFor="scene-history">Scene history</label><input id="scene-history" type="range" min={run.first} max={Math.max(run.first, head?.revision ?? run.head)} value={at} disabled={(head?.revision ?? 0) === run.first} onChange={event => void seek(event.target.valueAsNumber)} style={{ '--seek': ((at - run.first) / Math.max(1, (head?.revision ?? run.head) - run.first) * 100) + '%' } as React.CSSProperties}/>
            <span className="mono">{sceneNumber(at)} / {sceneNumber(head?.revision ?? run.head)}</span>{scrub !== null && <button className="text-button" onClick={() => void seek(head?.revision ?? run.head)}>Latest</button>}</div>
        </section>
        <div className="study-status">
          <div><strong>Observation window</strong><span>{atHead && complete ? completionLabel : 'Scheduled to end ' + scenarioTime}{atHead && settled !== undefined && projection.frontier?.pause === 'spend_cap' ? ' · stopped early at its spending cap' : ''}</span></div>
          {run.mode === 'recorded' && <div className="study-actions">
            <span>This recording uses zero OpenAI requests.</span>
            {connector?.state === 'ready' && (!atHead || !complete) && projection.world.minute < projection.world.horizon &&
              <button className="button" onClick={() => showModal('fork', 'live')}>Fork into live run</button>}
            <button className="button" onClick={() => connector?.state === 'ready' ? showModal('new', 'live') : showModal('provider')}>{setupLabel}</button>
          </div>}
          {run.mode === 'live' && <div className="study-actions">
            {usage?.run && <span>{usage.run.attempted} / {usage.run.limit} run requests</span>}
            {settled !== undefined && <button className="button" onClick={() => setCapOpen(open => !open)}>Spending cap{usage?.run?.spendCap !== undefined ? ' ' + dollars(usage.run.spendCap) : ''}</button>}
            {liveBlocked && settled !== undefined && dialog !== 'provider' && <span className="study-provider" role="status"><KeyRound size={13}/> {connector?.detail ?? 'Verify the OpenAI connection before authorizing live scenes.'}</span>}
            {liveBlocked && <button className="button" onClick={() => showModal('provider')}>{setupLabel}</button>}
          </div>}
        </div>
        {liveBlocked && settled === undefined && dialog !== 'provider' && <div className="notice" role="status"><KeyRound size={16}/> {connector?.detail ?? 'Verify the OpenAI connection before authorizing live scenes.'}</div>}
        {settled === undefined && <WorldStatus projection={projection}/>}
        {fixtures && !!projection.frontier?.deferred && <div className="frontier-actions"><button className="button" disabled={busy} onClick={() => void step(true)}>Continue with routines</button></div>}
        {!fixtures && atHead && !!projection.frontier?.deferred && !(settled !== undefined && liveBlocked) && <div className="frontier-actions">
          <button className="button" onClick={() => showModal('provider')}>Connection and limits</button>
        </div>}
        {settled !== undefined ? <SettlementView key={active} save={active} revision={projection.revision} world={projection.world} run={run} usage={usage}
          pause={atHead ? projection.frontier?.pause : undefined} pauseText={projection.frontier?.deferred}
          watching={!!head?.playing && atHead} fixtures={fixtures} capOpen={capOpen} closeCap={() => setCapOpen(false)}
          resume={async () => { await refreshUsage(); await playback(); }}
          forked={async branch => { await refreshSaves(); await openSave(branch.id); setNotice(branch.label + ' is ready and paused.'); }}/> : chronicle ? <div className="chronicle-grid">
          <Suspense fallback={<div className="panel map-placeholder"><LoaderCircle className="spin" size={21}/><span>Loading settlement snapshot</span></div>}>
            <MapView world={projection.world} key={active} revision={projection.revision} animate={atHead} pace={pace} inspect={inspect}
              events={projection.events.filter(event => event.scene === projection.revision)}/>
          </Suspense>
          <ChronicleOverview chronicle={chronicle} moments={projection.events} seek={seek}/>
        </div> : <>
          <div className="primary-grid"><NetworkView world={projection.world} selection={selection} inspect={inspect}/><Suspense fallback={<div className="panel map-placeholder"><LoaderCircle className="spin" size={21}/><span>Loading world map</span></div>}><MapView world={projection.world} key={active} revision={projection.revision} animate={!history && scrub === null} pace={pace} inspect={inspect}/></Suspense></div>
          {projection.world.engine && <Milestones projection={projection} inspect={inspect}/>}
          <CollaborationThreads projection={projection} inspect={inspect}/>
        </>}
        {settled === undefined && <div className="secondary-grid"><Timeline key={active} projection={projection} selected={selection} inspect={inspect}/><div className="inspector-wrap" ref={inspector}><Inspector projection={projection} selected={selection} inspect={inspect} clear={() => setSelection(null)}/></div></div>}
        <footer className="workspace-footer"><div>{!chronicle && settled === undefined && <span><CloudRain size={14}/>{projection.world.weather === 'rain' ? 'Rain active' : projection.world.weather === 'warning' ? 'Rain warning' : 'Weather clear'}</span>}<span className="mono">HASH {projection.hash.slice(0, 10)}</span>
          {usage && <button className="text-button" onClick={() => showModal('provider')}>{usage.attempted} / {usage.limit} requests · {dollars(usage.confirmed)} est.</button>}</div>
          <div><button className="text-button" onClick={() => void verify()}><History size={14}/> Verify replay</button><button className="text-button"
            disabled={projection.world.minute >= projection.world.horizon || chronicle?.collapseYear != null}
            title="Fork a playable snapshot"
            onClick={() => showModal('fork')}><GitFork size={14}/> Fork scene</button><a className="text-button" href={'/api/v1' + scoped() + '/export'}><Download size={14}/> Export</a></div></footer>
      </>}
    </main>
    {notice && <div className="toast" role="status"><CircleCheck size={16}/>{notice}</div>}
    {dialog === 'new' && <RunDialog close={() => setDialog(null)} create={create} busy={busy} error={error} initialMode={initialMode} fixtures={fixtures} societyVersion={societyVersion}/>}
    {dialog === 'variant' && run && <RunDialog close={() => setDialog(null)} template={run} create={create} busy={busy} error={error} initialMode="live" fixtures={fixtures} societyVersion={societyVersion}/>}
    {dialog === 'fork' && projection && <RunDialog close={() => setDialog(null)} source={projection} create={create} busy={busy} error={error} initialMode={initialMode} fixtures={fixtures} societyVersion={societyVersion}/>}
    {dialog === 'provider' && <ProviderDialog connector={connector} usage={usage} close={() => setDialog(null)} command={connection} smoke={fixtures ? smokeConnection : undefined} busy={connectionBusy} error={error}/>}
    {dialog === 'event' && projection && <EventDialog sites={Object.values(projection.world.sites)} close={() => setDialog(null)} live={run?.mode === 'live'} busy={busy} error={error} submit={inject}/>}
  </>;
}

/** The studio on a public server opens only with `?dev=1`; visitors go to "Start your own" instead. */
function StudioGate({ children }: { children: React.ReactNode }) {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  useEffect(() => { ensureSession().then(() => setAllowed(!isPublic() || developerFlag())).catch(() => setAllowed(true)); }, []);
  useEffect(() => { if (allowed === false) navigate('#/create'); }, [allowed]);
  return allowed ? <>{children}</> : null;
}

/** The static gallery (VITE_STATIC=1): the gallery and run pages; "Start your own" and the studio explain how to run the full app. */
function StaticRoot() {
  const route = useRoute();
  if (route.page === 'run') return <RunPage key={route.id} id={route.id}/>;
  if (route.page === 'create' || route.page === 'studio') return <StaticOnlyPage/>;
  return <Gallery/>;
}
/** Routes: the gallery (`#/`), a public run page (`#/run/<id>`), "Start your own" (`#/create`), and the studio (`#/studio[/<id>]`). */
function FullRoot() {
  const route = useRoute();
  if (route.page === 'run') return <RunPage key={route.id} id={route.id}/>;
  if (route.page === 'create') return <CreatePage/>;
  if (route.page === 'bench' || route.page === 'bench-model' || route.page === 'bench-compare') return <Suspense fallback={null}><BenchPages route={route}/></Suspense>;
  if (route.page === 'studio') {
    // Opening a run in the studio from a run page: the studio opens the run this tab last had open.
    if (route.id) { try { sessionStorage.setItem('civil:save', route.id); } catch { /* The studio opens its default run. */ } }
    return <StudioGate><App key={route.id ?? ''}/></StudioGate>;
  }
  return <Gallery/>;
}
applyTheme(storedTheme());
// A static build never references the studio, the create page or their key forms, so they are left out of its bundle.
const Root = staticSite ? StaticRoot : FullRoot;
createRoot(document.getElementById('root')!).render(<Root/>);
