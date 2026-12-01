import { ArrowLeft, Clapperboard, Dice5, Landmark, LoaderCircle, MessageSquare, Wrench, X } from 'lucide-react';
import type { HistoryLine } from '../../packages/contracts/settlement.ts';
import { useEffect, useState } from 'react';
import { settlementPlace, settlementThread } from './api.ts';
import type { PlaceDetail, PlaceSummary, ThreadDetail } from './api.ts';
import { historyText, label, messageKindLabel, prose, roleLabel, statusLabel, termsText, threadTitle, tierLabel } from './display.ts';
export { historyText, termsText };
import { conditionLabel, oddsLabel, ownerLabel, whenLabel } from './settlement.ts';
import { neverStood } from './play.ts';
import type { PlaceHistoryExtra } from '../../packages/sim/settlement-history.ts';

const placeButton = (place: PlaceSummary, select: (id: string) => void, never = false) => <li key={place.id}>
  <button type="button" onClick={() => select(place.id)} data-place={place.id}><strong>{place.name}</strong>
    <span>{never ? 'Never built · given up' : label(place.archetype) + ' · ' + statusLabel(place.status) + ' · ' + conditionLabel(place.condition)}{place.threads ? ' · ' + place.threads + (place.threads === 1 ? ' discussion' : ' discussions') : ''}</span></button>
</li>;
/**
 * Places that stood (or are being built), then the plans given up before they stood folded under one disclosure: a live
 * run can leave dozens of abandoned attempts, and listing each as "Abandoned · 0% condition" buried what was built.
 */
export function PlaceList({ places, select }: { places: PlaceSummary[]; select: (id: string) => void }) {
  if (!places.length) return <div className="empty"><Landmark size={21}/><p>No places stand yet.</p><small>Step the run to see what the founders build.</small></div>;
  const built = places.filter(place => !neverStood(place)), unbuilt = places.filter(neverStood);
  return <>
    {built.length ? <ul className="place-list">{built.map(place => placeButton(place, select))}</ul> : <p className="place-summary">Nothing has been built yet.</p>}
    {unbuilt.length > 0 && <details className="unbuilt-plans" data-count={unbuilt.length}>
      <summary>{unbuilt.length} {unbuilt.length === 1 ? 'plan' : 'plans'} given up before {unbuilt.length === 1 ? 'it' : 'they'} stood</summary>
      <ul className="place-list">{unbuilt.map(place => placeButton(place, select, true))}</ul>
    </details>}
  </>;
}

/** When a linked thread opened (the place route adds `opened`), so retries of one topic can be told apart. */
const openedLabel = (thread: PlaceDetail['threads'][number] & { opened?: { year: number; season: number } }) => thread.opened ? whenLabel(thread.opened.year, thread.opened.season) + ' · ' : '';
/** Linked threads, highest locally computed significance first (the route already ranks them; this keeps the order stable). */
export const rankThreads = (threads: PlaceDetail['threads']) => [...threads].sort((a, b) => b.significance - a.significance || a.id.localeCompare(b.id));

