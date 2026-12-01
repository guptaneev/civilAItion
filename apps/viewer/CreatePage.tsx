import { ArrowLeft, ArrowRight, Check, CircleAlert, Clock3, LoaderCircle, Minus, Mountain, Plus, Sparkles, Users, Wallet } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { FounderProfile, Scenario } from '../../packages/contracts/settlement.ts';
import { createSettlementRun, settlementFounders, settlementOptions, settlementScenarios } from './api.ts';
import type { SettlementOptions } from './api.ts';
import { blankDraft, draftFromScenario, draftIssues, draftReady, durationRange, editFounder, estimateRun, founderTraits, formLimits, hazardOrder, hazardText, horizons, money, moneyRange, runLabel,
  scenarioName, visitorSetup, withTraits, worldCall, yearsCovered } from './create.ts';
import type { Horizon, WorldDraft } from './create.ts';
import { Brand, ThemeToggle } from './Gallery.tsx';
import { KeyConnect, useVisitor } from './KeyConnect.tsx';
import { navigate } from './router.ts';

const fail = (failure: unknown, fallback: string) => failure instanceof Error ? failure.message : fallback;
type Step = 1 | 2 | 3;
const stepNames: Record<Step, string> = { 1: 'Your key', 2: 'Your world', 3: 'Watch it grow' };

