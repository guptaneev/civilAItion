import { BookOpen, Feather, UserCheck } from 'lucide-react';
import type { EraSummary } from '../../packages/contracts/settlement.ts';
import { prose } from './display.ts';

/** Link text a reader understands instead of the raw record id (the id stays on data-record). */
export const recordAction = (id: string) => id.startsWith('place:') ? 'Place history' : id.startsWith('thread:') ? 'Read the thread' : 'Play the moment';
/** A record link: places and threads open in the side panel; other records open their moments. */
export function RecordLink({ id, open, children }: { id: string; open: (id: string) => void; children?: React.ReactNode }) {
  return <button type="button" className="text-button record-link" data-record={id} onClick={() => open(id)}>{children ?? id}</button>;
}

/** The narrator numbers eras from 0 ("Era 1" for years 25 to 49) while the slider and headings count from 1: drop its prefix. */
export const narrationTitle = (title: string) => title.replace(/^\s*era\s+\d+\s*[:·.\-–—]\s*/i, '') || title;

const countLabels: [keyof EraSummary['counts'], string][] = [['built', 'built'], ['damaged', 'damaged'], ['abandoned', 'abandoned'], ['rules', 'rules agreed or changed'],
  ['threads', 'discussions'], ['births', 'born'], ['deaths', 'died'], ['successions', 'new council members'], ['events', 'outside events']];

/** Era summaries assembled locally from the records, with the optional narrator version (V4) and its citations. */
export function EraSummaries({ eras, current, open, jump }: { eras: EraSummary[]; current?: number; open: (id: string) => void; jump: (year: number) => void }) {
  if (!eras.length) return <p className="place-summary">No era is recorded yet.</p>;
  return <ol className="era-list">{eras.map(era => <li key={era.era} className="era-summary" data-era={era.era} aria-current={era.era === current ? 'true' : undefined}>
    <h3><button type="button" className="text-button" onClick={() => jump(era.from)}>Era {era.era + 1} · {era.title}</button> {!era.complete && <small>in progress</small>}</h3>
    <p className="era-counts">{countLabels.filter(([key]) => era.counts[key]).map(([key, text]) => <span key={key}>{era.counts[key]} {text}</span>)}</p>
    {era.narration && <div className="era-narration" data-narrated="true"><p><Feather size={12}/> <strong>{narrationTitle(prose(era.narration.title))}</strong></p><p>{prose(era.narration.summary)}</p>
      {era.narration.cites.length > 0 && <p className="history-threads">Cites {era.narration.cites.map(id => <RecordLink key={id} id={id} open={open}/>)}</p>}</div>}
    <p className="era-local">{prose(era.summary)}</p>
    <ul className="history-lines">{era.highlights.map((item, index) => <li key={item.record + '@' + item.year + '#' + index} className={'history-line kind-' + item.kind}>
      <time title={'Ranked ' + item.significance.toFixed(1) + ' by how much it changed the settlement'}>Year {item.year}</time>
      <p>{item.decided && <UserCheck size={12} aria-label="decided by the residents"/>} {prose(item.text)}</p>
      <p className="history-threads"><RecordLink id={item.record} open={open}>{recordAction(item.record)}</RecordLink></p>
    </li>)}</ul>
  </li>)}</ol>;
}

export function EraPanel({ eras, current, open, jump, error }: { eras: EraSummary[] | null; current?: number; open: (id: string) => void; jump: (year: number) => void; error?: string }) {
  return <section className="panel place-panel" aria-label="Era summaries">
    <div className="panel-heading"><div className="panel-title"><BookOpen size={17}/><div><h2>Eras</h2><p>Each era is about 25 years, roughly one generation</p></div></div></div>
    <div className="place-body">{error ? <p className="place-summary">{error}</p> : eras ? <EraSummaries eras={eras} current={current} open={open} jump={jump}/> : <p className="place-summary">Loading eras…</p>}</div>
  </section>;
}