export function PlaceHistoryView({ detail, openThread, momentFor, playMoment }: { detail: PlaceDetail; openThread: (id: string) => void;
  momentFor?: (line: HistoryLine) => string | undefined; playMoment?: (id: string) => void }) {
  const { place } = detail;
  const ranked = rankThreads(detail.threads);
  const rank = new Map(ranked.map((thread, index) => [thread.id, index]));
  const topics = new Map(detail.threads.map(thread => [thread.id, threadTitle(thread.topic)]));
  const byRank = (ids: string[]) => [...ids].sort((a, b) => (rank.get(a) ?? 99) - (rank.get(b) ?? 99));
  return <div className="place-history" data-place={place.id}>
    <p className="place-summary">{neverStood(place) ? 'A plan given up before it was built' : label(place.archetype) + ' · ' + statusLabel(place.status) + ' · ' + conditionLabel(place.condition) + ' · room for ' + place.capacity}
      {place.purpose && <><br/><span>{place.purpose}</span></>}</p>
    <section className="inspect-section"><h3>History</h3>
      <ol className="history-lines">{detail.history.map((line, index) => {
        const odds = oddsLabel(line);
        const moment = momentFor?.(line);
        return <li key={index} className={'history-line kind-' + line.kind}>
          <time>{whenLabel(line.year, line.season)}</time>
          <p>{historyText(line.text)}</p>
          {odds && <p className="history-odds" title="The chance the world gave this work, and how it turned out"><Dice5 size={13}/> {odds}{line.roll !== undefined && <small> · roll {line.roll}</small>}</p>}
          {moment && playMoment && <button type="button" className="text-button" data-moment={moment} onClick={() => playMoment(moment)}><Clapperboard size={12}/> Replay moment</button>}
          {line.threads.length > 0 && <p className="history-threads">{byRank(line.threads).map(thread =>
            <button type="button" className="text-button" key={thread} data-thread={thread} onClick={() => openThread(thread)}><MessageSquare size={12}/> {topics.get(thread) ?? thread}</button>)}</p>}
        </li>;
      })}</ol>
    </section>
    {detail.maintenance.length > 0 && <section className="inspect-section"><h3>Who kept it up</h3>
      <ul className="history-lines">{detail.maintenance.map((item, index) => <li key={index} className="history-line kind-maintained">
        <p><Wrench size={12}/> {prose(item.text)}</p>
        {item.agreement && <p className="history-threads"><button type="button" className="text-button" data-thread={item.agreement} onClick={() => openThread(item.agreement!)}>
          <MessageSquare size={12}/> {topics.get(item.agreement) ?? item.agreement}</button></p>}
      </li>)}</ul>
    </section>}
    {detail.rule && <section className="inspect-section"><h3>Who may use it</h3><p className="history-rule">{detail.rule.text}</p></section>}
    {detail.threads.length > 0 && <section className="inspect-section"><h3>The discussions behind it</h3>
      <ol className="history-lines ranked-threads">{ranked.map((thread, index) => <li key={thread.id} className={'history-line' + (index < 3 ? ' top-thread' : '')} data-rank={index + 1}>
        <span className="thread-rank">{index + 1}</span>
        <button type="button" className="text-button" data-thread={thread.id} onClick={() => openThread(thread.id)}><MessageSquare size={12}/> {threadTitle(thread.topic)}</button>
        <small title={'Ranked ' + thread.significance.toFixed(1) + ' by how much it shaped this place'}> {openedLabel(thread)}{roleLabel(thread.role)} · {statusLabel(thread.status).toLowerCase()} · {tierLabel(thread.tier)}</small>
      </li>)}</ol>
    </section>}
    {place.owners.length > 0 && <p className="place-summary">Belongs to: {((detail as PlaceDetail & Partial<PlaceHistoryExtra>).ownerNames ?? place.owners.map(ownerLabel)).join(', ')}</p>}
  </div>;
}

/**
 * How long a thread ran. Its round counter can stay at 1 for a dispute argued across many seasons (a 25-year claim
 * read "1 rounds"): say the years it spanned and how many messages it took instead.
 */
function threadSpan(thread: ThreadDetail['thread'], messages: number) {
  const from = thread.opened.year, to = thread.closed?.year ?? null;
  const span = to === null ? 'open since year ' + from : to === from ? 'year ' + from : 'years ' + from + ' to ' + to;
  return span + ' · ' + messages + (messages === 1 ? ' message' : ' messages');
}