/** "Start your own" (`#/create`): the visitor's key, their world, then their run on the public run page. */
export function CreatePage() {
  const visitor = useVisitor();
  const [step, setStep] = useState<Step>(1);
  const [cap, setCap] = useState<number | null>(null);
  const [scenarios, setScenarios] = useState<Scenario[] | null>(null);
  const [defaults, setDefaults] = useState<FounderProfile[]>([]);
  const [options, setOptions] = useState<SettlementOptions | null>(null);
  const [draft, setDraft] = useState<WorldDraft | null>(null);
  const [loadError, setLoadError] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  useEffect(() => { document.title = 'Start your own · civilAItion'; }, []);
  useEffect(() => {
    Promise.all([settlementScenarios(), settlementFounders(), settlementOptions()]).then(([list, founders, terrains]) => {
      setScenarios(list); setDefaults(founders); setOptions(terrains);
      setDraft(previous => previous ?? (list[0] ? draftFromScenario(list[0]) : blankDraft(founders, terrains.defaultTerrain)));
    }).catch(failure => setLoadError(fail(failure, 'The starting scenarios could not load.')));
  }, []);
  // The cap starts at the server's default for a visitor session (or what this session already chose).
  useEffect(() => { if (cap === null && visitor.session) setCap(visitor.spend ? visitor.spend.spendCap / 1e6 : visitor.limits.defaultDollars); }, [visitor.session, visitor.spend]);
  const dollars = cap ?? visitor.limits.defaultDollars;
  const ready = visitor.connector?.state === 'ready';
  const issues = useMemo(() => draft ? draftIssues(draft, dollars) : null, [draft, dollars]);
  const worldOk = !!issues && draftReady(issues);
  const estimate = draft ? estimateRun(draft.years, { describedTerrain: draft.terrainMode === 'describe' }) : null;

  async function create() {
    if (!draft || !ready || !worldOk || creating || !scenarios) return;
    setCreating(true); setCreateError('');
    try {
      const run = await createSettlementRun({ label: runLabel(draft, scenarios), seed: 'visit-' + crypto.randomUUID().slice(0, 8), mode: 'live', variant: 'riverbank', policy: 'selective',
        cap: 10_000, settlement: visitorSetup(draft, dollars) });
      navigate('#/run/' + encodeURIComponent(run.id) + '?play=1');
    } catch (failure) { setCreateError(fail(failure, 'The settlement could not be founded.')); await visitor.refresh(); } finally { setCreating(false); }
  }
  const can = (target: Step) => target === 1 || (target === 2 && ready) || (target === 3 && ready && worldOk);

  return <div className="pv pv-page pv-create">
    <header className="pv-topbar"><div className="pv-topbar-inner">
      <a href="#/" className="pv-back" aria-label="All settlements"><ArrowLeft size={16}/></a><Brand/><span className="pv-crumb" aria-hidden="true">Start your own</span>
      <span className="pv-spacer"/><ThemeToggle/></div></header>
    <main className="pv-create-main">
      <section className="pv-create-intro">
        <p className="pv-kicker">Start your own</p>
        <h1>Found a settlement and watch it grow</h1>
        <p>Choose four founders and a stretch of land, then watch AI residents build, argue, inherit and remember, year by year. It runs on your own OpenAI key, within a spending cap you set.</p>
      </section>
      <ol className="pv-steps" aria-label="Steps">
        {([1, 2, 3] as Step[]).map(n => <li key={n}><button type="button" aria-current={step === n ? 'step' : undefined} data-done={n < step || (n === 1 && ready) ? 'true' : undefined}
          disabled={!can(n)} onClick={() => setStep(n)}><span className="pv-step-number">{n < step || (n === 1 && ready && step !== 1) ? <Check size={13}/> : n}</span>{stepNames[n]}</button></li>)}
      </ol>
      {(loadError || visitor.error) && <div className="pv-notice" role="alert">{loadError || visitor.error}</div>}

      {step === 1 && <section className="pv-create-card" aria-labelledby="step-key">
        <header><h2 id="step-key">Connect your OpenAI key</h2><p>Paste an OpenAI API key and choose the most this session may spend. We check the key with one tiny call.</p></header>
        {visitor.session ? <KeyConnect visitor={visitor} cap={dollars} setCap={setCap}/> : <p className="pv-muted"><LoaderCircle className="spin" size={15}/> Opening your session…</p>}
        <footer><span/><button type="button" className="pv-button" disabled={!ready} onClick={() => setStep(2)}>Continue to your world <ArrowRight size={15}/></button></footer>
      </section>}

      {step === 2 && (draft && scenarios && issues && estimate ? <div className="pv-create-grid">
        <section className="pv-create-card" aria-labelledby="step-world">
          <header><h2 id="step-world">Your world</h2><p>Start from one of the recorded scenarios or a blank one. Everything stays editable.</p></header>
          <ScenarioChoice scenarios={scenarios} chosen={draft.scenario} pick={scenario => setDraft(scenario ? draftFromScenario(scenario, draft.years) : blankDraft(defaults, options?.defaultTerrain ?? '', draft.years))}/>
          <Founders draft={draft} issues={issues.founders} change={setDraft}/>
          <Land draft={draft} options={options} change={setDraft}/>
          <fieldset className="pv-fieldset"><legend>Hazard</legend>
            <div className="pv-segments" role="radiogroup" aria-label="Hazard">{hazardOrder.map(level => <button type="button" role="radio" key={level} aria-checked={draft.hazard === level}
              onClick={() => setDraft({ ...draft, hazard: level })}><strong>{level[0].toUpperCase() + level.slice(1)}</strong><small>{hazardText[level].split(': ')[1]}</small></button>)}</div>
          </fieldset>
          <fieldset className="pv-fieldset"><legend>How long to run</legend>
            <div className="pv-segments" role="radiogroup" aria-label="Horizon">{horizons.map(years => { const each = estimateRun(years, { describedTerrain: draft.terrainMode === 'describe' });
              return <button type="button" role="radio" key={years} aria-checked={draft.years === years} data-years={years} onClick={() => setDraft({ ...draft, years: years as Horizon })}>
                <strong>{years} years</strong><small>{moneyRange(each.dollars)} · {durationRange(each.minutes)}</small></button>; })}</div>
          </fieldset>
          {issues.world.length > 0 && <ul className="pv-issues" role="alert">{issues.world.map(text => <li key={text}><CircleAlert size={14}/>{text}</li>)}</ul>}
          <footer><button type="button" className="pv-button subtle" onClick={() => setStep(1)}><ArrowLeft size={15}/> Your key</button>
            <button type="button" className="pv-button" disabled={!worldOk} onClick={() => setStep(3)}>Review and start <ArrowRight size={15}/></button></footer>
        </section>
        <aside className="pv-side"><EstimateCard years={draft.years} estimate={estimate} cap={dollars}/></aside>
      </div> : <p className="pv-muted pv-center"><LoaderCircle className="spin" size={16}/> Loading the starting scenarios…</p>)}

      {step === 3 && draft && estimate && scenarios && <div className="pv-create-grid">
        <section className="pv-create-card" aria-labelledby="step-watch">
          <header><h2 id="step-watch">Ready to found {draft.scenario ? scenarioName(scenarios.find(item => item.id === draft.scenario)!) : 'your settlement'}</h2>
            <p>Once founded, the run opens on its own page and the years appear as they are written. You can pause at any time, and it pauses by itself at your cap.</p></header>
          <dl className="pv-review">
            <dt>Founders</dt><dd>{draft.founders.map(founder => founder.name.trim()).join(', ')}</dd>
            <dt>Land</dt><dd>{draft.terrainMode === 'describe' ? '“' + draft.terrainPrompt.trim() + '” (written by the world at founding)' : options?.terrains.find(item => item.id === draft.terrain)?.name ?? 'The default land'}</dd>
            <dt>Hazard</dt><dd>{hazardText[draft.hazard]}</dd>
            <dt>Horizon</dt><dd>{draft.years} years</dd>
            <dt>Your cap</dt><dd>{money(dollars)} <button type="button" className="pv-link" onClick={() => setStep(1)}>change</button></dd>
          </dl>
          {createError && <p className="pv-inline-error" role="alert"><CircleAlert size={15}/>{createError}</p>}
          {!ready && <p className="pv-inline-error" role="alert"><CircleAlert size={15}/>Your key is no longer connected. <button type="button" className="pv-link" onClick={() => setStep(1)}>Connect it again</button></p>}
          <footer><button type="button" className="pv-button subtle" onClick={() => setStep(2)} disabled={creating}><ArrowLeft size={15}/> Your world</button>
            <button type="button" className="pv-button pv-button-go" disabled={!ready || !worldOk || creating} onClick={() => void create()}>
              {creating ? <><LoaderCircle className="spin" size={15}/> {draft.terrainMode === 'describe' ? 'Writing the land and founding…' : 'Founding…'}</> : <><Sparkles size={15}/> Found it and watch</>}</button></footer>
        </section>
        <aside className="pv-side"><EstimateCard years={draft.years} estimate={estimate} cap={dollars}/></aside>
      </div>}
    </main>
    <footer className="pv-footer"><span>civilAItion · runs on your own key; replays of finished runs make no calls.</span><a href="#/">Back to the gallery</a></footer>
  </div>;
}

