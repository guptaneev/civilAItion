import { ArrowLeft, LoaderCircle, Pause, Play, Info } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Brand, ThemeToggle } from './Gallery.tsx';
import { benchCells, benchFrame, cellLabel, numbersOf, residentsText, scenarioLabel, shown } from './bench.ts';
import type { BenchCell, BenchFrame, Numbers } from './bench.ts';
import { useReducedMotion } from './MomentPlayer.tsx';
import { householdMarkers, villagerLayout } from './play.ts';
import { whenLabel } from './settlement.ts';
import { YearSlider } from './YearSlider.tsx';
import './bench.css';

const SettlementMap = lazy(() => import('./SettlementMap.tsx'));
const message = (failure: unknown) => failure instanceof Error ? failure.message : 'Could not load.';

/** Loads one side's year; keeps the last frame on screen while the next loads (no flash), drops stale answers. */
function useFrame(cell: string, year: number) {
  const [state, setState] = useState<{ key: string; frame: BenchFrame | null; error: string }>({ key: '', frame: null, error: '' });
  useEffect(() => {
    if (!cell) return;
    const key = cell + '@' + year;
    let current = true;
    benchFrame(cell, year).then(frame => { if (current) setState({ key, frame, error: '' }); })
      .catch(failure => { if (current) setState(previous => ({ key, frame: previous.frame?.cell === cell ? previous.frame : null, error: message(failure) })); });
    return () => { current = false; };
  }, [cell, year]);
  return { ...state, ready: state.key === cell + '@' + year };
}

const rows: { key: keyof Numbers; label: string; tip: string }[] = [
  { key: 'living', label: 'People alive', tip: 'Residents alive in this year.' },
  { key: 'households', label: 'Households', tip: 'Households with someone still alive.' },
  { key: 'standing', label: 'Buildings standing', tip: 'Places that stand, not counting ruins or plans never built.' },
  { key: 'ruins', label: 'In ruins', tip: 'Places abandoned by this year.' },
  { key: 'peak', label: 'Peak population so far', tip: 'The most people alive at once up to this year.' },
  { key: 'generations', label: 'Generations so far', tip: 'The founders are the first generation.' },
  { key: 'born', label: 'Born so far', tip: 'Residents born after the founding, up to this year.' },
  { key: 'died', label: 'Died so far', tip: 'Residents who died up to this year.' },
];

function Side({ info, frame, error, year, tag }: { info: BenchCell; frame: BenchFrame | null; error: string; year: number; tag: string }) {
  const reduced = useReducedMotion();
  const layout = useMemo(() => {
    if (!frame) return { villagers: [], households: [] };
    const villagers = villagerLayout(frame.people.people, frame.people.households, frame.places.places, frame.zones ?? {});
    return { villagers, households: householdMarkers(frame.people.households, villagers, frame.places.places) };
  }, [frame]);
  return <section className="bn-side" aria-label={'Run ' + tag + ': ' + cellLabel(info)} data-side={tag} data-cell={info.id}>
    <div className="pv-hero bn-hero">
      <Suspense fallback={<div className="pv-hero-placeholder"><span><LoaderCircle className="spin" size={15}/> Loading map</span></div>}>
        {frame ? <SettlementMap variant="hero" places={frame.places.places} villagers={layout.villagers} households={layout.households} year={frame.year}
          subtitle={whenLabel(frame.year, frame.places.season)} selected={null} select={() => undefined} reducedMotion={reduced} season={frame.places.season} labels="key">
          <div className="pv-hero-title bn-title" data-occludes="">
            <p className="pv-kicker">{tag} · {scenarioLabel(info.scenario)} · seed {info.seed}</p>
            <h2>{residentsText(info)}</h2>
            <p className="pv-hero-year"><span className="pv-year-number">Year {frame.year}</span><span className="pv-era-name">{info.group.replace(/-/g, ' ')}</span></p>
          </div>
        </SettlementMap> : <div className="pv-hero-placeholder"><span>{error || <><LoaderCircle className="spin" size={15}/> Loading map</>}</span></div>}
      </Suspense>
    </div>
    {frame?.ended && <p className="bn-ended" role="status" data-ended={info.id}><Info size={14}/> This run ended at year {frame.endYear}. The map shows its last year, not year {year}.</p>}
    {error && <p className="bn-ended" role="alert">{error}</p>}
  </section>;
}

