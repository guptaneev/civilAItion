import { RotateCcw } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { Best, BestPillar, BestRow, CandidateRow, Maybe } from '../../packages/bench/leaderboard-types.ts';
import { bestPillars, orderBy, shown } from './bench.ts';
import { bestControl, candidateFate, dollars, measureName, percent, pillarNames, plain, scriptNames } from './bench-text.ts';

const signed = (value: Maybe) => value === null ? '—' : (value > 0 ? '+' : '') + shown(value, 1);
const probability = (value: Maybe) => value === null ? '—' : value < .001 ? 'under 0.001' : shown(value, 3);
/** A script is written by its id in the file. */
const nameOf = (row: Pick<BestRow, 'model' | 'label'>) => scriptNames[row.model] ?? row.label;
const sentence = (text: string) => plain(text).replace(/^./, letter => letter.toUpperCase());
const routeText = (row: Pick<BestRow, 'model' | 'route'>) => row.model in scriptNames ? 'script' : row.route === 'plan' ? 'plan route' : 'API route';

function Scores({ rows, best, caption, table }: { rows: BestRow[]; best: Best; caption: string; table: string }) {
  return <table className="bn-table bn-stack" data-table={table}>
    <caption>{caption}</caption>
    <thead><tr><th scope="col">Residents</th><th scope="col">Score</th>{bestPillars.map(id => <th scope="col" key={id}>{pillarNames[id]}</th>)}<th scope="col">Unclipped</th><th scope="col">Worlds</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.model + row.route} data-model={row.model}><th scope="row">{nameOf(row)}<small>{routeText(row)}</small></th>
      <td data-label="Score"><span className="bn-score">{shown(row.score, 1)}</span></td>
      {bestPillars.map(id => <td key={id} data-label={pillarNames[id]}>{best.dropped.includes(id) ? <span className="bn-missing">not counted</span> : shown(row.pillars[id])}</td>)}
      <td data-label="Unclipped">{shown(row.unclipped, 1)}</td><td data-label="Worlds">{row.worlds}</td></tr>)}</tbody></table>;
}

/** A reader's own weights: the order is worked out here from the pillars of every world, and nothing is stored. */
function Weights({ best }: { best: Best }) {
  const [weights, setWeights] = useState(best.weights);
  const order = useMemo(() => orderBy(best, weights), [best, weights]);
  const counted = (id: BestPillar) => !best.dropped.includes(id), total = bestPillars.filter(counted).reduce((sum, id) => sum + weights[id], 0);
  const changed = bestPillars.some(id => weights[id] !== best.weights[id]);
  return <form className="bn-weights" onSubmit={event => event.preventDefault()} aria-label="Your own weights">
    <fieldset className="bn-sliders"><legend>How much should each pillar count?</legend>
      {bestPillars.map(id => { const share = counted(id) && total > 0 ? percent(weights[id] / total) + ' of the score' : counted(id) ? 'no weight' : 'not counted'; return <label key={id}>
        <span>{pillarNames[id]} <output>{counted(id) ? weights[id] + ' · ' + share : share}</output></span>
        <input type="range" min={0} max={100} step={1} value={weights[id]} disabled={!counted(id)} aria-label={pillarNames[id] + ' weight'} aria-valuetext={weights[id] + ', ' + share}
          onChange={event => setWeights({ ...weights, [id]: Number(event.target.value) })}/></label>; })}
      <button type="button" className="bn-reset" disabled={!changed} onClick={() => setWeights(best.weights)}><RotateCcw size={13}/> Reset to the chosen weights</button>
    </fieldset>
    <div className="bn-yours" data-yours={changed}>
      <strong>{changed ? 'The order by your weights' : 'The order by the chosen weights'}</strong>
      <div role="status">{total > 0 ? <ol>{order.map(row => <li key={row.model} data-model={row.model}><span>{row.place ?? '—'}</span><strong>{row.label}</strong><span className="bn-score">{shown(row.score, 1)}</span></li>)}</ol>
        : <p>Give at least one pillar some weight.</p>}</div>
      <p className="bn-note">An order you make here is yours, not a result of the bench. It has no interval, so it cannot say whether a gap is more than chance.</p>
    </div>
  </form>;
}

