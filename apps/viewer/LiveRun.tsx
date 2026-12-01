import { CirclePause, CirclePlay, CircleAlert, LoaderCircle, Radio, Wallet } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ProjectionStatus, Run, Usage } from '../../packages/contracts/index.ts';
import { isPublic, raiseSpendCap, read, send, settlementFeed, stream } from './api.ts';
import type { FeedResponse } from './api.ts';
import { capIssue, durationRange, estimateRun, money, suggestedRaise } from './create.ts';
import { KeyConnect, useVisitor } from './KeyConnect.tsx';
import type { Spend } from './KeyConnect.tsx';
import { prose } from './display.ts';
import { seasonNames } from './play.ts';

// A visitor's live run on the public run page: the years stream in as they are written (the run's event stream says a
// scene landed; the feed route returns the new scenes and their moments), with play and pause, the spend meter, and a
// clear stop at the cap with a way to raise it. Only the run's own session can play it; the server enforces that.

type Status = Pick<ProjectionStatus, 'revision' | 'playing' | 'activeViewer' | 'frontier' | 'complete' | 'completionReason'>;
type Arrival = { scene: number; year: number; season: number; moments: { id: string; record: string; title: string; kind: string }[] };
const fail = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;
/** The page follows the head at most this often (each move reloads the year's places and people). */
const headEvery = 1500;