/** `#/bench/compare?a=<cell>&b=<cell>&year=`: two finished runs of one world, side by side at one shared year. */
export function BenchCompare({ a, b, year: initial }: { a: string; b: string; year: number | null }) {
  const [cells, setCells] = useState<BenchCell[] | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { document.title = 'civilAItion Bench · Compare'; benchCells().then(setCells).catch(failure => setError(message(failure))); }, []);
  const first = cells?.find(cell => cell.id === a) ?? null;
  const partners = useMemo(() => first && cells ? cells.filter(cell => cell.id !== first.id && cell.scenario === first.scenario && cell.seed === first.seed) : [], [cells, first]);
  const second = partners.find(cell => cell.id === b) ?? null;
  const both = first && second;
  const max = both ? Math.max(first.endYear, second.endYear) : 0;
  const [year, setYear] = useState<number | null>(initial);
  const at = Math.max(0, Math.min(year ?? (both ? Math.min(first.endYear, second.endYear) : 0), max));
  const [playing, setPlaying] = useState(false);
  const left = useFrame(both ? first.id : '', at), right = useFrame(both ? second.id : '', at);
  const settled = left.ready && right.ready;
  useEffect(() => { // The address keeps the year, so a moment can be linked.
    if (!both) return;
    history.replaceState(null, '', '#/bench/compare?a=' + encodeURIComponent(a) + '&b=' + encodeURIComponent(b) + '&year=' + at);
  }, [at, both, a, b]);
  useEffect(() => { // Play waits for both maps to show the year before it moves on.
    if (!playing || !settled) return;
    if (at >= max) { setPlaying(false); return; }
    const timer = setTimeout(() => setYear(at + 1), 900);
    return () => clearTimeout(timer);
  }, [playing, settled, at, max]);
  const choose = (side: 'a' | 'b', id: string) => {
    const next = side === 'a' ? { a: id, b: '' } : { a, b: id };
    if (side === 'a') { const world = cells?.find(cell => cell.id === id); const other = world && cells?.find(cell => cell.id !== id && cell.scenario === world.scenario && cell.seed === world.seed); next.b = other?.id ?? ''; }
    setPlaying(false);
    location.hash = '#/bench/compare?a=' + encodeURIComponent(next.a) + '&b=' + encodeURIComponent(next.b);
  };
  const figures = (frame: BenchFrame | null) => frame ? numbersOf(frame) : null;
  const leftNumbers = figures(left.frame), rightNumbers = figures(right.frame);
  const group = (cell: BenchCell) => cell.scenario + ' · seed ' + cell.seed;
  return <div className="pv pv-page bn-page">
    <header className="pv-topbar"><div className="pv-topbar-inner"><Brand/><span className="pv-spacer"/><a className="pv-ghost-button" href="#/bench"><ArrowLeft size={14}/> Bench</a><ThemeToggle/></div></header>
    <main className="bn-main">
      <section className="bn-intro">
        <p className="pv-kicker">civilAItion Bench v1</p>
        <h1>Same world, two sets of residents</h1>
        <p>Both settlements were founded from the same saved world. They differ only in who played the residents (or how they were prompted). Move the year and watch where they part.</p>
      </section>
      {error && <div className="pv-notice" role="alert">{error}</div>}
      {!cells && !error && <p className="pv-muted pv-center"><LoaderCircle className="spin" size={16}/> Loading finished runs…</p>}
      {cells && <form className="bn-pickers" onSubmit={event => event.preventDefault()} aria-label="Choose the two runs">
        <label>Run A<select value={first?.id ?? ''} onChange={event => choose('a', event.target.value)}>
          {!first && <option value="">Pick a finished run</option>}
          {cells.map(cell => <option key={cell.id} value={cell.id}>{cellLabel(cell)} · {group(cell)}</option>)}</select></label>
        <label>Run B <small>(same world as A)</small><select value={second?.id ?? ''} disabled={!first || !partners.length} onChange={event => choose('b', event.target.value)}>
          {!second && <option value="">{first ? partners.length ? 'Pick a run' : 'No other finished run of this world yet' : 'Pick run A first'}</option>}
          {partners.map(cell => <option key={cell.id} value={cell.id}>{cellLabel(cell)}</option>)}</select></label>
      </form>}
      {cells && !both && <div className="pv-empty bn-empty"><h2>{first ? 'Pick a second run' : 'Pick two finished runs'}</h2>
        <p>Only runs that finished are offered, and the second must start from the same world as the first: the same scenario and the same seed. {cells.length === 0 ? 'No run has finished yet.' : ''}</p></div>}
      {both && <>
        <div className="bn-controls">
          <button type="button" className="pv-play" aria-pressed={playing} onClick={() => { if (!playing && at >= max) setYear(0); setPlaying(!playing); }}>
            {playing ? <><Pause size={15}/> Pause</> : <><Play size={15}/> Play</>}</button>
          <div className="bn-slider"><YearSlider year={at} max={max} ticks={[]} markers={[]} following={at >= max} change={next => { setPlaying(false); setYear(next); }} latest={() => { setPlaying(false); setYear(max); }}/></div>
        </div>
        <div className="bn-sides">
          <Side info={first} frame={left.frame} error={left.error} year={at} tag="A"/>
          <Side info={second} frame={right.frame} error={right.error} year={at} tag="B"/>
        </div>
        <section className="bn-numbers" aria-label={'Key numbers at year ' + at}>
          <table>
            <caption>Key numbers at year {at}</caption>
            <thead><tr><th scope="col">Measure</th><th scope="col">A · {residentsText(first)}{at > first.endYear ? ' (year ' + first.endYear + ', its last)' : ''}</th><th scope="col">B · {residentsText(second)}{at > second.endYear ? ' (year ' + second.endYear + ', its last)' : ''}</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.key} title={row.tip}><th scope="row">{row.label}</th>
              <td data-side="A">{leftNumbers && left.ready ? shown(leftNumbers[row.key]) : '—'}</td><td data-side="B">{rightNumbers && right.ready ? shown(rightNumbers[row.key]) : '—'}</td></tr>)}</tbody>
          </table>
          <p className="bn-note">A dash means the number is not available for that year. These are counts read from the recorded world, not scores: the leaderboard says what they are worth.</p>
        </section>
      </>}
    </main>
    <footer className="pv-footer"><span>civilAItion Bench · local pages, read from finished runs only.</span></footer>
  </div>;
}