function Checks({ best, names }: { best: Best; names: Map<string, string> }) {
  const changes = best.checks.filter(check => check.changes).length;
  return <>
    <h3>What would change the answer</h3>
    {best.checks.length > 0 && <p>{changes ? 'First place changes in ' + changes + ' of ' + best.checks.length + ' checks.' : 'First place is the same in all ' + best.checks.length + ' checks.'}</p>}
    {best.checks.length > 0 && <table className="bn-table bn-stack" data-table="best-checks">
      <caption>The score worked out another way</caption>
      <thead><tr><th scope="col">Check</th><th scope="col">Comes first</th>{best.models.map(model => <th scope="col" key={model.model}>{model.label}</th>)}</tr></thead>
      <tbody>{best.checks.map(check => <tr key={check.id} data-changes={check.changes}><th scope="row">{sentence(check.label)}</th>
        <td className="wide" data-label="Comes first">{names.get(check.winner) ?? check.winner} {check.changes && <span className="bn-tag">changes the answer</span>}</td>
        {best.models.map(model => <td key={model.model} data-label={model.label}>{shown(check.scores[model.model], 1)}</td>)}</tr>)}</tbody></table>}
    <table className="bn-table bn-stack" data-table="best-shares">
      <caption>How often each model comes first</caption>
      <thead><tr><th scope="col">Model</th><th scope="col">When the worlds are resampled</th><th scope="col">Over random weightings</th></tr></thead>
      <tbody>{best.models.map(row => <tr key={row.model}><th scope="row">{row.label}</th><td data-label="Worlds resampled">{percent(row.winShare)}</td><td data-label="Random weightings">{percent(row.weightShare)}</td></tr>)}</tbody></table>
  </>;
}

function Candidates({ best }: { best: Best }) {
  const scripts = ['random-legal', 'greedy', 'busy-quiet', 'busy', 'cooperator'];
  const table = (pillar: 'cooperation' | 'governance', rows: CandidateRow[]) => <table key={pillar} className="bn-table bn-stack" data-table={'candidates-' + pillar}>
    <caption>{pillarNames[pillar]}{!rows.some(row => row.chosen) && ': none was chosen'}</caption>
    <thead><tr><th scope="col">Measure</th><th scope="col">What became of it</th>{scripts.map(id => <th scope="col" key={id}>{scriptNames[id]}</th>)}{best.models.map(model => <th scope="col" key={model.model}>{model.label}</th>)}</tr></thead>
    <tbody>{rows.map(row => { const control = bestControl(row); return <tr key={row.id} className={row.chosen ? 'chosen' : undefined} data-candidate={row.id}><th scope="row">{plain(row.label)}</th>
      <td className="wide" data-label="What became of it">{candidateFate(row)}</td>
      {scripts.map(id => <td key={id} data-label={scriptNames[id]}>{shown(row.choose[id], 2)}{row.test && <small>held out {shown(row.test[id], 2)}</small>}</td>)}
      {best.models.map(model => { const value = row.models?.[model.model] ?? null; return <td key={model.model} data-label={model.label}>{shown(value, 2)}{value !== null && control !== null && value < control && <small>below a control script</small>}</td>; })}</tr>; })}</tbody></table>;
  return <section className="bn-section bn-after" aria-labelledby="bn-c-h">
    <h2 id="bn-c-h">How cooperation and governance were measured</h2>
    <p className="bn-note">Each candidate is a share from 0 to 1. A good one is high for a script that cooperates and low for four control scripts: one random, one that grabs, and two that act at random but about as often as the cooperating script, one a little less and one a little more. At most one per pillar was chosen on the first worlds, then tested on held-out worlds. Passing shows that a measure separates these scripts, not that it captures the whole pillar. “Below a control script” compares the means in this table; the scripts played fewer worlds than the models.</p>
    {(['cooperation', 'governance'] as const).map(pillar => ({ pillar, rows: best.candidates.filter(row => row.pillar === pillar) })).filter(group => group.rows.length).map(group => table(group.pillar, group.rows))}
  </section>;
}