/** The honest estimate: cost and time for the horizon, and how far the cap goes. */
export function EstimateCard({ years, estimate, cap, title = 'Estimate' }: { years: number; estimate: ReturnType<typeof estimateRun>; cap: number; title?: string }) {
  const covered = yearsCovered(cap, years);
  const short = covered.low < years;
  return <section className="pv-card pv-estimate" aria-label="Estimate" data-years={years}>
    <h2>{title}</h2>
    <div className="pv-estimate-row"><Wallet size={16}/><div><strong data-estimate="dollars">{moneyRange(estimate.dollars)}</strong><small>for {years} years on your key</small></div></div>
    <div className="pv-estimate-row"><Clock3 size={16}/><div><strong data-estimate="minutes">{durationRange(estimate.minutes)}</strong><small>to generate, while this tab is open</small></div></div>
    {estimate.terrain && <p className="pv-dim">Includes one extra world call to write the land you described ({moneyRange(estimate.terrain)}).</p>}
    <p className={'pv-cap-note' + (short ? ' short' : '')} data-covered={covered.low}>
      {short ? <>Your cap of {money(cap)} covers about {covered.low === covered.high ? covered.low : covered.low + '–' + covered.high} years. The run pauses at the cap, and you can raise it to go on.</>
        : <>Your cap of {money(cap)} should cover the whole run.</>}</p>
    <p className="pv-dim">An estimate from the engine’s measured centuries (about $12–$18 and 35–45 minutes per hundred years on gpt-5.4-mini). A busy settlement costs more than a quiet one.</p>
  </section>;
}