export function ThreadView({ detail }: { detail: ThreadDetail }) {
  const name = (id: string) => detail.people[id] ?? id;
  const { thread } = detail;
  return <div className="thread-detail" data-thread={thread.id}>
    <p className="place-summary">{statusLabel(thread.status)} · {tierLabel(thread.tier)} · {threadSpan(thread, detail.messages.length)} · {thread.parties.map(name).join(', ')}</p>
    <section className="inspect-section"><h3>Messages</h3>
      <ol className="history-lines">{detail.messages.map(message => <li key={message.id} className={'history-line message-' + message.kind}>
        <time>{whenLabel(message.year, message.season)}</time>
        <p><strong>{message.kind === 'engine' ? 'The record' : name(message.from)}</strong> <small>{messageKindLabel(message.kind)}{(message as { restated?: number }).restated ? ' · said again ' + (message as { restated?: number }).restated + '×' : ''}</small></p>
        <p>{message.text}</p>
      </li>)}</ol>
    </section>
    <section className="inspect-section"><h3>What was on the table</h3>
      <ol className="history-lines">{detail.revisions.map(revision => <li key={revision.n} className="history-line">
        <time>Version {revision.n} · {whenLabel(revision.year, revision.season)}</time>
        <p>{termsText(revision.text)} <small>proposed by {name(revision.by)}</small></p>
      </li>)}</ol>
    </section>
    {Object.keys(detail.produced).length > 0 && <p className="place-summary">Led to {Object.keys(detail.produced).map(kind => ({ place: 'a building', project: 'building work', rule: 'a rule', seat: 'a council seat' } as Record<string, string>)[kind] ?? (/^[aeiou]/i.test(kind) ? 'an ' : 'a ') + kind.replace(/[_-]/g, ' ')).reduce((text, item, index, all) => text + (index === 0 ? '' : index === all.length - 1 ? ' and ' : ', ') + item, '')}.</p>}
  </div>;
}

/** Loads one place's history, and a thread from it on request. */
export function PlaceHistoryPanel({ save, place, at, close, thread: initialThread, momentFor, playMoment }: { save: string; place: string | null; at?: number; close: () => void;
  thread?: string; momentFor?: (line: HistoryLine) => string | undefined; playMoment?: (id: string) => void }) {
  const [detail, setDetail] = useState<PlaceDetail | null>(null);
  const [thread, setThread] = useState<ThreadDetail | null>(null);
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setDetail(null); setThread(null); setError('');
    if (!place) return;
    setLoading('place');
    settlementPlace(save, place, at).then(value => { if (current) setDetail(value); })
      .catch(failure => { if (current) setError(failure instanceof Error ? failure.message : 'The place could not load.'); })
      .finally(() => { if (current) setLoading(''); });
    return () => { current = false; };
  }, [save, place, at]);
  useEffect(() => { if (initialThread) openThread(initialThread); }, [save, initialThread, at]);
  function openThread(id: string) {
    setError(''); setLoading('thread');
    settlementThread(save, id, at).then(setThread)
      .catch(failure => setError(failure instanceof Error ? failure.message : 'The thread could not load.'))
      .finally(() => setLoading(''));
  }
  return <section className="panel place-panel" aria-label="Place history">
    <div className="panel-heading"><div className="panel-title">{thread ? <MessageSquare size={17}/> : <Landmark size={17}/>}<div>
      <h2>{thread ? threadTitle(thread.thread.topic) : detail?.place.name ?? 'Place'}</h2>
      <p>{thread ? 'Discussion · ' + thread.thread.id : 'Place history · ' + (place ?? '')}</p>
    </div></div>
      <span>{thread && place && <button type="button" className="icon-button ghost" aria-label="Back to place" onClick={() => setThread(null)}><ArrowLeft size={16}/></button>}
        <button type="button" className="icon-button ghost" aria-label="Close place history" onClick={close}><X size={16}/></button></span></div>
    <div className="place-body">
      {error && <div className="notice danger" role="alert">{error}</div>}
      {loading && <p className="place-summary"><LoaderCircle className="spin" size={15}/> Loading {loading}…</p>}
      {thread ? <ThreadView detail={thread}/> : detail && <PlaceHistoryView detail={detail} openThread={openThread} momentFor={momentFor} playMoment={playMoment}/>}
    </div>
  </section>;
}
