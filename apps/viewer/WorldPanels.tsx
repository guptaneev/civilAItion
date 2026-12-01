import { BookMarked, Clapperboard, Lock, Radio, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { BeatView, CodexKindView, CodexResponse, FeedResponse, LawsResponse } from './api.ts';
import { settlementFeed } from './api.ts';
import { label, prose } from './display.ts';
import { beatCategoryLabels, beatsUpTo, filterBeats, kindVariation } from './play.ts';

// Stream D panels: "How this world works" (the codex), "Still hardcoded" (the laws inventory), story beats on the
// timeline, and the live feed of new scenes. All read-only; everything shown comes from the records.

const amounts = (list: { resource: string; amount: number }[]) => list.length ? list.map(item => item.amount + ' ' + item.resource).join(', ') : 'nothing';

function KindRow({ kind, play }: { kind: CodexKindView; play: (id: string) => void }) {
  const variation = kindVariation(kind.name, kind.description ?? '');
  return <li data-kind={kind.id} data-family={kind.renderFamily}>
    <div className="codex-kind-head"><strong>{kind.name}</strong><span className="codex-chip">{label(kind.renderFamily)}</span>
      <span className="codex-chip subtle">{variation.roof} roof · {variation.decoration}</span>
      <button type="button" className="text-button" aria-label={'Play moment for ' + kind.name} onClick={() => play(kind.id)}><Clapperboard size={12}/> Play</button></div>
    {kind.description && <p className="codex-description">{kind.description}</p>}
    <dl className="codex-facts">
      <dt>Inputs / season</dt><dd>{amounts(kind.inputs)}</dd>
      <dt>Outputs / season</dt><dd>{amounts(kind.outputs)}</dd>
      <dt>Cost</dt><dd>{amounts(kind.cost)} · {kind.labor} labor · {kind.seasons} seasons</dd>
      <dt>Upkeep</dt><dd>{amounts(kind.upkeep)} a year · wear {kind.wear}</dd>
      {kind.relieves.length > 0 && <><dt>Relieves</dt><dd>{kind.relieves.join(', ')}</dd></>}
      {kind.holds.length > 0 && <><dt>Holds</dt><dd>{kind.holds.join(', ')} (capacity {kind.capacity})</dd></>}
      <dt>Places</dt><dd>{kind.standing} standing of {kind.places}</dd>
      <dt>Created by</dt><dd>{prose(kind.createdByText)} · v{kind.version}</dd>
    </dl>
  </li>;
}

/** "How this world works": resources, kinds with inputs and outputs, techniques, and revisions with the action behind each. */
export function CodexPanel({ codex, error, play, open }: { codex: CodexResponse | null; error: string; play: (kind: string) => void; open: (record: string) => void }) {
  return <section className="panel place-panel codex-panel" aria-label="How this world works">
    <div className="panel-heading"><div className="panel-title"><BookMarked size={17}/><div><h2>How this world works</h2>
      <p>{codex ? 'Year ' + codex.year + ' · ' + codex.kinds.length + ' kinds · ' + codex.resources.length + ' resources' : 'Loading the codex'}</p></div></div></div>
    <div className="place-body">
      {error && <p className="place-summary">{error}</p>}
      {codex && !codex.kinds.length && !codex.resources.length && <p className="place-summary">This run has no codex yet (it predates the world codex, or the world has written nothing).</p>}
      {codex && codex.kinds.length > 0 && <><h3 className="codex-heading">Kinds of place</h3><ul className="codex-list">{codex.kinds.map(kind => <KindRow key={kind.id} kind={kind} play={play}/>)}</ul></>}
      {codex && codex.resources.length > 0 && <><h3 className="codex-heading">Resources</h3><ul className="codex-list compact">{codex.resources.map(resource => <li key={resource.id} data-resource={resource.id}>
        <strong>{resource.name}</strong> <span>{resource.zones.length ? 'found in ' + resource.zones.join(', ') : 'only made'}{resource.regrowth ? ' · regrows ' + resource.regrowth + '/season' : ''}{resource.spoilage ? ' · spoils ' + Math.round(resource.spoilage * 100) + '%' : ''}</span>
        <small>{prose(resource.createdByText)}</small></li>)}</ul></>}
      {codex && codex.techniques.length > 0 && <><h3 className="codex-heading">Techniques</h3><ul className="codex-list compact">{codex.techniques.map(technique => <li key={technique.id} data-technique={technique.id}>
        <strong>{technique.name}</strong> <span>{[technique.unlocks.length ? 'unlocks ' + technique.unlocks.join(', ') : '', technique.improves.kinds.length || technique.improves.skills.length ? 'improves ' + [...technique.improves.kinds, ...technique.improves.skills].join(', ') : ''].filter(Boolean).join(' · ')}</span>
        <small>{prose(technique.createdByText)}</small></li>)}</ul></>}
      {codex && codex.revisions.length > 0 && <><h3 className="codex-heading">Revisions</h3><ol className="codex-list compact">{codex.revisions.map(revision => <li key={revision.id} data-revision={revision.id}>
        <span>Year {revision.year}: {revision.change} {revision.name} (v{revision.version})</span>
        {revision.byRecord ? <button type="button" className="text-button" onClick={() => open(revision.byRecord!)}>{prose(revision.byText)}</button> : <small>{prose(revision.byText)}</small>}
        {revision.reason && <small> · {prose(revision.reason)}</small>}</li>)}</ol></>}
    </div>
  </section>;
}

/** The read-only inventory of fixed rules: every Law and Plumbing row, and a count of what is still hardcoded. */
export function LawsPanel({ laws, error }: { laws: LawsResponse | null; error: string }) {
  const [all, setAll] = useState(false);
  const rows = laws?.rows.filter(row => all || /^(law|plumbing)/i.test(row.status.replace(/\*\*/g, ''))) ?? [];
  return <section className="panel place-panel laws-panel" aria-label="Still hardcoded">
    <div className="panel-heading"><div className="panel-title"><Lock size={17}/><div><h2>Still hardcoded</h2>
      <p>{laws ? Object.entries(laws.counts).map(([key, count]) => count + ' ' + key).join(' · ') : 'Loading the inventory'}</p></div></div></div>
    <div className="place-body">
      {error && <p className="place-summary">{error}</p>}
      <p className="place-summary">Fixed rules of this world, kept on purpose, from docs/hardcoded-rules.md. Read-only.</p>
      <label className="check"><input type="checkbox" checked={all} onChange={event => setAll(event.target.checked)}/> Also show rows still waiting to move to the world or residents</label>
      <table className="laws-table"><thead><tr><th>#</th><th>Rule</th><th>Owner</th><th>Status</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id} data-law={row.id}><td>{row.id}</td><td>{row.rule}</td><td>{row.owner}</td><td>{row.status}</td></tr>)}</tbody></table>
    </div>
  </section>;
}

/** Story beats along the timeline, filterable by category; clicking one jumps to its year and plays its moment. */
/**
 * Story beats on the run's timeline. The dots cover the whole run (later ones dimmed); the list follows the year
 * slider: the latest beats up to the selected year, so at year 50 it does not open on year-76 beats.
 */
export function BeatTimeline({ beats, max, year, open }: { beats: BeatView[] | null; max: number; year?: number; open: (beat: BeatView) => void }) {
  const [off, setOff] = useState<Set<string>>(new Set());
  const categories = Object.keys(beatCategoryLabels);
  const shown = useMemo(() => filterBeats(beats ?? [], off), [beats, off]);
  const upTo = useMemo(() => year === undefined ? shown : beatsUpTo(shown, year), [shown, year]);
  return <section className="panel beat-timeline" aria-label="Story beats">
    <div className="beat-top"><span className="panel-title"><Sparkles size={15}/><strong>Story beats</strong><small>{beats ? (year === undefined ? shown.length + ' of ' + beats.length : upTo.length + ' by year ' + year + ' · ' + shown.length + ' in the run') : 'loading'}</small></span>
      <div className="beat-filters" role="group" aria-label="Beat filters">{categories.map(category => <button type="button" key={category} className={'beat-chip beat-' + category}
        aria-pressed={!off.has(category)} onClick={() => setOff(previous => { const next = new Set(previous); if (next.has(category)) next.delete(category); else next.add(category); return next; })}>
        {beatCategoryLabels[category]} {beats ? '(' + beats.filter(beat => beat.category === category).length + ')' : ''}</button>)}</div></div>
    {beats && !beats.length && <p className="place-summary">No story beats are detected yet.</p>}
    <div className="beat-track">{year !== undefined && <span className="beat-now" style={{ left: (max <= 0 ? 0 : Math.min(100, year / max * 100)) + '%' }} aria-hidden="true"/>}{shown.map(beat => <button type="button" key={beat.id} className={'beat-dot beat-' + beat.category} data-beat={beat.id} data-category={beat.category} data-later={year !== undefined && beat.year > year}
      style={{ left: (max <= 0 ? 0 : Math.min(100, beat.year / max * 100)) + '%' }} title={'Year ' + beat.year + ' · ' + beat.kind + ': ' + beat.summary}
      aria-label={'Year ' + beat.year + ', ' + beat.kind + ': ' + beat.summary} onClick={() => open(beat)}/>)}</div>
    {year !== undefined && shown.length > 0 && !upTo.length && <p className="place-summary">No story beats by year {year} yet.</p>}
    {upTo.length > 0 && <ul className="beat-list" data-year={year}>{upTo.slice(-6).reverse().map(beat => <li key={beat.id}><button type="button" className="text-button" onClick={() => open(beat)}>
      <span className={'beat-swatch beat-' + beat.category}/> Year {beat.year} · {label(beat.kind)}: {beat.summary}</button></li>)}</ul>}
  </section>;
}

/**
 * Watching a run as it generates: polls GET /saves/:id/feed for scenes after the last one seen and lists their moments
 * and beats as they arrive. It polls only while `watching` (a live or playing run that has not finished).
 */
export function LiveFeed({ save, revision, watching, open }: { save: string; revision: number; watching: boolean; open: (record: string, year: number, moment?: string) => void }) {
  const [seen, setSeen] = useState(revision);
  const [items, setItems] = useState<{ key: string; year: number; text: string; record: string; moment?: string }[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!watching) return;
    let current = true, after = seen;
    const poll = async () => {
      try {
        const feed: FeedResponse = await settlementFeed(save, after);
        if (!current) return;
        if (feed.through > after) {
          after = feed.through;
          setSeen(feed.through);
          const fresh = [...feed.scenes.flatMap(scene => scene.markers.map(marker => ({ key: marker.id, year: marker.year, text: marker.title, record: marker.record, moment: marker.id }))),
            ...feed.beats.map(beat => ({ key: beat.id, year: beat.year, text: label(beat.kind) + ': ' + beat.summary, record: beat.id }))];
          // A beat the detector re-dates as it grows (a trade network) comes back on a later page, and an overlapping poll
          // can return a scene twice: keep each key once, newest first.
          setItems(previous => { const keys = new Set(fresh.map(item => item.key)); return [...fresh.reverse(), ...previous.filter(item => !keys.has(item.key))].slice(0, 30); });
        }
        setError('');
        if (feed.more) void poll();
      } catch (failure) { if (current) setError(failure instanceof Error ? failure.message : 'The feed could not load.'); }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 2000);
    return () => { current = false; window.clearInterval(timer); };
  }, [save, watching]);
  if (!watching && !items.length) return null;
  return <section className="panel live-feed" aria-label="Live feed" data-seen={seen}>
    <div className="beat-top"><span className="panel-title"><Radio size={15}/><strong>{watching ? 'Live' : 'Recently generated'}</strong><small>scene {seen}</small></span></div>
    {error && <p className="place-summary">{error}</p>}
    {!items.length ? <p className="place-summary">Waiting for the next scene…</p> : <ul className="beat-list">{items.map(item =>
      <li key={item.key}><button type="button" className="text-button" onClick={() => open(item.record, item.year, item.moment)}>Year {item.year} · {item.text}</button></li>)}</ul>}
  </section>;
}
