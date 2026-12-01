import { Activity, CircleAlert, CircleCheck, Clock3, GitFork, KeyRound, Plus, Settings2, X, Zap } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import type { SettlementSetup } from '../../packages/contracts/settlement.ts';
import { isPublic, settlementFounders, settlementOptions, settlementScenarios } from './api.ts';
import type { SettlementOptions } from './api.ts';
import { ScenarioPicker } from './ScenarioPicker.tsx';
import type { Scenario } from '../../packages/contracts/settlement.ts';
import { FounderEditor } from './FounderEditor.tsx';
import { keyRemembering, rememberedKey } from './ownKey.ts';
import { buildSettlementSetup, checkSettlementSetup, draftFrom } from './settlement.ts';
import type { SettlementDraft } from './settlement.ts';
import type { ChronicleSetup, Connector, EmergentSetup, EngineProfile, Mode, Projection, Resident, RouteClosure, Run, Site, SocietyExperiment, Usage, Variant, WorldPolicy } from '../../packages/contracts/index.ts';
import { requestLimits } from '../../packages/contracts/limits.ts';
import { residents } from '../../packages/contracts/residents.ts';
import { dollars, label, number, sceneNumber } from './display.ts';

export function Modal({ title, icon: Icon, close, error, children }: { title: string; icon: typeof KeyRound; close: () => void; error?: string; children: React.ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  useEffect(() => {
    const nativeDialog = dialog.current!;
    nativeDialog.showModal();
    return () => nativeDialog.close();
  }, []);
  return <dialog ref={dialog} className="modal" aria-labelledby={headingId} onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === dialog.current) close(); }}>
    <div className="modal-inner"><div className="modal-heading"><span><Icon size={19}/><h2 id={headingId}>{title}</h2></span><button className="icon-button ghost" onClick={close} aria-label="Close dialog"><X size={18}/></button></div>{error && <div className="notice danger" role="alert"><CircleAlert size={15}/>{error}</div>}{children}</div>
  </dialog>;
}
export type NewRun = { label: string; seed: string; mode: Exclude<Mode, 'recorded'>; variant: Variant; policy: WorldPolicy; cap: number; engine?: EngineProfile; setup?: EmergentSetup; rules?: Run['rules']; settlement?: SettlementSetup };
export function RunDialog({ close, create, source, template, busy, error, initialMode = 'scripted', fixtures, societyVersion }: { close: () => void; create: (input: NewRun) => Promise<void>; source?: Projection; template?: Run; busy: boolean; error?: string; initialMode?: NewRun['mode']; fixtures: boolean; societyVersion: ChronicleSetup['society'] }) {
  const [name, setName] = useState(source ? source.run.label.slice(0, 73) + ' branch' : template ? template.label.slice(0, 72) + ' variant' : '');
  const [seed, setSeed] = useState(() => template?.seed ?? 'river-' + String(Math.floor(Math.random() * 900) + 100));
  const [mode, setMode] = useState<NewRun['mode']>(fixtures ? initialMode : 'live');
  const [variant, setVariant] = useState<Variant>(template?.variant ?? 'riverbank');
  const [engine, setEngine] = useState<EngineProfile | ''>('emergent-v1');
  const [policy, setPolicy] = useState<WorldPolicy>(template?.policy ?? 'selective');
  const [setup, setSetup] = useState<EmergentSetup>(template?.setup ?? { days: 7, residents: {} });
  const [generational, setGenerational] = useState(template ? !!template.setup?.chronicle : !fixtures);
  const [chronicle, setChronicle] = useState<ChronicleSetup>({
    years: 1000, reviewYears: 25, generationYears: 25, ...template?.setup?.chronicle,
    ...(fixtures || template?.setup?.chronicle ? {} : { society: societyVersion }),
  });
  const experiment: SocietyExperiment = setup.experiment ?? { resident: 'open-ended', world: 'adjudication', environment: 'initial-storm' };
  const changeExperiment = (patch: Partial<SocietyExperiment>) => setSetup(current => ({ ...current, experiment: { ...experiment, ...patch } }));
  const [resident, setResident] = useState<Resident>('ari');
  const profile = setup.residents[resident] ?? {};
  const edit = (value: NonNullable<EmergentSetup['residents'][Resident]>) =>
    setSetup({ ...setup, residents: { ...setup.residents, [resident]: { ...profile, ...value } } });
  const [settlementOn, setSettlementOn] = useState(template?.engine === 'settlement-v1');
  const emergent = !source && !settlementOn && mode === 'live' && engine === 'emergent-v1';
  const starting = generational ? (['food', 'water', 'wood'] as const) : (['food', 'water', 'wood', 'reeds', 'clay'] as const);
  const [cap, setCap] = useState<number>(template?.cap ?? (fixtures ? requestLimits.defaultRun : 1000));
  // settlement-v1 is a separate engine choice; the legacy fields below stay as they were when it is off.
  const [draft, setDraft] = useState<SettlementDraft | null>(template?.settlement ? draftFrom(template.settlement.founders, template.settlement) : null);
  const [founderError, setFounderError] = useState('');
  const [loadFounders, setLoadFounders] = useState(0);
  const settlement = !source && settlementOn;
  const [scenarios, setScenarios] = useState<Scenario[]>([]);
  const [scenario, setScenario] = useState('');
  const [options, setOptions] = useState<SettlementOptions | null>(null);
  const [defaults, setDefaults] = useState<SettlementDraft | null>(null);
  useEffect(() => {
    if (!settlement) return;
    let current = true;
    // The scenario list is optional: without the route the editor starts from the default founders.
    settlementScenarios().then(list => { if (current) setScenarios(list); }).catch(() => {});
    settlementOptions().then(value => { if (current) setOptions(value); }).catch(() => {});
    return () => { current = false; };
  }, [settlement]);
  function pickScenario(picked: Scenario | null) {
    setScenario(picked?.id ?? '');
    if (picked) { if (!scenario && draft) setDefaults(draft); setDraft(draftFrom(picked.setup.founders, picked.setup)); setVariant(picked.variant); }
    else if (defaults) setDraft(defaults);
  }
  useEffect(() => {
    if (!settlement || draft) return;
    let current = true;
    setFounderError('');
    settlementFounders().then(founders => { if (current) setDraft(draftFrom(founders)); })
      .catch(failure => { if (current) setFounderError('Default founders could not load. ' + (failure instanceof Error ? failure.message : '')); });
    return () => { current = false; };
  }, [settlement, draft, loadFounders]);
  function submitSettlement() {
    if (!draft) return;
    const check = checkSettlementSetup(buildSettlementSetup(draft, mode));
    if (!check.ok) { setFounderError(check.issues.join(' · ')); return; }
    setFounderError('');
    void create({ label: name, seed, mode, variant: variant === 'continuity' ? 'riverbank' : variant, policy, cap, engine: 'settlement-v1', settlement: check.setup });
  }
  return <Modal title={source ? 'Fork settlement' : template ? 'New variant' : 'New settlement'} icon={source ? GitFork : Plus} close={close} error={error || founderError}>
    <form onSubmit={event => { event.preventDefault(); if (settlement) { submitSettlement(); return; } void create({ label: name, seed, mode, variant: generational && variant === 'continuity' ? 'riverbank' : variant, policy, cap, engine: emergent ? 'emergent-v1' : undefined, setup: emergent ? { ...setup, experiment, chronicle: generational ? chronicle : undefined, residents: Object.fromEntries(Object.entries(setup.residents).map(([id, resident]) => [id, {
        ...resident, skills: resident.skills?.map(value => value.trim()).filter(Boolean),
        knowledge: resident.knowledge?.map(value => value.trim()).filter(Boolean),
      }])) } : undefined }); }}>
      <p className="modal-intro">{source ? 'Start a new branch from scene ' + sceneNumber(source.revision) + '. The installation request allowance is shared.' : template ? 'Start from the same seed and edit the founders before the first decision.' : 'Start a paused run with four residents, local supplies, and a seed that determines the starting world.'}</p>
      <label className="field">Settlement name<input placeholder="e.g. North bank" required maxLength={80} value={name} onChange={event => setName(event.target.value)}/></label>
      {!source && <div className="field-pair"><label className="field">Seed<input required maxLength={64} value={seed} onChange={event => setSeed(event.target.value)}/></label><label className="field">Starting scenario<select value={generational && variant === 'continuity' ? 'riverbank' : variant} onChange={event => setVariant(event.target.value as Variant)}><option value="riverbank">Riverbank</option><option value="terraced">Terraced bank</option>{!generational && <option value="continuity">Continuity</option>}</select></label></div>}
      {fixtures && <label className="field">Decision mode<select value={mode} onChange={event => setMode(event.target.value as NewRun['mode'])}><option value="scripted">Scripted · offline</option><option value="live">OpenAI · live</option></select></label>}
      {!source && <label className="field">Engine<select aria-label="Engine" value={settlementOn ? 'settlement-v1' : 'legacy'} onChange={event => setSettlementOn(event.target.value === 'settlement-v1')}>
        <option value="legacy">Legacy world</option><option value="settlement-v1">Settlement v1 (founders, places, threads)</option>
      </select></label>}
      {fixtures && !source && !settlement && mode === 'live' && <label className="field">Simulation profile<select value={engine} onChange={event => setEngine(event.target.value as EngineProfile | '')}>
        <option value="">Original world</option><option value="emergent-v1">Emergent society</option>
      </select></label>}
      {!source && <div className="field-pair">{fixtures && <label className="field">World-agent policy<select value={policy} onChange={event => setPolicy(event.target.value as WorldPolicy)}><option value="selective">Selective adjudication</option><option value="rules-only">Rules only</option></select></label>}{mode === 'live' && <label className="field">Run request limit<input type="number" min={1} max={requestLimits.run} required value={cap} onChange={event => setCap(event.target.valueAsNumber)}/></label>}</div>}
      {settlement && scenarios.length > 0 && <ScenarioPicker scenarios={scenarios} chosen={scenario} pick={pickScenario}/>}
      {settlement && (draft ? <FounderEditor draft={draft} mode={mode} change={setDraft} options={options}/>
        : founderError ? <button type="button" className="button" onClick={() => setLoadFounders(n => n + 1)}>Retry loading founders</button>
          : <p className="modal-intro">Loading default founders…</p>)}
      {emergent && <fieldset className="starting-profile"><legend>Experiment settings</legend>
        <label className="field">Timeline scale<select value={generational ? 'generational' : 'settlement'}
          onChange={event => setGenerational(event.target.value === 'generational')}>
          <option value="settlement">Local settlement</option><option value="generational">Generational civilization</option>
        </select></label>
        {generational && <div className="field-pair">
          <label className="field">Timeline (years)<input type="number" min={100} max={10000} required value={chronicle.years}
            onChange={event => setChronicle({ ...chronicle, years: event.target.valueAsNumber })}/></label>
          <label className="field">Review interval (years)<input type="number" min={1} max={250} required value={chronicle.reviewYears}
            onChange={event => setChronicle({ ...chronicle, reviewYears: event.target.valueAsNumber })}/></label>
          <label className="field">Generation length (years)<input type="number" min={20} max={60} required value={chronicle.generationYears}
            onChange={event => setChronicle({ ...chronicle, generationYears: event.target.valueAsNumber })}/></label>
        </div>}
        <div className="field-pair">
          <label className="field">Resident instructions<select value={experiment.resident} onChange={event => changeExperiment({ resident: event.target.value as SocietyExperiment['resident'] })}>
            <option value="open-ended">Open-ended</option><option value="continuity">Conversation and commitment continuity</option>
          </select></label>
          {!generational && <label className="field">World role<select value={experiment.world} onChange={event => changeExperiment({ world: event.target.value as SocietyExperiment['world'] })}>
            <option value="adjudication">Adjudication</option><option value="facilitation">Adjudication and feasibility advice</option>
          </select></label>}
          {!generational && <label className="field">Weather over time<select value={experiment.environment} onChange={event => changeExperiment({ environment: event.target.value as SocietyExperiment['environment'] })}>
            <option value="initial-storm">Initial storm</option><option value="variable-weather">Seeded weather fronts</option>
          </select></label>}
        </div>
        {!generational && <label className="check"><input type="checkbox" checked={experiment.interruptions ?? false} onChange={event => changeExperiment({ interruptions: event.target.checked })}/> Seeded temporary absences</label>}
      </fieldset>}
      {emergent && <fieldset className="starting-profile">
        <legend>Starting resident profiles</legend>
        <div className="field-pair">
          {!generational && <label className="field">Observation window (days)<input type="number" min={1} max={14} required value={setup.days}
            onChange={event => setSetup({ ...setup, days: Number(event.target.value) })}/></label>}
          <label className="field">Resident<select aria-label="Resident" value={resident} onChange={event => setResident(event.target.value as Resident)}>
            {residents.map(id => <option key={id} value={id}>{label(id)}</option>)}
          </select></label>
        </div>
        <label className="field">Starting skills (comma-separated)<input value={profile.skills?.join(', ') ?? ''}
          onChange={event => edit({ skills: event.target.value.split(',').map(value => value.trimStart()) })}
          onBlur={() => edit({ skills: profile.skills?.map(value => value.trim()).filter(Boolean) })}/></label>
        <label className="field">Starting knowledge (one observation per line)<textarea rows={2} value={profile.knowledge?.join('\n') ?? ''}
          onChange={event => edit({ knowledge: event.target.value.split('\n') })}
          onBlur={() => edit({ knowledge: profile.knowledge?.map(value => value.trim()).filter(Boolean) })}/></label>
        <label className="field">Starting priority<input maxLength={160} value={profile.priority ?? ''}
          onChange={event => edit({ priority: event.target.value || undefined })}/></label>
        {(!generational || chronicle.society) && <div className="field-pair">{starting.map(material => <label key={material} className="field">{generational && material === 'wood' ? 'Starting material' : label(material) + ' in hand'}<input type="number"
          min={0} max={14} required value={profile.possessions?.[material] ?? (material === 'food' || material === 'water' || generational ? 2 : 0)}
          onChange={event => edit({ possessions: { ...profile.possessions, [material]: Number(event.target.value) } })}/></label>)}</div>}
        {generational && chronicle.society && <div className="field-pair">{(['food', 'water', 'material'] as const).map(resource =>
          <label className="field" key={resource}>{label(resource)} proficiency<input type="number" min={.75} max={1.5} step={.05} required
            value={profile.proficiencies?.[resource] ?? 1} onChange={event => {
              const value = event.target.valueAsNumber;
              edit({ proficiencies: { ...profile.proficiencies, [resource]: Number.isFinite(value) ? value : undefined } });
            }}/></label>)}</div>}
        {!generational && <div className="field-pair">{residents.filter(id => id !== resident).map(id => <label key={id} className="field">Trust in {label(id)}
          <input type="number" min={-5} max={5} required value={profile.relationships?.[id] ?? 0}
            onChange={event => edit({ relationships: { ...profile.relationships, [id]: Number(event.target.value) } })}/></label>)}</div>}
      </fieldset>}
      <div className="dialog-actions"><button type="button" className="button" onClick={close}>Cancel</button><button className="button primary" disabled={busy || (settlement && !draft)}>{source ? 'Fork paused branch' : 'Create paused settlement'}</button></div>
    </form>
  </Modal>;
}
export function ProviderDialog({ connector, usage, close, command, smoke, busy, error }: { connector: Connector | null; usage: Usage | null; close: () => void; command: (action: string, input?: object) => Promise<boolean>; smoke?: () => Promise<string>; busy: boolean; error?: string }) {
  const [smokeResult, setSmokeResult] = useState('');
  const [key, setKey] = useState('');
  const [check, setCheck] = useState(true);
  const [remember, setRemember] = useState(rememberedKey.present());
  const [reset, setReset] = useState(false);
  const [requestCap, setRequestCap] = useState<number>(requestLimits.installation);
  const [costCap, setCostCap] = useState(5);
  const [runCap, setRunCap] = useState<number | null>(null);
  const ready = connector?.state === 'ready';
  // Public (hosted) mode: the visitor's own key for this tab's session, with a dollar cap they choose; nothing is remembered.
  const hosted = isPublic();
  const visitor = (usage as (Usage & { visitor?: { spent: number; spendCap: number; maxSpendCap: number } }) | null)?.visitor;
  const [spendCap, setSpendCap] = useState(visitor ? visitor.spendCap / 1e6 : 2);
  return <Modal title="OpenAI connection" icon={KeyRound} close={close} error={error}>
    <div className={'connection-state' + (ready ? ' ready' : '')}>{ready ? <CircleCheck size={18}/> : <KeyRound size={18}/>}<div><strong>{connector ? label(connector.state) : 'Loading connector'}</strong><p>{connector?.detail}</p>{connector?.requestId && <code>{connector.requestId}</code>}{connector?.cooldownUntil && <small>Retry after {new Date(connector.cooldownUntil).toLocaleTimeString()}.</small>}</div></div>
    <form onSubmit={event => {
      event.preventDefault();
      const secret = key.trim();
      if (busy || (!secret && connector?.state !== 'disconnected')) return;
      void command('connect', { secret: secret || null, verify: check, ...(hosted ? { spendCap: Math.round(spendCap * 1e6) } : { remember }) }).then(success => { if (success) setKey(''); });
    }}>
      {hosted && <p className="usage-detail">Use your own OpenAI project key. It is sent only to this server, held in memory for this tab's session to make your settlement's calls, and dropped when you disconnect, close the tab, or stay idle. It is never stored, logged or exported, and no one else's runs can use it.</p>}
      <label className="field">Project API key<input type="password" autoComplete="off" spellCheck={false} minLength={8} maxLength={512} placeholder="sk-proj-…" value={key} disabled={busy} onChange={event => setKey(event.target.value)}/></label>
      <label className="check"><input type="checkbox" checked={check} onChange={event => setCheck(event.target.checked)}/> Verify model metadata on Connect</label>
      {hosted && <label className="field">Spend cap for this session (USD)<input type="number" min={0.01} max={(visitor?.maxSpendCap ?? 50e6) / 1e6} step={0.01} required value={spendCap} disabled={busy} onChange={event => setSpendCap(event.target.valueAsNumber)}/></label>}
      {keyRemembering() && <label className="check"><input type="checkbox" checked={remember} onChange={event => { setRemember(event.target.checked); if (!event.target.checked) rememberedKey.clear(); }}/> Remember this key in this browser (stored locally, never exported)</label>}
      <div className="provider-actions"><button className="button primary" disabled={busy || (!key.trim() && connector?.state !== 'disconnected')}>Connect</button><button type="button" className="button" disabled={busy || !connector || connector.state === 'disconnected'} onClick={() => void command('test')}>Test connection</button><button type="button" className="button ghost" disabled={busy || !connector || connector.state === 'disconnected'} onClick={() => void command('disconnect')}>Disconnect</button></div>
    </form>
    {smoke && <section className="usage-section">
      <h3>Live integration check</h3>
      <p className="usage-detail">Verifies the connection and a delivered, linked reply in a separate settlement.</p>
      <button type="button" className="button" disabled={busy || !connector || connector.state === 'disconnected'} onClick={() => {
        setSmokeResult(''); void smoke().then(setSmokeResult);
      }}>Run smoke test (up to 3 requests)</button>
      {smokeResult && <p className="usage-detail" role="status">{smokeResult}</p>}
    </section>}
    {hosted && visitor && <section className="usage-section"><h3><Activity size={15}/> Your session's spend</h3><div className="usage-grid"><div><small>Estimated spend</small><strong>{dollars(visitor.spent)} / {dollars(visitor.spendCap)}</strong></div><div><small>Run requests</small><strong>{usage?.run ? usage.run.attempted + ' / ' + usage.run.limit : '—'}</strong></div></div>
      <p className="usage-detail">Calls stop when they would pass your cap. Model <code>{connector?.model}</code></p></section>}
    {usage && !hosted && <section className="usage-section"><h3><Activity size={15}/> Installation allowance</h3><div className="usage-grid"><div><small>Attempts used</small><strong>{usage.attempted} / {usage.limit}</strong></div><div><small>Estimated spend</small><strong>{dollars(usage.confirmed)} / {dollars(usage.spendLimit)}</strong></div><div><small>Unsettled reserve</small><strong>{dollars(usage.reserved)}</strong></div><div><small>Run requests</small><strong>{usage.run ? usage.run.attempted + ' / ' + usage.run.limit : '—'}</strong></div></div>
      <p className="usage-detail">{usage.inference} inference · {usage.metadata} metadata. Tokens: {number.format(usage.tokens.input)} input ({number.format(usage.tokens.cached)} cached), {number.format(usage.tokens.output)} output.</p>
      {!!Object.keys(usage.purposes).length && <p className="usage-detail">{Object.entries(usage.purposes).map(([purpose, count]) => label(purpose) + ' ' + count).join(' · ')}</p>}
      {usage.run && usage.run.limit < requestLimits.run && <form className="allowance-form" onSubmit={event => {
        event.preventDefault();
        void command('run-allowance', { cap: runCap }).then(success => { if (success) setRunCap(null); });
      }}>
        <label className="field">Raise this run's limit<input type="number" min={usage.run.limit + 1} max={requestLimits.run}
          required value={runCap ?? ''} onChange={event => setRunCap(event.target.valueAsNumber || null)}/></label>
        <button className="button" disabled={busy || !runCap}>Update run limit</button>
      </form>}
      <p className="usage-detail">Model <code>{connector?.model}</code></p>
      <button className="button ghost" onClick={() => setReset(!reset)}><Settings2 size={15}/> {reset ? 'Cancel allowance change' : 'Start new allowance period'}</button>
      {reset && <form className="allowance-form" onSubmit={event => { event.preventDefault(); void command('budget', { limit: requestCap, spendLimit: Math.round(costCap * 1_000_000) }).then(success => { if (success) setReset(false); }); }}>
        <div className="field-pair"><label className="field">Requests<input type="number" min={1} max={requestLimits.maxInstallation} required value={requestCap} onChange={event => setRequestCap(event.target.valueAsNumber)}/></label><label className="field">Estimated USD<input type="number" min={0.01} max={requestLimits.maxSpend / 1e6} step={0.01} required value={costCap} onChange={event => setCostCap(event.target.valueAsNumber)}/></label></div>
        <p className="usage-detail">Previous attempts stay in the journal.</p><button className="button" disabled={busy}>Create allowance period</button>
      </form>}
    </section>}
  </Modal>;
}

export function EventDialog({ close, live, busy, error, sites, submit }: {
  close: () => void; live: boolean; busy: boolean; error?: string; sites: Site[];
  submit: (text: string, remote: boolean, closure?: RouteClosure) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [remote, setRemote] = useState(false);
  const [type, setType] = useState<'weather' | 'closure'>('weather');
  const [site, setSite] = useState(sites[0]?.id ?? '');
  const [minutes, setMinutes] = useState(90);
  return <Modal title="Inject event" icon={Zap} close={close} error={error}>
    <form onSubmit={event => {
      event.preventDefault();
      const closure = type === 'closure' ? { site, minutes } : undefined;
      void submit(text, type === 'weather' && remote, closure);
    }}>
      <label className="field">Event type<select value={type} onChange={event => setType(event.target.value as typeof type)}>
        <option value="weather">Weather pressure</option><option value="closure">Temporary site closure</option>
      </select></label>
      {type === 'closure' && <div className="field-pair">
        <label className="field">Site<select value={site} onChange={event => setSite(event.target.value)}>
          {sites.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select></label>
        <label className="field">Closed for (simulated minutes)<input type="number" min={1} max={360} required value={minutes} onChange={event => setMinutes(event.target.valueAsNumber)}/></label>
      </div>}
      <label className="field">Event description<textarea required maxLength={240} rows={3} placeholder={type === 'weather' ? 'e.g. Another rain band approaches the low cache.' : 'e.g. The landing is temporarily inaccessible.'} value={text} onChange={event => setText(event.target.value)}/></label>
      {live && type === 'weather' && <label className="check"><input type="checkbox" checked={remote} onChange={event => setRemote(event.target.checked)}/> Authorize one OpenAI event-planning request</label>}
      <div className="dialog-actions"><button type="button" className="button" onClick={close}>Cancel</button><button className="button primary" disabled={busy}><Clock3 size={15}/> Schedule event</button></div>
    </form>
  </Modal>;
}