function ScenarioChoice({ scenarios, chosen, pick }: { scenarios: Scenario[]; chosen: string; pick: (scenario: Scenario | null) => void }) {
  return <fieldset className="pv-fieldset"><legend>Starting scenario</legend>
    <div className="pv-scenarios" role="radiogroup" aria-label="Starting scenario">
      {scenarios.map(scenario => <button type="button" role="radio" key={scenario.id} aria-checked={chosen === scenario.id} data-scenario={scenario.id} onClick={() => pick(scenario)}>
        <strong>{scenarioName(scenario)}</strong><small>{scenario.description}</small><span className="pv-dim"><Users size={12}/> {scenario.setup.founders.map(founder => founder.name).join(', ')}</span></button>)}
      <button type="button" role="radio" aria-checked={chosen === ''} data-scenario="blank" onClick={() => pick(null)}>
        <strong>Blank</strong><small>Four empty seats. You name the founders and say what they care about.</small><span className="pv-dim"><Plus size={12}/> Your own founders</span></button>
    </div>
  </fieldset>;
}

function Founders({ draft, issues, change }: { draft: WorldDraft; issues: string[][]; change: (draft: WorldDraft) => void }) {
  const [seat, setSeat] = useState(0);
  const founder = draft.founders[seat];
  const edit = (patch: Partial<FounderProfile>) => change(editFounder(draft, seat, patch));
  const [traits, setTraits] = useState<string | null>(null);
  useEffect(() => setTraits(null), [seat, draft.scenario]);
  const values = [founder.values[0] ?? '', founder.values[1] ?? ''];
  const members = founder.household.members;
  return <fieldset className="pv-fieldset"><legend>The four founders</legend>
    <div className="pv-founder-tabs" role="tablist" aria-label="Founders">{draft.founders.map((item, n) => <button type="button" role="tab" key={n} aria-selected={seat === n} data-issues={issues[n].length || undefined}
      onClick={() => setSeat(n)}>{item.name.trim() || 'Founder ' + (n + 1)}{issues[n].length > 0 && <i aria-label="needs attention"/>}</button>)}</div>
    <div className="pv-founder" role="tabpanel" aria-label={'Founder ' + (seat + 1)}>
      <div className="pv-row">
        <label className="pv-field grow"><span>Name</span><input aria-label="Founder name" maxLength={40} value={founder.name} placeholder="A name" onChange={event => edit({ name: event.target.value })}/></label>
        <label className="pv-field age"><span>Age</span><input aria-label="Founder age" type="number" min={16} max={80} value={Number.isFinite(founder.age) ? founder.age : ''} onChange={event => edit({ age: Math.round(event.target.valueAsNumber) })}/></label>
      </div>
      <div className="pv-row">{values.map((value, n) => <label className="pv-field grow" key={n}><span>{n === 0 ? 'What they value most' : 'And also (optional)'}</span>
        <input aria-label={'Value ' + (n + 1)} maxLength={80} value={value} placeholder={n === 0 ? 'e.g. keeping promises' : 'e.g. a fair share for all'}
          onChange={event => { const next = [...values]; next[n] = event.target.value; edit({ values: next[1] ? next : next.slice(0, 1) }); }}/></label>)}</div>
      <label className="pv-field"><span>Temperament</span><input aria-label="Temperament" maxLength={120} value={founder.temperament} placeholder="e.g. patient, slow to anger" onChange={event => edit({ temperament: event.target.value })}/></label>
      <label className="pv-field"><span>Traits <small>one per line, as “trait: how they are” (optional)</small></span>
        <textarea aria-label="Traits" rows={3} value={traits ?? founderTraits(founder)} placeholder={'trust: trusts slowly, after seeing people keep their word\ngenerosity: shares once their own are safe'}
          onChange={event => setTraits(event.target.value)} onBlur={() => { if (traits !== null) { edit(withTraits(traits)); setTraits(null); } }}/></label>
      <div className="pv-field"><span>Skills <small>one or two, level 1 to 5</small></span>
        {founder.skills.map((skill, n) => <div className="pv-row tight" key={n}>
          <input aria-label={'Skill ' + (n + 1)} maxLength={40} value={skill.name} placeholder="e.g. masonry" onChange={event => edit({ skills: founder.skills.map((item, i) => i === n ? { ...item, name: event.target.value } : item) })}/>
          <select aria-label={'Skill ' + (n + 1) + ' level'} value={skill.level} onChange={event => edit({ skills: founder.skills.map((item, i) => i === n ? { ...item, level: Number(event.target.value) } : item) })}>
            {[1, 2, 3, 4, 5].map(level => <option key={level} value={level}>Level {level}</option>)}</select>
          <button type="button" className="pv-icon-button" aria-label={'Remove skill ' + (n + 1)} disabled={founder.skills.length <= formLimits.skillsMin} onClick={() => edit({ skills: founder.skills.filter((_, i) => i !== n) })}><Minus size={14}/></button>
        </div>)}
        {founder.skills.length < formLimits.skillsMax && <button type="button" className="pv-link" onClick={() => edit({ skills: [...founder.skills, { name: '', level: 2 }] })}><Plus size={13}/> Add a second skill</button>}
      </div>
      <div className="pv-field"><span>Household <small>who arrives with them (up to 6)</small></span>
        {members.map((member, n) => <div className="pv-row tight" key={n}>
          <input aria-label={'Member ' + (n + 1) + ' name'} maxLength={40} value={member.name} placeholder="A name" onChange={event => edit({ household: { ...founder.household, members: members.map((item, i) => i === n ? { ...item, name: event.target.value } : item) } })}/>
          <input aria-label={'Member ' + (n + 1) + ' age'} type="number" min={0} max={80} value={Number.isFinite(member.age) ? member.age : ''} onChange={event => edit({ household: { ...founder.household, members: members.map((item, i) => i === n ? { ...item, age: Math.round(event.target.valueAsNumber) } : item) } })}/>
          <button type="button" className="pv-icon-button" aria-label={'Remove member ' + (n + 1)} onClick={() => edit({ household: { ...founder.household, members: members.filter((_, i) => i !== n) } })}><Minus size={14}/></button>
        </div>)}
        {members.length < formLimits.members && <button type="button" className="pv-link" onClick={() => edit({ household: { ...founder.household, members: [...members, { name: '', age: 20 }] } })}><Plus size={13}/> Add a household member</button>}
      </div>
      {issues[seat].length > 0 && <ul className="pv-issues" role="alert" aria-label={'Problems with ' + (founder.name.trim() || 'founder ' + (seat + 1))}>{issues[seat].map(text => <li key={text}><CircleAlert size={14}/>{text}</li>)}</ul>}
    </div>
  </fieldset>;
}

