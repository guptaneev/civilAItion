import type { FableTable, Leaderboard } from '../../packages/bench/leaderboard-types.ts';
import { bestPillars, scenarioLabel, shown } from './bench.ts';
import { measureName, notValidated, pillarNames, plain } from './bench-text.ts';
import { JudgeMark } from './BenchJudge.tsx';

/** "riverbank/2" as a reader would say it. */
const worldLabel = (key: string) => { const [scenario, seed] = key.split('/'); return scenarioLabel(scenario) + (seed ? ' seed ' + seed : ''); };

/** Full Fable runs beside the other models on the same worlds only. In the order of the file: this is not a ranking. */
export function BenchFable({ fable, board }: { fable: FableTable; board: Leaderboard }) {
  // Counts read best with one decimal, shares with two.
  const digits = (id: string) => fable.rows.some(row => Math.abs(row.values[id] ?? 0) >= 10) ? 1 : 2;
  const measures = [...new Set(fable.rows.flatMap(row => Object.keys(row.values)))];
  return <section className="bn-section bn-after" aria-labelledby="bn-f-h">
    <h2 id="bn-f-h">Fable, on {fable.worlds.length} {fable.worlds.length === 1 ? 'world' : 'worlds'} <span className="bn-tag">not ranked</span></h2>
    <p className="bn-note">Every row uses only these worlds: {fable.worlds.map(worldLabel).join(', ')}. {plain(fable.note)}</p>
    <table className="bn-table bn-stack" data-table="fable">
      <caption>Same worlds, same weights</caption>
      <thead><tr><th scope="col">Model</th><th scope="col">Score</th>{bestPillars.map(id => <th scope="col" key={id}>{pillarNames[id]}</th>)}<th scope="col">Runs</th></tr></thead>
      <tbody>{fable.rows.map(row => <tr key={row.model + row.route}><th scope="row">{row.label}<small>{row.route === 'plan' ? 'plan route' : 'API route'}</small></th>
        <td data-label="Score">{shown(row.score, 1)}</td>{bestPillars.map(id => <td key={id} data-label={pillarNames[id]}>{shown(row.pillars[id])}</td>)}<td data-label="Runs">{row.runs}</td></tr>)}</tbody></table>
    {measures.length > 0 && <table className="bn-table bn-stack" data-table="fable-measures">
      <caption>The measures, each in its own unit</caption>
      <thead><tr><th scope="col">Measure</th>{fable.rows.map(row => <th scope="col" key={row.model + row.route}>{row.label}</th>)}</tr></thead>
      <tbody>{measures.map(id => <tr key={id}><th scope="row">{measureName(id)}{notValidated(board, id) && <> <JudgeMark/></>}</th>
        {fable.rows.map(row => <td key={row.model + row.route} data-label={row.label}>{shown(row.values[id], digits(id))}</td>)}</tr>)}</tbody></table>}
  </section>;
}
