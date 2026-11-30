import { GitCompareArrows, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { CompletionReason, Run } from '../../packages/contracts/index.ts';
import { residents } from '../../packages/contracts/residents.ts';
import type { metrics } from '../../packages/sim/index.ts';
import { read } from './api.ts';
import { day, modeLabel, time, year } from './display.ts';

type Measure = ReturnType<typeof metrics>;
type Observation = { minute: number; horizon: number; completionReason: CompletionReason | null; deferred: string | null; playing: boolean };
type Record = { run: Run; through?: number; scene?: number; metrics: Measure; observation?: Observation };
function observationStatus({ completionReason, deferred, playing }: Observation) {
  if (completionReason === 'collapse') return 'Settlement collapsed';
  if (completionReason === 'horizon') return 'Observation window ended';
  if (completionReason === 'scene_limit') return 'Scene limit reached';
  if (completionReason === 'recording_end') return 'Recording ended';
  return deferred ?? (playing ? 'Playing' : 'Paused');
}
const properties: [keyof Measure, string][] = [['minute', 'Simulated minutes'], ['authored', 'Authored messages'], ['delivered', 'Directed deliveries'], ['replies', 'Linked replies'], ['read', 'Messages read'], ['labor', 'Labor-minutes'], ['travel', 'Travel minutes'], ['spoiled', 'Food spoiled'], ['unmetHours', 'Unmet need-hours']];
export function Compare({ active, saves, createVariant }: { active: Run; saves: Run[]; createVariant: () => void }) {
  const generational = !!active.setup?.chronicle;
  const candidates = saves.filter(save => save.id !== active.id && !!save.setup?.chronicle === generational && save.setup?.chronicle?.society === active.setup?.chronicle?.society)
    .sort((a, b) => Number(b.seed === active.seed) - Number(a.seed === active.seed));
  const [other, setOther] = useState(candidates[0]?.id ?? '');
  const [data, setData] = useState<Record[] | null>(null);
  const [error, fail] = useState('');
  useEffect(() => {
    if (!other || other === active.id) return;
    let current = true;
    void read<Record[]>('/saves/' + active.id + '/compare?other=' + other).then(result => { if (current) { setData(result); fail(''); } }, failure => { if (current) fail(failure.message); });
    return () => { current = false; };
  }, [active.id, other, active.head]);
  return <section className="panel comparison"><div className="panel-heading"><div className="panel-title"><GitCompareArrows size={18}/><div><h2>Compare runs</h2><p>Communication, decisions, and world outcomes</p></div></div>
    <div className="compare-actions">{!!candidates.length && <select aria-label="Comparison settlement" value={other} onChange={event => { setData(null); setOther(event.target.value); }}>{candidates.map(run => <option key={run.id} value={run.id}>{run.label} · {run.seed}</option>)}</select>}
    {active.mode === 'live' && <button className="button" onClick={createVariant}><Plus size={14}/> New variant</button>}</div></div>
    {!candidates.length && <div className="empty"><GitCompareArrows size={24}/><p>Create or fork a second settlement to compare runs.</p><small>Using the same seed and scenario isolates differences in decisions.</small></div>}
    {error && <p className="notice danger">{error}</p>}
    {data?.length === 2 && <>
      {data[0].through !== undefined && <p className="study-status comparison-window">Shared observation window through {generational ? year(data[0].through) : 'minute ' + data[0].through}. Each run uses its last committed scene at or before that point.</p>}
      {data.some(record => record.run.engine) && <p className="study-status comparison-window">
        {data[0].run.seed === data[1].run.seed && data[0].run.variant === data[1].run.variant
          ? 'Matched world seed and terrain. Each live run makes fresh decisions.'
          : 'World seed or terrain differs across these runs.'}
        {data.map(({ run }) => <span key={run.id}>{run.label} · {run.setup?.chronicle ? run.setup.chronicle.years + ' years' : (run.setup?.days ?? 3) + ' days'} · {Object.keys(run.setup?.residents ?? {}).length} edited profiles</span>)}
      </p>}
      <div className="comparison-matrix"><span>Metric</span>{data.map(record => <div key={record.run.id}><strong>{record.run.label}</strong><small>{modeLabel[record.run.mode]} · {record.run.seed} · {record.run.variant}{record.scene === undefined ? '' : ' · scene ' + record.scene}</small></div>)}
        {data.every(record => record.observation) && <><span>Run progress</span>{data.map(({ run, observation }) => <div key={run.id}>
          <strong>{generational ? year(observation!.minute) : day(observation!.minute) + ' · ' + time(observation!.minute)}</strong>
          <small>{observationStatus(observation!)} · window ends {generational ? year(observation!.horizon) : day(observation!.horizon) + ', ' + time(observation!.horizon)}</small>
        </div>)}</>}
        {generational ? ([
          ['population', 'Population'], ['messages', 'Messages'], ['linkedReplies', 'Linked replies'], ['facilities', 'Working facilities'],
          ['jointPractices', 'Joint practices with measured work'], ['recordedPractices', 'Practices preserved'], ['shortageYears', 'Shortage years'],
        ] as const).flatMap(([key, title]) => [<span key={key}>{title}</span>, ...data.map(record =>
          <strong key={key + record.run.id}>{Math.round(record.metrics.chronicle?.[key] ?? 0)}</strong>)]) : <>
          {properties.flatMap(([key, title]) => [<span key={key}>{title}</span>, ...data.map(record => <strong key={key + record.run.id}>{String(record.metrics[key])}</strong>)])}
          {[['projects', 'Completed projects'], ['fulfilled', 'Fulfilled agreements'], ['priorities', 'Priority changes']].flatMap(([field, name]) => [<span key={field}>{name}</span>, ...data.map(({ run, metrics }) => <strong key={field + run.id}>{metrics[field as 'projects' | 'fulfilled' | 'priorities'].length}</strong>)])}
        </>}</div>
      {!generational && <div className="comparison-breakdown">{data.map(({ run, metrics }) => <div key={run.id}><h3>{run.label}</h3>{residents.map(id => <div className="comparison-resident" key={id}><strong>{id[0].toUpperCase() + id.slice(1)}</strong><span>{metrics.opportunities[id]} opportunities · {Object.values(metrics.contact[id]).reduce((sum, count) => sum + count, 0)} outgoing deliveries{metrics.participants?.[id] ? ' · ' + metrics.participants[id].noActionDecisions + ' no-action decisions' : ''}</span><code>{metrics.firstActions[id] ?? 'No successful action'}</code></div>)}<small>Replay hash <code>{metrics.replayHash.slice(0, 14)}</code></small></div>)}</div>}
    </>}
  </section>;
}