function Land({ draft, options, change }: { draft: WorldDraft; options: SettlementOptions | null; change: (draft: WorldDraft) => void }) {
  return <fieldset className="pv-fieldset"><legend>The land</legend>
    <div className="pv-segments two" role="radiogroup" aria-label="Land">
      <button type="button" role="radio" aria-checked={draft.terrainMode === 'preset'} onClick={() => change({ ...draft, terrainMode: 'preset' })}><strong><Mountain size={14}/> Choose a terrain</strong><small>One of the engine’s landscapes</small></button>
      <button type="button" role="radio" aria-checked={draft.terrainMode === 'describe'} onClick={() => change({ ...draft, terrainMode: 'describe' })}><strong><Sparkles size={14}/> Describe it</strong><small>The world writes it from one line</small></button>
    </div>
    {draft.terrainMode === 'preset' ? <label className="pv-field"><span>Terrain</span>
      <select aria-label="Terrain" value={draft.terrain || options?.defaultTerrain || ''} onChange={event => change({ ...draft, terrain: event.target.value })}>
        {options?.terrains.map(terrain => <option key={terrain.id} value={terrain.id}>{terrain.name}</option>)}</select>
      <small>{options?.terrains.find(item => item.id === (draft.terrain || options.defaultTerrain))?.description}</small></label>
      : <label className="pv-field"><span>Describe the land in one line</span>
        <input aria-label="Land description" maxLength={200} value={draft.terrainPrompt} placeholder="e.g. a cold lake shore with birch woods and a long winter" onChange={event => change({ ...draft, terrainPrompt: event.target.value })}/>
        <small>One extra world call, about {money(worldCall.low)}–{money(worldCall.high)}, counted toward your cap.</small></label>}
  </fieldset>;
}