function CostTable({ best }: { best: Best }) {
  return <section className="bn-section bn-after" aria-labelledby="bn-v-h">
    <h2 id="bn-v-h">Score against cost</h2>
    <p className="bn-note">Plan use and API dollars are different kinds of cost and are never added.</p>
    <table className="bn-table bn-stack" data-table="best-costs">
      <caption className="sr-only">Score and cost per run, by model</caption>
      <thead><tr><th scope="col">Model</th><th scope="col">Score</th><th scope="col">Share of a plan week, per run</th><th scope="col">API dollars, per run</th></tr></thead>
      <tbody>{best.costs.map((row, index) => <tr key={index}><th scope="row">{row.label}</th><td data-label="Score">{shown(row.score, 1)}</td><td data-label="Plan week, per run">{percent(row.planWeekPerRun)}</td><td data-label="API, per run">{dollars(row.apiDollarsPerRun)}</td></tr>)}</tbody></table>
  </section>;
}

/** The weighted best-model score. The headline is printed as the file has it: its wording was fixed before the scores were known. */
export function BenchBest({ best }: { best: Best }) {
  const names = new Map([...best.beside, ...best.models].map(row => [row.model, nameOf(row)]));
  // A measure can be counted and never missing: said for the ranked models, left out for the rows beside them.
  const missing = [...best.models.filter(row => Object.keys(row.missing).length), ...best.beside.filter(row => Object.values(row.missing).some(runs => runs > 0))]
    .map(row => ({ name: nameOf(row) + (row.route === 'api' && !(row.model in scriptNames) && !/API/.test(row.label) ? ' (API)' : ''), list: Object.entries(row.missing).filter(([, runs]) => runs > 0) }));
  return <>
    <section className="bn-best" aria-labelledby="bn-b-h" data-best={best.winner}>
      <h2 id="bn-b-h">The best model <span className="bn-tag">exploratory</span></h2>
      <p className="bn-headline">{best.headline}</p>
      {best.caution && <p>{best.caution}</p>}
      <p className="bn-note">Exploratory: the weights and the rules for new measures were set after the first results had been seen. The registered ranking, with its bands, is further down.</p>
      <Scores rows={best.models} best={best} caption="The ranked models" table="best-models"/>
      <p className="bn-note">Weights: {bestPillars.map(id => pillarNames[id].toLowerCase() + ' ' + best.weights[id] + (best.dropped.includes(id) ? ' (not counted)' : '')).join(', ')}. Pillars run from 0 to 100 and are cut off at both ends; the unclipped score is not.</p>
      {best.pairs.length > 0 && <table className="bn-table bn-stack" data-table="best-pairs">
        <caption>The gaps, and what each pillar adds to them</caption>
        <thead><tr><th scope="col">Pair</th><th scope="col">Gap</th><th scope="col">Unadjusted 95% interval</th><th scope="col">Adjusted p</th>{bestPillars.map(id => <th scope="col" key={id}>{pillarNames[id]}</th>)}</tr></thead>
        <tbody>{best.pairs.map(pair => <tr key={pair.a + pair.b}><th scope="row">{names.get(pair.a) ?? pair.a} minus {names.get(pair.b) ?? pair.b}</th>
          <td data-label="Gap"><span className="bn-score">{signed(pair.difference)}</span></td><td data-label="Unadjusted 95% interval">{pair.low === null || pair.high === null ? '—' : shown(pair.low, 1) + ' to ' + shown(pair.high, 1)}</td><td data-label="Adjusted p">{probability(pair.pHolm)}</td>
          {bestPillars.map(id => <td key={id} data-label={pillarNames[id]}>{best.dropped.includes(id) ? '—' : signed(pair.parts[id])}</td>)}</tr>)}</tbody></table>}
      <Checks best={best} names={names}/>
      <h3>Try your own weights</h3>
      <Weights best={best}/>
      {best.beside.length > 0 && <>
        <Scores rows={best.beside} best={best} caption="Beside the ranking: these cannot win" table="best-beside"/>
        <p className="bn-note">Scripts are scored on fewer worlds, and on fewer pillars where a dash shows, so their scores cannot be set directly against the ones above.</p></>}
      {missing.length > 0 && <p className="bn-note">Runs that scored 0 on a measure because residents never made the chance for it: {missing.map(({ name, list }) => name + ': ' + (list.map(([id, runs]) => measureName(id).toLowerCase() + ' ' + runs).join(', ') || 'none')).join('; ')}.</p>}
      {best.notes.length > 0 && <ul className="bn-reasons">{best.notes.map((note, index) => <li key={index}><p>{plain(note)}</p></li>)}</ul>}
    </section>
    {best.candidates.length > 0 && <Candidates best={best}/>}
    {best.costs.length > 0 && <CostTable best={best}/>}
  </>;
}
