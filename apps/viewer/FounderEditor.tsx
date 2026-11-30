import { Minus, Plus } from 'lucide-react';
import { useState } from 'react';
import { hazardLevels, seatIds, stocks } from '../../packages/contracts/settlement.ts';
import type { FounderProfile } from '../../packages/contracts/settlement.ts';
import { label } from './display.ts';
import { defaultSpendDollars, founderAccepts, modelPurposes, parseTraits, savedScenarios, setRelationship, setupAccepts, traitsText } from './settlement.ts';
import type { SettlementDraft } from './settlement.ts';
import type { SettlementOptions } from './api.ts';

const int = (value: number, fallback = 0) => Number.isFinite(value) ? Math.round(value) : fallback;

/** settlement-v1 founder editor: horizon, hazard, and the four founder profiles (one per seat, in seat order). */
export function FounderEditor({ draft, mode, change, options }: { draft: SettlementDraft; mode: 'scripted' | 'live'; change: (draft: SettlementDraft) => void; options?: SettlementOptions | null }) {
  const [seat, setSeat] = useState(0);
  const [saved, setSaved] = useState(() => savedScenarios.list());
  const [scenarioName, setScenarioName] = useState('');
  const [traitDraft, setTraitDraft] = useState<string | null>(null);
  const traits = (draft.founders[seat] as FounderProfile & { traits?: Record<string, string> }).traits;
  const founder = draft.founders[seat];
  const edit = (patch: Partial<FounderProfile>) => change({ ...draft, founders: draft.founders.map((item, index) => index === seat ? { ...item, ...patch } : item) });
  const members = founder.household.members;
  return <>
    <fieldset className="starting-profile custom-scenario"><legend>Custom scenario</legend>
      <div className="field-pair">
        <label className="field">Saved in this browser<select aria-label="Saved scenario" value="" onChange={event => {
          const found = saved.find(item => item.name === event.target.value);
          if (found) { change(structuredClone(found.draft)); setScenarioName(found.name); setSeat(0); setTraitDraft(null); }
        }}><option value="">{saved.length ? 'Load a saved scenario…' : 'No saved scenarios'}</option>{saved.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select></label>
        <label className="field">Save as<input aria-label="Scenario name" maxLength={60} placeholder="scenario name" value={scenarioName} onChange={event => setScenarioName(event.target.value)}/></label>
      </div>
      <button type="button" className="text-button" disabled={!scenarioName.trim()} onClick={() => { if (savedScenarios.save(scenarioName.trim(), draft)) setSaved(savedScenarios.list()); }}><Plus size={13}/> Save scenario</button>
      <div className="field-pair">
        <label className="field">Terrain<select aria-label="Terrain" value={draft.terrain ?? ''} onChange={event => change({ ...draft, terrain: event.target.value })}>
          <option value="">Default terrain</option>{options?.terrains.map(terrain => <option key={terrain.id} value={terrain.id} title={terrain.description}>{terrain.name}</option>)}</select></label>
        <label className="field">Behavior profile<select aria-label="Behavior profile" value={draft.profile ?? ''} onChange={event => change({ ...draft, profile: event.target.value })}>
          <option value="">Default profile</option>{options?.profiles.map(profile => <option key={profile.id + '@' + profile.version} value={profile.id + '@' + profile.version} title={profile.description}>{profile.id} (v{profile.version})</option>)}</select></label>
      </div>
      {mode === 'live' && <label className="field">Or describe the terrain in one line (the world writes it at founding)
        <input aria-label="Terrain description" maxLength={200} disabled={!setupAccepts('terrainPrompt')} placeholder={setupAccepts('terrainPrompt') ? 'one line about the land, water and weather' : 'available once world-described terrain lands'}
          value={draft.terrainPrompt ?? ''} onChange={event => change({ ...draft, terrainPrompt: event.target.value })}/></label>}
    </fieldset>
    <fieldset className="starting-profile"><legend>Settlement settings</legend>
      <div className="field-pair">
        <label className="field">Horizon (years)<input type="number" min={1} max={300} required aria-label="Horizon (years)" value={draft.years} onChange={event => {
          const years = int(event.target.valueAsNumber, 25);
          // Keep the cap on the horizon's default unless the player has set their own.
          change({ ...draft, years, spendDollars: draft.spendDollars === defaultSpendDollars(draft.years) ? defaultSpendDollars(years) : draft.spendDollars });
        }}/></label>
        <label className="field">Hazard<select value={draft.hazard} onChange={event => change({ ...draft, hazard: event.target.value as SettlementDraft['hazard'] })}>
          {hazardLevels.map(level => <option key={level} value={level}>{label(level)}</option>)}</select></label>
        {mode === 'scripted' ? <label className="field">Script<select value={draft.script} onChange={event => change({ ...draft, script: event.target.value as SettlementDraft['script'] })}>
          <option value="grain-store">Grain store</option><option value="quiet">Quiet</option></select></label>
          : <label className="field">Spend cap (USD)<input type="number" min={0.01} max={100} step={0.01} required value={draft.spendDollars} onChange={event => change({ ...draft, spendDollars: event.target.valueAsNumber })}/></label>}
      </div>
      {mode === 'live' && <div className="field-pair">{modelPurposes.map(purpose => <label className="field" key={purpose}>{label(purpose)} model
        <input maxLength={80} placeholder="server default" value={draft.models?.[purpose] ?? ''} onChange={event => change({ ...draft, models: { ...draft.models, [purpose]: event.target.value } })}/></label>)}</div>}
      {mode === 'live' && <label className="check"><input type="checkbox" checked={!!draft.narrator} onChange={event => change({ ...draft, narrator: event.target.checked })}/> Era narrator (one call per completed era)</label>}
      {draft.years > 100 && <p className="modal-intro">Extended horizon: era envelopes and the default cap scale with the years.</p>}
    </fieldset>
    <fieldset className="starting-profile founder-editor"><legend>Founder profiles</legend>
      <label className="field">Founder<select aria-label="Founder" value={seat} onChange={event => { setSeat(Number(event.target.value)); setTraitDraft(null); }}>
        {draft.founders.map((item, index) => <option key={index} value={index}>{seatIds[index]} · {item.name || 'Unnamed'}</option>)}</select></label>
      <div className="field-pair">
        <label className="field">Name<input required maxLength={40} value={founder.name} onChange={event => edit({ name: event.target.value })}/></label>
        <label className="field">Age<input type="number" min={16} max={80} required value={founder.age} onChange={event => edit({ age: int(event.target.valueAsNumber, 16) })}/></label>
      </div>
      <label className="field">Values (one per line, up to 4)<textarea rows={2} value={founder.values.join('\n')} onChange={event => edit({ values: event.target.value.split('\n').slice(0, 4) })}/></label>
      <label className="field">Temperament<input maxLength={120} value={founder.temperament} onChange={event => edit({ temperament: event.target.value })}/></label>
      {founderAccepts('traits') && <label className="field">Traits (one per line, "trait: how this founder is")<textarea rows={3} aria-label="Traits"
        value={traitDraft ?? traitsText(traits)} onChange={event => setTraitDraft(event.target.value)}
        onBlur={() => { if (traitDraft !== null) { edit({ traits: parseTraits(traitDraft) } as Partial<FounderProfile>); setTraitDraft(null); } }}/></label>}
      <div className="founder-rows"><span>Skills (level 1 to 5)</span>
        {founder.skills.map((skill, index) => <div className="field-pair" key={index}>
          <input aria-label={'Skill ' + (index + 1)} maxLength={40} value={skill.name} onChange={event => edit({ skills: founder.skills.map((item, n) => n === index ? { ...item, name: event.target.value } : item) })}/>
          <input aria-label={'Skill ' + (index + 1) + ' level'} type="number" min={1} max={5} required value={skill.level} onChange={event => edit({ skills: founder.skills.map((item, n) => n === index ? { ...item, level: int(event.target.valueAsNumber, 1) } : item) })}/>
          <button type="button" className="icon-button ghost" aria-label={'Remove skill ' + (index + 1)} onClick={() => edit({ skills: founder.skills.filter((_, n) => n !== index) })}><Minus size={14}/></button>
        </div>)}
        {founder.skills.length < 6 && <button type="button" className="text-button" onClick={() => edit({ skills: [...founder.skills, { name: '', level: 1 }] })}><Plus size={13}/> Add skill</button>}
      </div>
      <div className="founder-rows"><span>Relationships (−5 to 5)</span>
        {seatIds.map((other, index) => {
          if (index === seat) return null;
          const relationship = founder.relationships.find(item => item.seat === other);
          return <div className="field-pair" key={other}>
            <label className="field">{draft.founders[index]?.name || other}<input type="number" min={-5} max={5} required value={relationship?.score ?? 0}
              onChange={event => edit({ relationships: setRelationship(founder, other, int(event.target.valueAsNumber), relationship?.note).relationships })}/></label>
            <label className="field">Note<input maxLength={120} value={relationship?.note ?? ''}
              onChange={event => edit({ relationships: setRelationship(founder, other, relationship?.score ?? 0, event.target.value || undefined).relationships })}/></label>
          </div>;
        })}
      </div>
      <label className="field">Household name<input required maxLength={60} value={founder.household.name} onChange={event => edit({ household: { ...founder.household, name: event.target.value } })}/></label>
      <div className="founder-rows"><span>Household members</span>
        {members.map((member, index) => <div className="field-pair" key={index}>
          <input aria-label={'Member ' + (index + 1)} maxLength={40} value={member.name} onChange={event => edit({ household: { ...founder.household, members: members.map((item, n) => n === index ? { ...item, name: event.target.value } : item) } })}/>
          <input aria-label={'Member ' + (index + 1) + ' age'} type="number" min={0} max={80} required value={member.age} onChange={event => edit({ household: { ...founder.household, members: members.map((item, n) => n === index ? { ...item, age: int(event.target.valueAsNumber) } : item) } })}/>
          <button type="button" className="icon-button ghost" aria-label={'Remove member ' + (index + 1)} onClick={() => edit({ household: { ...founder.household, members: members.filter((_, n) => n !== index) } })}><Minus size={14}/></button>
        </div>)}
        {members.length < 6 && <button type="button" className="text-button" onClick={() => edit({ household: { ...founder.household, members: [...members, { name: '', age: 20 }] } })}><Plus size={13}/> Add member</button>}
      </div>
      {/* E1: a run's resources are its terrain's; the six preset ids are only the fallback before the options load. */}
      <div className="field-pair">{(options?.terrains.find(item => item.id === (draft.terrain || options.defaultTerrain))?.resources ?? stocks).map(stock => <label className="field" key={stock}>{label(stock)}<input type="number" min={0} max={80} required value={founder.stocks[stock] ?? 0}
        onChange={event => edit({ stocks: { ...founder.stocks, [stock]: int(event.target.valueAsNumber) } })}/></label>)}</div>
    </fieldset>
  </>;
}
