import { ArrowLeft, Dice5, Landmark, LoaderCircle, MessageSquare, Wrench, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { settlementPlace, settlementThread } from './api.ts';
import type { PlaceDetail, PlaceSummary, ThreadDetail } from './api.ts';
import { label } from './display.ts';
import { conditionLabel, oddsLabel, ownerLabel, whenLabel } from './settlement.ts';

export function PlaceList({ places, select }: { places: PlaceSummary[]; select: (id: string) => void }) {
  if (!places.length) return <div className="empty"><Landmark size={21}/><p>No places stand yet.</p><small>Step the run to see what the founders build.</small></div>;
  return <ul className="place-list">{places.map(place => <li key={place.id}>
    <button type="button" onClick={() => select(place.id)}><strong>{place.name}</strong>
      <span>{label(place.archetype)} · {label(place.status)} · {conditionLabel(place.condition)}{place.threads ? ' · ' + place.threads + ' threads' : ''}</span></button>
  </li>)}</ul>;
}

export function PlaceHistoryView({ detail, openThread }: { detail: PlaceDetail; openThread: (id: string) => void }) {
  const { place } = detail;
  const topics = new Map(detail.threads.map(thread => [thread.id, thread.topic]));
  return <div className="place-history" data-place={place.id}>
    <p className="place-summary">{label(place.archetype)} · {label(place.status)} · {conditionLabel(place.condition)} · capacity {place.capacity}
      {place.purpose && <><br/><span>{place.purpose}</span></>}</p>
    <section className="inspect-section"><h3>History</h3>
      <ol className="history-lines">{detail.history.map((line, index) => {
        const odds = oddsLabel(line);
        return <li key={index} className={'history-line kind-' + line.kind}>
          <time>{whenLabel(line.year, line.season)}</time>
          <p>{line.text}</p>
          {odds && <p className="history-odds"><Dice5 size={13}/> {odds}{line.roll !== undefined && <small> · roll {line.roll}</small>}</p>}
          {line.threads.length > 0 && <p className="history-threads">{line.threads.map(thread =>
            <button type="button" className="text-button" key={thread} data-thread={thread} onClick={() => openThread(thread)}><MessageSquare size={12}/> {topics.get(thread) ?? thread}</button>)}</p>}
        </li>;
      })}</ol>
    </section>
    {detail.maintenance.length > 0 && <section className="inspect-section"><h3>Maintenance</h3>
      <ul className="history-lines">{detail.maintenance.map((item, index) => <li key={index} className="history-line kind-maintained">
        <p><Wrench size={12}/> {item.text}</p>
        {item.agreement && <p className="history-threads"><button type="button" className="text-button" data-thread={item.agreement} onClick={() => openThread(item.agreement!)}>
          <MessageSquare size={12}/> {topics.get(item.agreement) ?? item.agreement}</button></p>}
      </li>)}</ul>
    </section>}
    {detail.rule && <section className="inspect-section"><h3>Rule</h3><p className="history-rule">{detail.rule.text}</p></section>}
    {detail.threads.length > 0 && <section className="inspect-section"><h3>Threads by significance</h3>
      <ul className="history-lines">{detail.threads.map(thread => <li key={thread.id} className="history-line">
        <button type="button" className="text-button" data-thread={thread.id} onClick={() => openThread(thread.id)}><MessageSquare size={12}/> {thread.topic}</button>
        <small> {label(thread.role)} · {thread.status} · {thread.tier} · {thread.rounds} rounds</small>
      </li>)}</ul>
    </section>}
    {place.owners.length > 0 && <p className="place-summary">Owners: {place.owners.map(ownerLabel).join(', ')}</p>}
  </div>;
}

export function ThreadView({ detail }: { detail: ThreadDetail }) {
  const name = (id: string) => detail.people[id] ?? id;
  const { thread } = detail;
  return <div className="thread-detail" data-thread={thread.id}>
    <p className="place-summary">{label(thread.status)} · {thread.tier} · {thread.rounds} rounds · {thread.parties.map(name).join(', ')}</p>
    <section className="inspect-section"><h3>Messages</h3>
      <ol className="history-lines">{detail.messages.map(message => <li key={message.id} className={'history-line message-' + message.kind}>
        <time>{whenLabel(message.year, message.season)}</time>
        <p><strong>{message.kind === 'engine' ? 'Engine' : name(message.from)}</strong> <small>{message.kind}</small></p>
        <p>{message.text}</p>
      </li>)}</ol>
    </section>
    <section className="inspect-section"><h3>Revisions</h3>
      <ol className="history-lines">{detail.revisions.map(revision => <li key={revision.n} className="history-line">
        <time>Revision {revision.n} · {whenLabel(revision.year, revision.season)}</time>
        <p>{revision.text} <small>by {name(revision.by)}</small></p>
      </li>)}</ol>
    </section>
    {Object.keys(detail.produced).length > 0 && <p className="place-summary">Produced: {Object.entries(detail.produced).map(([kind, id]) => kind + ' ' + id).join(', ')}</p>}
  </div>;
}

/** Loads one place's history, and a thread from it on request. */
export function PlaceHistoryPanel({ save, place, at, close }: { save: string; place: string; at?: number; close: () => void }) {
  const [detail, setDetail] = useState<PlaceDetail | null>(null);
  const [thread, setThread] = useState<ThreadDetail | null>(null);
  const [loading, setLoading] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let current = true;
    setDetail(null); setThread(null); setError(''); setLoading('place');
    settlementPlace(save, place, at).then(value => { if (current) setDetail(value); })
      .catch(failure => { if (current) setError(failure instanceof Error ? failure.message : 'The place could not load.'); })
      .finally(() => { if (current) setLoading(''); });
    return () => { current = false; };
  }, [save, place, at]);
  function openThread(id: string) {
    setError(''); setLoading('thread');
    settlementThread(save, id, at).then(setThread)
      .catch(failure => setError(failure instanceof Error ? failure.message : 'The thread could not load.'))
      .finally(() => setLoading(''));
  }
  return <section className="panel place-panel" aria-label="Place history">
    <div className="panel-heading"><div className="panel-title">{thread ? <MessageSquare size={17}/> : <Landmark size={17}/>}<div>
      <h2>{thread ? thread.thread.topic : detail?.place.name ?? 'Place'}</h2>
      <p>{thread ? 'Thread · ' + thread.thread.id : 'Place history · ' + place}</p>
    </div></div>
      <span>{thread && <button type="button" className="icon-button ghost" aria-label="Back to place" onClick={() => setThread(null)}><ArrowLeft size={16}/></button>}
        <button type="button" className="icon-button ghost" aria-label="Close place history" onClick={close}><X size={16}/></button></span></div>
    <div className="place-body">
      {error && <div className="notice danger" role="alert">{error}</div>}
      {loading && <p className="place-summary"><LoaderCircle className="spin" size={15}/> Loading {loading}…</p>}
      {thread ? <ThreadView detail={thread}/> : detail && <PlaceHistoryView detail={detail} openThread={openThread}/>}
    </div>
  </section>;
}
