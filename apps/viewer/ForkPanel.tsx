import { GitFork, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { hazardLevels } from '../../packages/contracts/settlement.ts';
import type { ForkOptions, HazardLevel } from '../../packages/contracts/settlement.ts';
import type { ForkRequest } from './api.ts';
import { label } from './display.ts';
import { forkDraft, forkRequest } from './play.ts';
import type { ForkDraft } from './play.ts';

/** "Fork from here": branch at the jumped-back scene, changing a person's traits, the hazard level, or one decision's outcome. */
export function ForkForm({ draft, change, options, live, busy, submit }: {
  draft: ForkDraft; change: (draft: ForkDraft) => void; options: ForkOptions; live: boolean; busy?: boolean; submit: (request: ForkRequest) => void;
}) {
  const set = (patch: Partial<ForkDraft>) => change({ ...draft, ...patch });
  const request = forkRequest(options.revision, draft, options);
  return <form className="fork-form" data-at={options.revision} onSubmit={event => { event.preventDefault(); if (request) submit(request); }}>
    <p className="place-summary">Branch from scene {options.revision} (year {options.year}, season {options.season + 1}). The original run is kept as it is.</p>
    <label className="field">Branch name<input required maxLength={80} value={draft.label} onChange={event => set({ label: event.target.value })}/></label>
    <div className="field-pair">
      {live && <label className="field">Decisions<select value={draft.mode} onChange={event => set({ mode: event.target.value as ForkDraft['mode'] })}>
        <option value="live">Live</option><option value="scripted">Scripted</option></select></label>}
      <label className="field">Change<select aria-label="Change" value={draft.change} onChange={event => set({ change: event.target.value as ForkDraft['change'] })}>
        <option value="founder" disabled={!options.people.length}>A person's traits</option>
        <option value="hazard">The hazard level</option>
        <option value="outcome" disabled={!options.projects.length}>A project outcome</option>
        <option value="thread" disabled={!options.threads.length}>A decision in an open thread</option></select></label>
    </div>
    {draft.change === 'founder' && <>
      <label className="field">Person<select aria-label="Person" value={draft.person} onChange={event => {
        const person = options.people.find(item => item.id === event.target.value);
        set({ person: event.target.value, temperament: person?.temperament ?? '', values: person?.values.join('\n') ?? '', skills: person?.skills.map(skill => ({ ...skill })) ?? [] });
      }}>{options.people.map(person => <option key={person.id} value={person.id}>{person.name}{person.seat ? ' · ' + person.seat : ''}</option>)}</select></label>
      <label className="field">Temperament<input maxLength={120} value={draft.temperament} onChange={event => set({ temperament: event.target.value })}/></label>
      <label className="field">Values (one per line, up to 4)<textarea rows={2} value={draft.values} onChange={event => set({ values: event.target.value })}/></label>
      <div className="founder-rows"><span>Skills (level 0 removes)</span>
        {draft.skills.map((skill, index) => <div className="field-pair" key={index}>
          <input aria-label={'Skill ' + (index + 1)} maxLength={40} value={skill.name} onChange={event => set({ skills: draft.skills.map((item, n) => n === index ? { ...item, name: event.target.value } : item) })}/>
          <input aria-label={'Skill ' + (index + 1) + ' level'} type="number" min={0} max={5} value={skill.level} onChange={event => set({ skills: draft.skills.map((item, n) => n === index ? { ...item, level: event.target.valueAsNumber || 0 } : item) })}/>
        </div>)}
        {draft.skills.length < 6 && <button type="button" className="text-button" onClick={() => set({ skills: [...draft.skills, { name: '', level: 1 }] })}>Add skill</button>}
      </div>
    </>}
    {draft.change === 'hazard' && <label className="field">Hazard<select aria-label="Fork hazard" value={draft.hazard} onChange={event => set({ hazard: event.target.value as HazardLevel })}>
      {hazardLevels.map(level => <option key={level} value={level}>{label(level)}{level === options.hazard ? ' (current)' : ''}</option>)}</select></label>}
    {draft.change === 'outcome' && <div className="field-pair">
      <label className="field">Project<select aria-label="Project" value={draft.project} onChange={event => set({ project: event.target.value })}>
        {options.projects.map(project => <option key={project.id} value={project.id}>{project.object} · {label(project.status)}{project.odds ? ' · ' + project.odds.success + '% success' : ''}</option>)}</select></label>
      <label className="field">Outcome<select aria-label="Outcome" value={draft.outcome} onChange={event => set({ outcome: event.target.value as ForkDraft['outcome'] })}>
        {(['success', 'partial', 'failure'] as const).map(choice => <option key={choice} value={choice}>{label(choice)}</option>)}</select></label>
    </div>}
    {draft.change === 'thread' && <div className="field-pair">
      <label className="field">Thread<select aria-label="Thread" value={draft.thread} onChange={event => set({ thread: event.target.value })}>
        {options.threads.map(thread => <option key={thread.id} value={thread.id}>{thread.topic} · {thread.status} · {thread.tier}</option>)}</select></label>
      <label className="field">Decision<select aria-label="Thread decision" value={draft.status} onChange={event => set({ status: event.target.value as ForkDraft['status'] })}>
        <option value="agreed">Agreed</option><option value="refused">Refused</option></select></label>
    </div>}
    {draft.change === 'founder' && !request && <p className="place-summary">Change the temperament, values or a skill to fork.</p>}
    <div className="dialog-actions"><button className="button primary" disabled={busy || !request || !draft.label.trim()}><GitFork size={14}/> Fork from here</button></div>
  </form>;
}

/** Loads the fork options at the scene, then shows the form. */
export function ForkPanel({ load, at, year, defaultLabel, mode, live, busy, error, submit, close, ended = false }: {
  load: (at: number) => Promise<ForkOptions>; at: number; year: number; defaultLabel: string; mode: ForkDraft['mode'];
  /** Offer the live/scripted choice (a live run on a server that accepts scripted forks, i.e. fixtures). */
  live: boolean;
  busy?: boolean; error?: string; submit: (request: ForkRequest) => void; close: () => void;
  /** The scene is the run's last (its observation window ended): the server refuses a fork from it. */
  ended?: boolean;
}) {
  const [options, setOptions] = useState<ForkOptions | null>(null);
  const [draft, setDraft] = useState<ForkDraft | null>(null);
  const [failure, setFailure] = useState('');
  useEffect(() => {
    let current = true;
    setOptions(null); setFailure('');
    load(at).then(value => { if (current) { setOptions(value); setDraft(forkDraft(defaultLabel, mode, value)); } })
      .catch(problem => { if (current) setFailure(problem instanceof Error ? problem.message : 'The fork options could not load.'); });
    return () => { current = false; };
  }, [at]);
  return <section className="panel place-panel" aria-label="Fork from here">
    <div className="panel-heading"><div className="panel-title"><GitFork size={17}/><div><h2>Fork from here</h2><p>Year {year} · scene {at}</p></div></div>
      <button type="button" className="icon-button ghost" aria-label="Close fork" onClick={close}><X size={16}/></button></div>
    <div className="place-body">{(error || failure) && <div className="notice danger" role="alert">{error || failure}</div>}
      {ended ? <p className="place-summary" data-ended="true">This is the last scene of the run, so nothing can follow it here. Move the year slider back to fork from an earlier moment.</p>
        : options && draft ? <ForkForm options={options} draft={draft} change={setDraft} live={live} busy={busy} submit={submit}/> : !failure && <p className="place-summary">Loading fork options…</p>}</div>
  </section>;
}