export function LivePanel({ run, headYear, horizon, follow, autoplay, open }: {
  run: Run; headYear: number; horizon: number; follow: (head: number) => void; autoplay: boolean; open: (record: string, year: number) => void;
}) {
  const visitor = useVisitor();
  const [status, setStatus] = useState<Status | null>(null);
  const [usage, setUsage] = useState<(Usage & { visitor?: Spend }) | null>(null);
  const [arrivals, setArrivals] = useState<Arrival[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [raise, setRaise] = useState<number | null>(null);
  const [capDraft, setCapDraft] = useState<number | null>(null);
  const [wanted, setWanted] = useState(autoplay);
  const viewer = useRef(crypto.randomUUID());
  const generation = useRef(0);
  const through = useRef(run.head);
  const followed = useRef({ at: 0, timer: 0 });
  const hosted = isPublic();
  const ready = visitor.connector?.state === 'ready';
  const mine = !!status?.playing && status.activeViewer === viewer.current;
  const pause = status?.frontier?.pause ?? null;
  const atCap = !mine && pause === 'spend_cap';
  const complete = !!status?.complete;

  // ---------------------------------------------------------------- the stream and the feed
  useEffect(() => {
    let current = true;
    const take = (event: MessageEvent) => {
      if (!current) return;
      const value = JSON.parse(event.data) as Status;
      setStatus({ revision: value.revision, playing: value.playing, activeViewer: value.activeViewer, frontier: value.frontier, complete: value.complete, completionReason: value.completionReason });
    };
    const events = stream('/saves/' + encodeURIComponent(run.id) + '/stream?viewer=' + viewer.current);
    for (const name of ['status', 'scene', 'projection']) events.addEventListener(name, take as EventListener);
    read<Status>('/saves/' + encodeURIComponent(run.id) + '/status').then(value => { if (current) setStatus(previous => previous ?? value); }).catch(() => {});
    return () => { current = false; events.close(); window.clearTimeout(followed.current.timer); };
  }, [run.id]);
  useEffect(() => {
    if (!status || status.revision <= through.current) return;
    let current = true;
    void (async () => {
      let feed: FeedResponse | null = null;
      try {
        do {
          feed = await settlementFeed(run.id, through.current);
          if (!current) return;
          through.current = Math.max(through.current, feed.through);
          const landed = feed.scenes.map(scene => ({ scene: scene.number, year: scene.year, season: scene.season,
            moments: scene.markers.map(marker => ({ id: marker.id, record: marker.record, title: prose(marker.title), kind: marker.kind })) }));
          setArrivals(previous => {
            // Rounds within a season land as separate scenes: show one row per season, with its moments together.
            const rows = [...landed.reverse(), ...previous];
            const merged: Arrival[] = [];
            for (const row of rows) {
              const same = merged.find(item => item.year === row.year && item.season === row.season);
              if (same) same.moments = [...same.moments, ...row.moments.filter(moment => !same.moments.some(item => item.id === moment.id))];
              else merged.push({ ...row, moments: [...row.moments] });
            }
            return merged.slice(0, 24);
          });
        } while (feed.more && current);
      } catch { return; }
      // Follow the head, at most every `headEvery` ms (with a trailing update so the last year always shows).
      const now = Date.now(), wait = Math.max(0, followed.current.at + headEvery - now);
      window.clearTimeout(followed.current.timer);
      followed.current.timer = window.setTimeout(() => { followed.current.at = Date.now(); follow(through.current); }, wait);
      read<Usage & { visitor?: Spend }>('/usage?run=' + encodeURIComponent(run.id)).then(value => { if (current) setUsage(value); }).catch(() => {});
    })();
    return () => { current = false; };
  }, [status?.revision]);
  useEffect(() => { read<Usage & { visitor?: Spend }>('/usage?run=' + encodeURIComponent(run.id)).then(setUsage).catch(() => {}); }, [run.id, pause, complete]);

  // ---------------------------------------------------------------- playback (the server plays while this tab renews)
  const command = (action: 'play' | 'pause' | 'renew', visible = true) =>
    send('/saves/' + encodeURIComponent(run.id) + '/playback', { viewer: viewer.current, generation: action === 'renew' ? generation.current : ++generation.current, visible, action, ...(action === 'play' ? { pace: 300 } : {}) }, action === 'pause' && !visible);
  async function play() {
    setError(''); setWanted(true);
    if (!ready) return;
    try { await command('play'); } catch (failure) { setWanted(false); setError(fail(failure, 'The run could not start.')); }
  }
  async function stop() {
    setWanted(false);
    try { await command('pause'); } catch (failure) { setError(fail(failure, 'The run could not pause.')); }
  }
  // Start when asked (a new run opens playing), and once the key is ready.
  useEffect(() => { if (wanted && ready && status && !status.playing && !status.complete && !atCap && !document.hidden) void play(); }, [ready, !!status, status?.complete]);
  useEffect(() => {
    if (!mine) return;
    const timer = window.setInterval(() => { if (!document.hidden) void command('renew').catch(() => {}); }, 3000);
    return () => window.clearInterval(timer);
  }, [mine]);
  // The server plays only for a visible viewer: pause in the background, pick up again on return.
  useEffect(() => {
    const change = () => {
      if (document.hidden && mine) void command('pause', false).catch(() => {});
      else if (!document.hidden && wanted && ready && !complete && !atCap) void play();
    };
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  });
  // A run that stopped on its own (the cap, the key) is no longer wanted until the visitor acts.
  useEffect(() => { if (status && !status.playing && pause) setWanted(false); }, [status?.playing, pause]);

  // ---------------------------------------------------------------- the cap
  const spent = hosted ? usage?.visitor?.spent ?? visitor.spend?.spent ?? 0 : usage?.run?.spend ?? 0;
  const capMicro = hosted ? usage?.visitor?.spendCap ?? visitor.spend?.spendCap ?? 0 : usage?.run?.spendCap ?? 0;
  const runSpend = usage?.run?.spend ?? 0;
  const yearsLeft = Math.max(0, horizon - headYear);
  const suggestion = suggestedRaise(capMicro / 1e6, yearsLeft, visitor.limits);
  const raiseTo = raise ?? suggestion;
  const raiseProblem = Number.isFinite(raiseTo) && raiseTo * 1e6 <= capMicro ? 'Choose a cap above ' + money(capMicro / 1e6) + '.' : capIssue(raiseTo, visitor.limits);
  async function applyCap(dollars: number, resume: boolean) {
    const problem = Number.isFinite(dollars) && dollars * 1e6 <= capMicro ? 'Choose a cap above ' + money(capMicro / 1e6) + '.' : capIssue(dollars, visitor.limits);
    if (busy) return;
    if (problem) { setError(problem); return; }
    setBusy(true); setError('');
    try {
      const micro = Math.round(dollars * 1e6);
      if (hosted) visitor.setSpend(await send<Spend>('/provider/spend-cap', { spendCap: micro }));
      const runCap = usage?.run?.spendCap;
      if (runCap === undefined || runCap < micro) setUsage(await raiseSpendCap(run.id, micro) as Usage & { visitor?: Spend });
      setUsage(await read<Usage & { visitor?: Spend }>('/usage?run=' + encodeURIComponent(run.id)));
      setRaise(null); setCapDraft(null);
      if (resume) await play();
    } catch (failure) { setError(fail(failure, 'The cap could not be raised.')); } finally { setBusy(false); }
  }
  const share = capMicro > 0 ? Math.min(1, spent / capMicro) : 0;
  const remaining = estimateRun(yearsLeft);
  const stateLabel = complete ? 'Finished' : mine ? 'Generating' : atCap ? 'Paused at your cap' : pause === 'provider' || (!ready && visitor.connector) ? 'Waiting for your key' : status?.playing ? 'Generating in another tab' : 'Paused';
  const state = complete ? 'complete' : mine || status?.playing ? 'playing' : atCap ? 'cap' : 'paused';

  return <section className="pv-live" aria-label="Live run" data-state={state} data-revision={status?.revision ?? run.head}>
    <div className="pv-live-head">
      <span className="pv-live-dot" aria-hidden="true">{state === 'playing' ? <Radio size={15}/> : null}</span>
      <div className="pv-live-title"><strong role="status">{stateLabel}</strong>
        <small>Year {headYear} of {horizon}{!complete && yearsLeft > 0 ? ' · about ' + durationRange(remaining.minutes).replace(/^about /, '') + ' left at full speed' : ''}</small></div>
      <div className="pv-live-actions">
        {!complete && (mine ? <button type="button" className="pv-button subtle" onClick={() => void stop()}><CirclePause size={15}/> Pause</button>
          : <button type="button" className="pv-button" disabled={!ready || atCap || !status || !!status.playing} onClick={() => void play()}><CirclePlay size={15}/> {status && status.revision > run.first ? 'Resume' : 'Start'}</button>)}
      </div>
    </div>
    <div className="pv-meter" aria-label="Spending" role="meter" aria-valuemin={0} aria-valuemax={capMicro} aria-valuenow={spent} aria-valuetext={money(spent / 1e6) + ' of ' + money(capMicro / 1e6)}>
      <div className="pv-meter-bar"><span style={{ width: (share * 100).toFixed(1) + '%' }} data-full={share >= 0.98 || atCap ? 'true' : undefined}/></div>
      <div className="pv-meter-text"><Wallet size={13}/><span><strong data-spent={spent}>{money(spent / 1e6)}</strong> of your {money(capMicro / 1e6)} cap{hosted && runSpend !== spent ? ' · this run ' + money(runSpend / 1e6) : ''}</span>
        {!atCap && !complete && <details className="pv-cap-edit"><summary>Change cap</summary>
          <form noValidate onSubmit={event => { event.preventDefault(); void applyCap(capDraft ?? suggestion, false); }}>
            <span className="pv-money"><span aria-hidden="true">$</span><input type="number" aria-label="New cap in US dollars" min={0.1} max={visitor.limits.maxDollars} step={0.01} value={capDraft ?? suggestion}
              onChange={event => setCapDraft(event.target.valueAsNumber)}/></span>
            <button className="pv-button subtle" disabled={busy}>Set</button></form></details>}
      </div>
    </div>
    {atCap && <form noValidate className="pv-cap-stop" role="alert" aria-label="Paused at your cap" onSubmit={event => { event.preventDefault(); void applyCap(raiseTo, true); }}>
      <div><strong>Paused at your {money(capMicro / 1e6)} cap</strong><p>The next call would have passed it, so nothing more was spent. Raise the cap to carry on from year {headYear}; the rest of the run is estimated at {money(remaining.dollars.low)}–{money(remaining.dollars.high)}.</p></div>
      <label className="pv-field"><span>New cap</span><span className="pv-money"><span aria-hidden="true">$</span>
        <input type="number" aria-label="Raised cap in US dollars" min={0.1} max={visitor.limits.maxDollars} step={0.01} value={Number.isFinite(raiseTo) ? raiseTo : ''} onChange={event => setRaise(event.target.valueAsNumber)}/></span></label>
      <button className="pv-button" disabled={busy || !!raiseProblem || !ready}>{busy ? <LoaderCircle className="spin" size={14}/> : <CirclePlay size={14}/>} Raise cap and continue</button>
      {raiseProblem && <small className="pv-dim">{raiseProblem}</small>}
    </form>}
    {!ready && visitor.connector && !complete && <div className="pv-live-key"><p>{pause === 'provider' ? 'The run stopped because your key is no longer connected.' : 'Connect your key to keep generating.'} It was dropped when the tab reloaded or sat idle; nothing was lost.</p>
      <KeyConnect visitor={visitor} cap={capMicro / 1e6 || visitor.limits.defaultDollars} setCap={() => {}} compact/></div>}
    {status?.frontier?.deferred && !atCap && pause && pause !== 'provider' && !complete && <p className="pv-inline-note">{pauseText(pause)}</p>}
    {error && <p className="pv-inline-error" role="alert"><CircleAlert size={15}/>{error}</p>}
    {arrivals.length > 0 && <ol className="pv-arrivals" aria-label="New years">{arrivals.slice(0, 6).map(item => <li key={item.scene} data-scene={item.scene}>
      <span className="pv-when">Year {item.year}, {seasonNames[item.season % 4]}</span>
      {item.moments.length ? item.moments.slice(0, 2).map(moment => <button type="button" className="pv-link" key={moment.id} onClick={() => open(moment.record, item.year)}>{moment.title}</button>)
        : <span className="pv-dim">A quiet season</span>}</li>)}</ol>}
  </section>;
}
function pauseText(pause: string) {
  if (pause === 'request_cap') return 'Paused: this run reached its request limit or the per-minute call limit. It can go on in a moment.';
  if (pause === 'envelope') return 'Paused: this era’s share of the budget is spent. Resume to go on.';
  return 'Paused. Resume to go on.';
}
