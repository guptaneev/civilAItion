import type { Scenario } from '../../packages/contracts/settlement.ts';

/**
 * Starter scenarios as starting conditions: picking one loads its founders, hazard and horizon into the editor, where
 * everything stays editable. The scenarios come from the server; the viewer adds none of its own.
 */
export function ScenarioPicker({ scenarios, chosen, pick }: { scenarios: Scenario[]; chosen: string; pick: (scenario: Scenario | null) => void }) {
  const current = scenarios.find(scenario => scenario.id === chosen);
  return <fieldset className="starting-profile scenario-picker"><legend>Starting conditions</legend>
    <label className="field">Scenario<select aria-label="Scenario" value={chosen} onChange={event => pick(scenarios.find(scenario => scenario.id === event.target.value) ?? null)}>
      <option value="">Default founders</option>
      {scenarios.map(scenario => <option key={scenario.id} value={scenario.id}>{scenario.title}</option>)}</select></label>
    {current && <p className="modal-intro" data-scenario={current.id}>{current.description} · {current.setup.years} years · {current.setup.hazard} hazard · founders {current.setup.founders.map(founder => founder.name).join(', ')}</p>}
  </fieldset>;
}
