import { CircleAlert, GitFork, LoaderCircle, Minus, Plus, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Run } from '../../packages/contracts/index.ts';
import type { ForkOptions } from '../../packages/contracts/settlement.ts';
import { forkSettlement, settlementForkOptions } from './api.ts';
import { estimateRun, founderChange, founderEdit, formLimits } from './create.ts';
import type { FounderEdit } from './create.ts';
import { EstimateCard } from './CreatePage.tsx';
import { KeyConnect, useVisitor } from './KeyConnect.tsx';
import { navigate } from './router.ts';

const fail = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;

/**
 * "What if one founder were different?": fork a run (a curated recording included) from its founding, or from the year
 * shown, with one founder changed, and watch the new history generate on the visitor's own key.
 */
export function ForkFounder({ run, title, year, scene, horizon, close }: { run: Run; title: string; year: number; scene: number | null; horizon: number; close: () => void }) {
  const visitor = useVisitor();
  const [cap, setCap] = useState<number | null>(null);
  const [from, setFrom] = useState<'founding' | 'here'>('founding');
  const at = from === 'here' && scene !== null ? scene : run.first;
  const [options, setOptions] = useState<ForkOptions | null>(null);
  const [person, setPerson] = useState('');
  const [edit, setEdit] = useState<FounderEdit | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDivElement>(null);
  useEffect(() => { if (cap === null && visitor.session) setCap(visitor.spend ? visitor.spend.spendCap / 1e6 : visitor.limits.defaultDollars); }, [visitor.session, visitor.spend]);
  useEffect(() => {
    let current = true;
    setOptions(null); setError('');
    settlementForkOptions(run.id, at).then(value => {
      if (!current) return;
      setOptions(value);
      const first = value.people.find(item => item.seat) ?? value.people[0];
      setPerson(first?.id ?? ''); setEdit(first ? founderEdit(first) : null);
    }).catch(failure => { if (current) setError(fail(failure, 'The founders could not load.')); });
    return () => { current = false; };
  }, [run.id, at]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', key);
    dialog.current?.focus();
    return () => window.removeEventListener('keydown', key);
  }, []);
  const people = options?.people.filter(item => item.seat) ?? [];
  const current = people.find(item => item.id === person) ?? null;
  const result = useMemo(() => current && edit ? founderChange(current, edit) : null, [current, edit]);
  const years = Math.max(1, horizon - (from === 'here' ? year : 0));
  const estimate = estimateRun(years, { founding: false });
  const dollars = cap ?? visitor.limits.defaultDollars;
  const ready = visitor.connector?.state === 'ready';
  const set = (patch: Partial<FounderEdit>) => setEdit(previous => previous && { ...previous, ...patch });

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!result?.ok || !ready || busy || !current) return;
    setBusy(true); setError('');
    try {
      const label = title + ' · what if ' + (result.change.name ? current.name + ' were ' + result.change.name : current.name + ' were different');
      const fork = await forkSettlement(run.id, { at, label: label.slice(0, 80), mode: 'live', change: result.change });
      close();
      navigate('#/run/' + encodeURIComponent(fork.id) + '?play=1');
    } catch (failure) { setError(fail(failure, 'The fork could not start.')); } finally { setBusy(false); }
  }

  return <div className="pv-modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close(); }}>
    <div className="pv-modal" role="dialog" aria-modal="true" aria-labelledby="fork-title" ref={dialog} tabIndex={-1}>
      <header><div><p className="pv-kicker">Fork this run</p><h2 id="fork-title">What if one founder were different?</h2>
        <p className="pv-muted">Change one founder and let the residents write a new history from there, on your own key. The original stays as it is.</p></div>
        <button type="button" className="pv-icon-button" aria-label="Close" onClick={close}><X size={16}/></button></header>
      <div className="pv-modal-body">
        <div className="pv-modal-main">
          {visitor.session && <section className="pv-modal-section"><h3>Your key</h3><KeyConnect visitor={visitor} cap={dollars} setCap={setCap}/></section>}
          <form noValidate className="pv-modal-section" onSubmit={event => void submit(event)} aria-label="Change one founder">
            {scene !== null && year > 0 && <fieldset className="pv-fieldset"><legend>Start from</legend>
              <div className="pv-segments two" role="radiogroup" aria-label="Start from">
                <button type="button" role="radio" aria-checked={from === 'founding'} onClick={() => setFrom('founding')}><strong>The founding</strong><small>A whole new {horizon} years</small></button>
                <button type="button" role="radio" aria-checked={from === 'here'} onClick={() => setFrom('here')}><strong>Year {year}</strong><small>Keep the history so far</small></button>
              </div></fieldset>}
            {!options && !error && <p className="pv-muted"><LoaderCircle className="spin" size={15}/> Loading the founders…</p>}
            {options && <>
              <label className="pv-field"><span>Founder to change</span>
                <select aria-label="Founder to change" value={person} onChange={event => { const next = people.find(item => item.id === event.target.value); setPerson(event.target.value); if (next) setEdit(founderEdit(next)); }}>
                  {people.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
              {edit && <>
                <label className="pv-field"><span>Name</span><input aria-label="New name" maxLength={40} value={edit.name} onChange={event => set({ name: event.target.value })}/></label>
                <div className="pv-row">{[0, 1].map(n => <label className="pv-field grow" key={n}><span>{n === 0 ? 'What they value most' : 'And also (optional)'}</span>
                  <input aria-label={'Value ' + (n + 1)} maxLength={80} value={edit.values[n] ?? ''} onChange={event => set({ values: edit.values.map((value, i) => i === n ? event.target.value : value) })}/></label>)}</div>
                <label className="pv-field"><span>Temperament</span><input aria-label="Temperament" maxLength={120} value={edit.temperament} onChange={event => set({ temperament: event.target.value })}/></label>
                <label className="pv-field"><span>Traits <small>optional, one per line, as “trait: how they are”</small></span>
                  <textarea aria-label="Traits" rows={2} value={edit.traits} placeholder="risk: drawn to the untried" onChange={event => set({ traits: event.target.value })}/></label>
                <div className="pv-field"><span>Skills <small>one or two, level 1 to 5</small></span>
                  {edit.skills.map((skill, n) => <div className="pv-row tight" key={n}>
                    <input aria-label={'Skill ' + (n + 1)} maxLength={40} value={skill.name} onChange={event => set({ skills: edit.skills.map((item, i) => i === n ? { ...item, name: event.target.value } : item) })}/>
                    <select aria-label={'Skill ' + (n + 1) + ' level'} value={skill.level} onChange={event => set({ skills: edit.skills.map((item, i) => i === n ? { ...item, level: Number(event.target.value) } : item) })}>
                      {[1, 2, 3, 4, 5].map(level => <option key={level} value={level}>Level {level}</option>)}</select>
                    <button type="button" className="pv-icon-button" aria-label={'Remove skill ' + (n + 1)} disabled={edit.skills.length <= formLimits.skillsMin} onClick={() => set({ skills: edit.skills.filter((_, i) => i !== n) })}><Minus size={14}/></button>
                  </div>)}
                  {edit.skills.length < formLimits.skillsMax && <button type="button" className="pv-link" onClick={() => set({ skills: [...edit.skills, { name: '', level: 2 }] })}><Plus size={13}/> Add a skill</button>}
                </div>
              </>}
            </>}
            {result && !result.ok && <ul className="pv-issues">{result.issues.map(text => <li key={text}><CircleAlert size={14}/>{text}</li>)}</ul>}
            {error && <p className="pv-inline-error" role="alert"><CircleAlert size={15}/>{error}</p>}
            <footer><button type="button" className="pv-button subtle" onClick={close}>Cancel</button>
              <button className="pv-button" disabled={!ready || !result?.ok || busy}>{busy ? <LoaderCircle className="spin" size={15}/> : <GitFork size={15}/>} Fork and watch</button></footer>
          </form>
        </div>
        <aside><EstimateCard years={years} estimate={estimate} cap={dollars} title="This fork"/></aside>
      </div>
    </div>
  </div>;
}
