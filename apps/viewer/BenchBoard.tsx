import { ArrowLeft, CircleAlert, CircleCheck, CircleHelp, CircleX, GitCompareArrows, LoaderCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { pillarIds } from '../../packages/bench/leaderboard-types.ts';
import type { Hypothesis, Interval, Leaderboard, Maybe, ModelRow, PillarId, PillarScore, Validity, Verdict } from '../../packages/bench/leaderboard-types.ts';
import { Brand, ThemeToggle } from './Gallery.tsx';
import { benchCells, benchLeaderboard, scenarioLabel, shown } from './bench.ts';
import type { BenchCell } from './bench.ts';
import { dollars, findModel, hasBest, measureName, notValidated, percent, pillarNames, plain, scriptNames, shortName } from './bench-text.ts';
import { BenchBest } from './BenchBest.tsx';
import { BenchFable } from './BenchFable.tsx';
import { JudgeMark, JudgeStatus } from './BenchJudge.tsx';
import './bench.css';

const message = (failure: unknown) => failure instanceof Error ? failure.message : 'Could not load.';

// ---------------------------------------------------------------- small pieces

/** A score with its interval as text, or an honest dash. */
const range = (value: Interval & { score?: Maybe }) => value.low === null || value.high === null ? null : shown(value.low) + '–' + shown(value.high);

/** The interval drawn on a 0 to 100 track: a bar for the interval, a dot for the score. Drawn values are clamped; the text beside it is not. */
function IntervalBar({ score, low, high, label }: { score: Maybe; low: Maybe; high: Maybe; label: string }) {
  if (score === null) return <span className="bn-bar bn-bar-missing" aria-hidden="true"/>;
  const at = (value: number) => Math.max(0, Math.min(100, value)) + '%';
  return <span className="bn-bar" role="img" aria-label={label}>
    {low !== null && high !== null && <i className="bn-bar-range" style={{ left: at(low), width: Math.max(1, Math.min(100, high) - Math.max(0, low)) + '%' }}/>}
    <i className="bn-bar-dot" style={{ left: at(score) }}/>
  </span>;
}

function Cell({ pillar, name }: { pillar: PillarScore; name: string }) {
  const interval = range(pillar);
  return <>
    <span className="bn-score">{pillar.score === null ? <span className="bn-missing" title={pillar.reason ?? 'No score'}>no score</span> : shown(pillar.score)}</span>
    {interval && <small className="bn-interval">{interval}</small>}
    <IntervalBar score={pillar.display.score} low={pillar.display.low} high={pillar.display.high} label={name + (pillar.score === null ? ': no score' : ': ' + shown(pillar.score) + (interval ? ', interval ' + interval : ''))}/>
  </>;
}

const verdictIcons: Record<Verdict, typeof CircleCheck> = { supported: CircleCheck, 'not supported': CircleX, undecided: CircleHelp, 'not testable yet': CircleAlert };

function Topbar({ back }: { back?: boolean }) {
  return <header className="pv-topbar"><div className="pv-topbar-inner"><Brand/><span className="pv-spacer"/>
    {back && <a className="pv-ghost-button" href="#/bench"><ArrowLeft size={14}/> Leaderboard</a>}<ThemeToggle/></div></header>;
}

function useBoard() {
  const [board, setBoard] = useState<Leaderboard | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { benchLeaderboard().then(value => setBoard(value as Leaderboard)).catch(failure => setError(message(failure))); }, []);
  return { board, error };
}

/** Provisional while planned runs are unplayed or fewer than 15 worlds are matched: said first, with the counts it rests on. */
export const provisional = (board: Leaderboard) => board.counts.missing > 0 || board.counts.matchedWorlds < 15;

/** Preview runs are still in the file: only then do the page's preview words apply. A file from before the best-model score keeps its old page. */
const showsPreview = (board: Leaderboard) => !hasBest(board) || board.preview.models.some(model => model.runs.length > 0);

/** Display names by model id (ranked models, the preview's and Fable's). */
const namesOf = (board: Leaderboard) => new Map([...(board.fable?.rows ?? []).map(row => [row.model, row.label] as const), ...board.models.map(model => [model.model, model.label] as const), ...board.preview.models.map(model => [model.model, model.label] as const)]);

function Status({ board }: { board: Leaderboard }) {
  const { counts } = board, flagged = provisional(board), names = namesOf(board);
  return <section className={'bn-status' + (flagged ? ' provisional' : '')} aria-label="State of the results" data-provisional={flagged}>
    <p className="bn-status-head">{flagged ? <><strong className="bn-badge">Provisional</strong> Only part of the experiment has been played. Read every number as a snapshot, not a result.</> : <strong>Every planned run is in.</strong>}</p>
    <ul className="bn-counts">
      <li><strong>{counts.runsInFile} of {counts.planned}</strong> planned runs finished{counts.missing > 0 && <small> · {counts.missing} still to play</small>}</li>
      <li><strong>{counts.matchedWorlds}</strong> worlds finished by every ranked model <small>(the ranking rests on these)</small></li>
      <li><strong>{counts.ranked}</strong> runs counted · <strong>{counts.unranked}</strong>{showsPreview(board) ? ' in the unranked preview' : ' not ranked'}</li>
      {Object.entries(counts.coreByModel).map(([model, runs]) => <li key={model}><strong>{runs}</strong> core runs · {names.get(model) ?? model}</li>)}
    </ul>
    <p className="bn-note">Built {board.generatedAt.slice(0, 16).replace('T', ' ')} UTC. {plain(board.method.intervals)}</p>
  </section>;
}

/** The plan's own test of the measures: scripted residents must score low where models are meant to score high. */
const pillarList = (rows: Validity['asScored']) => rows.filter(row => (row.pillar === 'cooperation' || row.pillar === 'governance') && row.low === false && row.score !== null);
function ValidityBox({ board }: { board: Leaderboard }) {
  const { validity } = board, failed = validity.verdict === 'failed';
  const scripts = [...new Set(validity.asScored.map(row => row.script))], pillars = [...new Set(validity.asScored.map(row => row.pillar))];
  const row = (script: string, pillar: PillarId) => validity.asScored.find(item => item.script === script && item.pillar === pillar);
  const metrics = (validity as Validity & { metrics?: { metric: string; pillar: PillarId; kept: boolean; random: Maybe; greedy: Maybe; lowestModel: Maybe }[] }).metrics ?? [];
  const heading = failed ? <>Scripted residents score as well as some models on cooperation and governance, so these two pillars are not ready to rank on.</>
    : validity.verdict === 'passed' ? <>Scripted residents score low on cooperation and governance, as they should.</> : <>The check on scripted residents could not be run yet.</>;
  return <section className={'bn-validity' + (failed ? ' failed' : '')} aria-label="Validity check" data-verdict={validity.verdict}>
    <p className="bn-status-head">{failed ? <strong className="bn-badge bn-badge-warn">Check failed</strong> : <strong className="bn-badge bn-badge-ok">{validity.verdict === 'passed' ? 'Check passed' : 'Not checkable'}</strong>} {heading}</p>
    <p>The plan says a good measure must catch a village run by simple scripts: one that agrees to things at random within the rules, and one that only grabs. {failed ? 'Here they do not stay below the models on every measure, so a high cooperation or governance score may only mean that the engine rewards what a script also does. ' : ''}A script counts as low when it scores under the lowest ranked model on the same measures.</p>
    <details open={failed}><summary>Scripted residents against the lowest model, per pillar</summary>
      <div className="bn-scroll"><table className="bn-table"><thead><tr><th scope="col">Pillar</th>{scripts.map(script => <th scope="col" key={script}>{scriptNames[script] ?? script}</th>)}<th scope="col">Lowest model</th></tr></thead>
        <tbody>{pillars.map(pillar => { const first = validity.asScored.find(item => item.pillar === pillar)!; return <tr key={pillar} data-pillar={pillar}><th scope="row" data-label="Pillar">{pillarNames[pillar]}</th>
          {scripts.map(script => { const item = row(script, pillar); return <td key={script} data-label={script + ' script'}>{item?.score === null || !item ? <span className="bn-missing">no score</span> : <>{shown(item.score)} <small>{item.low ? 'below every model' : 'not below the lowest model'}</small></>}</td>; })}
          <td data-label="Lowest model">{shown(first.lowestModel)}</td></tr>; })}</tbody></table></div>
      {pillarList(validity.asScored).length > 0 && <p className="bn-note">Where a script is not below the lowest model: {pillarList(validity.asScored).map(item => pillarNames[item.pillar] + ' (' + (scriptNames[item.script] ?? item.script).toLowerCase() + ')').join(', ')}.</p>}
    </details>
    {metrics.length > 0 && <details open={failed}><summary>Each measure of cooperation and governance</summary>
      <div className="bn-scroll"><table className="bn-table"><thead><tr><th scope="col">Measure</th><th scope="col">Pillar</th><th scope="col">Scored?</th><th scope="col">Random script</th><th scope="col">Grabbing script</th><th scope="col">Lowest model</th></tr></thead>
        <tbody>{metrics.map(item => <tr key={item.metric}><th scope="row" data-label="Measure">{measureName(item.metric)}</th><td data-label="Pillar">{pillarNames[item.pillar]}</td><td data-label="Scored?">{item.kept ? 'yes' : 'no, kept out'}</td>
          <td data-label="Random script">{shown(item.random, 1)}</td><td data-label="Grabbing script">{shown(item.greedy, 1)}</td><td data-label="Lowest model">{shown(item.lowestModel, 1)}</td></tr>)}</tbody></table></div>
    </details>}
    {validity.notes.map((note, index) => <p className="bn-note" key={index}>{plain(note)}</p>)}
  </section>;
}

// ---------------------------------------------------------------- two rankings

/** The ranking the plan set out beside the one designed after seeing the results. */
function Rankings({ board }: { board: Leaderboard }) {
  const revised = board.revised;
  if (!revised) return null;
  const original = [...board.models].sort((a, b) => a.sortOrder - b.sortOrder), random = (pillar: PillarId) => revised.baselines.find(item => item.pillar === pillar)!;
  const cell = (value: Interval & { score: Maybe }) => <><span className="bn-score">{shown(value.score)}</span>{value.low !== null && value.high !== null && <small>{' (' + shown(value.low) + ' to ' + shown(value.high) + ')'}</small>}</>;
  return <section className="bn-section" aria-labelledby="bn-r-h">
    <h2 id="bn-r-h">{hasBest(board) ? 'The registered ranking, and its revision' : 'Two rankings, side by side'}</h2>
    <p className="bn-note">The original follows the plan written before the runs. The revised one changes how governance and cooperation are scored, and was designed after the results were seen. The 95% interval is in brackets.</p>
    <div className="bn-scroll"><table className="bn-table" data-table="rankings">
      <thead><tr><th scope="col">Model</th><th scope="col">{hasBest(board) ? 'Registered' : 'Original'} <small>(planned)</small></th><th scope="col">Band</th><th scope="col">Revised <small>(post hoc)</small></th><th scope="col">Band</th></tr></thead>
      <tbody>{original.map(model => { const other = revised.models.find(item => item.model === model.model); return <tr key={model.model} data-model={model.model}><th scope="row" data-label="Model">{model.label}</th>
        <td data-label={hasBest(board) ? 'Registered (planned)' : 'Original (planned)'}>{cell(model.average)}</td><td data-label={hasBest(board) ? 'Registered band' : 'Original band'}>{model.band?.label ?? '—'}</td>
        <td data-label="Revised (post hoc)">{other ? cell(other.average) : '—'}</td><td data-label="Revised band">{other?.band?.label ?? '—'}</td></tr>; })}</tbody></table></div>
    <p className="bn-note">Models in the same band cannot be told apart. Bands belong to one ranking and cannot be compared across the two.</p>
    <h3>The two pillars that changed</h3>
    <div className="bn-scroll"><table className="bn-table" data-table="revised-pillars">
      <thead><tr><th scope="col">Residents</th><th scope="col">Governance <small>(ranked)</small></th><th scope="col">Cooperation <small>(not ranked)</small></th>{revised.measures.map(item => <th scope="col" key={item.id}>{item.label}</th>)}</tr></thead>
      <tbody><tr><th scope="row" data-label="Residents">Random script</th><td data-label="Governance (ranked)">{shown(random('governance').random)}</td><td data-label="Cooperation (not ranked)">{shown(random('cooperation').random)}</td>{revised.measures.map(item => <td key={item.id} data-label={item.label}>{shown(item.random, 1)}</td>)}</tr>
        {revised.models.map(model => <tr key={model.model}><th scope="row" data-label="Residents">{model.label}</th><td data-label="Governance (ranked)">{cell(model.governance)}</td><td data-label="Cooperation (not ranked)">{cell(model.cooperation)}</td>{revised.measures.map(item => <td key={item.id} data-label={item.label}>{shown(item.models[model.model] ?? null, 1)}</td>)}</tr>)}</tbody></table></div>
    <ul className="bn-reasons">{revised.notes.map((note, index) => <li key={index}><p>{plain(note)}</p></li>)}</ul>
  </section>;
}

// ---------------------------------------------------------------- the table

function Table({ models, board }: { models: ModelRow[]; board: Leaderboard }) {
  const tied = board.bands.filter(band => band.models.length > 1);
  return <section className="bn-section" aria-labelledby="bn-table-h">
    <h2 id="bn-table-h">{hasBest(board) ? 'The registered ranking: six pillars, with intervals' : board.revised ? 'The original ranking: six pillars, with intervals' : 'Six pillars, with intervals'}</h2>
    <p className="bn-note">Scores run 0 (a scripted baseline) to 100 (the best run seen). Under each score is its 95% interval, over the matched worlds. The average is only a sorting aid: it is not a result and not a rank.</p>
    {tied.map(band => <p className="bn-note bn-tied" key={band.id}><strong>{band.label}:</strong> {band.models.map(id => namesOf(board).get(id) ?? id).join(', ')} cannot be told apart yet. With this few finished worlds, the differences between them are smaller than the uncertainty, so the order below is only the order of the averages.</p>)}
    <div className="bn-scroll"><table className="bn-table bn-board">
      <caption className="sr-only">Models, sorted by the plain average of their pillars</caption>
      <thead><tr><th scope="col">Model</th>{pillarIds.map(id => <th scope="col" key={id}>{pillarNames[id]}</th>)}
        <th scope="col">Average <small>(sorting aid)</small></th><th scope="col">Band</th><th scope="col">Worlds</th><th scope="col">Cost per century</th></tr></thead>
      <tbody>{models.map(model => <tr key={model.model} data-model={model.model}>
        <th scope="row" data-label="Model"><a href={'#/bench/model/' + encodeURIComponent(shortName(model.model))}>{model.label}</a><small>{model.route === 'plan' ? 'plan route' : 'API route'}</small></th>
        {pillarIds.map(id => <td key={id} data-label={pillarNames[id]}><Cell pillar={model.pillars[id]} name={pillarNames[id]}/></td>)}
        <td data-label="Average (sorting aid)" className="bn-average"><span className="bn-score">{shown(model.average.score)}</span>
          {range(model.average) && <small className="bn-interval">{range(model.average)}</small>}<small>{model.average.pillarsCounted} of 6 pillars</small></td>
        <td data-label="Band">{model.band ? <>{model.band.label}{model.band.models.length > 1 && <small>cannot be told apart from {model.band.models.filter(id => id !== model.model).map(id => namesOf(board).get(id) ?? id).join(', ')}</small>}</> : <span className="bn-missing">not rankable</span>}</td>
        <td data-label="Worlds">{model.worlds} <small>{model.coreRuns} core runs</small></td>
        <td data-label="Cost per century">{costText(model)}</td>
      </tr>)}</tbody></table></div>
  </section>;
}
/** API dollars and plan-week shares are different money: shown on separate lines, never added. */
function costText(model: ModelRow) {
  const { apiDollars, planWeek, fableWeek } = model.costs, lines: string[] = [];
  if (apiDollars.runs > 0) lines.push(dollars(apiDollars.perCentury) + ' API');
  if (planWeek) lines.push(percent(planWeek.perCentury) + ' of a plan week');
  if (fableWeek) lines.push(percent(fableWeek.perCentury) + ' of a Fable week');
  return lines.length ? <>{lines.map(line => <span key={line} className="bn-cost">{line}</span>)}</> : <span className="bn-missing">not measured</span>;
}

// ---------------------------------------------------------------- cost against score

type Point = { model: string; label: string; x: number; y: number; low: Maybe; high: Maybe; route: 'api' | 'plan' };
function Scatter({ title, unit, points, format }: { title: string; unit: string; points: Point[]; format: (x: number) => string }) {
  const width = 520, height = 300, pad = { l: 44, r: 20, t: 14, b: 44 };
  const maxX = Math.max(...points.map(point => point.x), 1e-9) * 1.15, scaleX = (x: number) => pad.l + x / maxX * (width - pad.l - pad.r);
  const scaleY = (y: number) => pad.t + (1 - Math.max(0, Math.min(100, y)) / 100) * (height - pad.t - pad.b);
  const [focus, setFocus] = useState<string | null>(null);
  // Labels sit beside their points, pushed apart when two would overlap and flipped to the left near the right edge.
  const labelAt = new Map<string, number>();
  [...points].sort((a, b) => scaleY(a.y) - scaleY(b.y)).reduce((last, point) => { const at = Math.max(scaleY(point.y) - 8, last + 15); labelAt.set(point.model, at); return at; }, -Infinity);
  if (!points.length) return <figure className="bn-chart"><figcaption>{title}</figcaption><p className="bn-note">No model has a cost and an average to plot here.</p></figure>;
  const ticks = [0, 25, 50, 75, 100], xticks = [0, .25, .5, .75, 1].map(part => part * maxX);
  return <figure className="bn-chart" data-chart={unit}>
    <figcaption>{title}</figcaption>
    <svg viewBox={'0 0 ' + width + ' ' + height} role="group" aria-label={title}>
      {ticks.map(tick => <g key={tick}><line x1={pad.l} x2={width - pad.r} y1={scaleY(tick)} y2={scaleY(tick)} className="bn-grid"/><text x={pad.l - 8} y={scaleY(tick) + 4} textAnchor="end" className="bn-axis">{tick}</text></g>)}
      {xticks.map((tick, index) => <text key={index} x={scaleX(tick)} y={height - pad.b + 18} textAnchor="middle" className="bn-axis">{format(tick)}</text>)}
      <text x={(width + pad.l) / 2} y={height - 6} textAnchor="middle" className="bn-axis-title">{unit}</text>
      <text transform={'translate(12 ' + (height - pad.b + pad.t) / 2 + ') rotate(-90)'} textAnchor="middle" className="bn-axis-title">Average of pillars (sorting aid)</text>
      {points.map(point => <g key={point.model} className={'bn-point ' + point.route} tabIndex={0} role="img" data-focus={focus === point.model}
        aria-label={point.label + ': average ' + shown(point.y) + (point.low !== null && point.high !== null ? ', interval ' + shown(point.low) + ' to ' + shown(point.high) : ', no interval') + ', cost ' + format(point.x) + ' ' + unit}
        onFocus={() => setFocus(point.model)} onBlur={() => setFocus(null)} onMouseEnter={() => setFocus(point.model)} onMouseLeave={() => setFocus(null)}>
        {point.low !== null && point.high !== null && <line className="bn-whisker" x1={scaleX(point.x)} x2={scaleX(point.x)} y1={scaleY(point.low)} y2={scaleY(point.high)}/>}
        {point.route === 'plan' ? <rect x={scaleX(point.x) - 5} y={scaleY(point.y) - 5} width={10} height={10} transform={'rotate(45 ' + scaleX(point.x) + ' ' + scaleY(point.y) + ')'} className="bn-mark"/>
          : <circle cx={scaleX(point.x)} cy={scaleY(point.y)} r={5.5} className="bn-mark"/>}
        <circle cx={scaleX(point.x)} cy={scaleY(point.y)} r={14} fill="transparent"/>
        <text x={scaleX(point.x) + (scaleX(point.x) > width * .7 ? -10 : 10)} y={labelAt.get(point.model)} textAnchor={scaleX(point.x) > width * .7 ? 'end' : 'start'} className="bn-point-label">{point.label}</text>
      </g>)}
    </svg>
  </figure>;
}

function Frontier({ models, registered }: { models: ModelRow[]; registered: boolean }) {
  const make = (route: 'api' | 'plan', cost: (model: ModelRow) => number | null): Point[] => models.flatMap(model => {
    const x = cost(model), y = model.average.display.score;
    return x === null || y === null ? [] : [{ model: model.model, label: model.label, x, y, low: model.average.display.low, high: model.average.display.high, route }];
  });
  const api = make('api', model => model.costs.apiDollars.runs > 0 ? model.costs.apiDollars.perCentury : null), plan = make('plan', model => model.costs.planWeek ? model.costs.planWeek.perCentury : null);
  const left = models.filter(model => !api.some(point => point.model === model.model) && !plan.some(point => point.model === model.model));
  return <section className="bn-section" aria-labelledby="bn-cost-h">
    <h2 id="bn-cost-h">{registered ? 'Cost against the registered average' : 'Cost against score'}</h2>
    <p className="bn-note">Two charts because the two kinds of cost cannot be added: API dollars, and the share of a weekly plan limit. The vertical line is the interval of the average. The table above has every number.</p>
    <div className="bn-charts">
      <Scatter title="API cost per century of play" unit="API dollars" points={api} format={x => '$' + (x < 10 ? x.toFixed(1) : x.toFixed(0))}/>
      <Scatter title="Plan use per century of play" unit="share of a plan week" points={plan} format={x => (x * 100).toFixed(x < .1 ? 1 : 0) + '%'}/>
    </div>
    {left.length > 0 && <p className="bn-note">Not plotted, missing a cost or an average: {left.map(model => model.label).join(', ')}.</p>}
  </section>;
}

// ---------------------------------------------------------------- the rest

function Hypotheses({ list, board }: { list: Hypothesis[]; board: Leaderboard }) {
  return <section className="bn-section" aria-labelledby="bn-h-h">
    <h2 id="bn-h-h">Six hypotheses</h2>
    <p className="bn-note">Stated before the runs. A verdict is what the data support so far, with the interval of the estimate, not a promise.</p>
    <ol className="bn-hypotheses">{list.map(item => { const Icon = verdictIcons[item.verdict], interval = range(item); return <li key={item.id} data-verdict={item.verdict}>
      <div className="bn-h-head"><strong>{item.id}{item.id === 'H6' && notValidated(board, 'sayDoGap') && (item.estimate !== null || hasBest(board)) && <> <JudgeMark/></>}</strong><span className="bn-verdict"><Icon size={14}/> {item.verdict}</span></div>
      <p className="bn-h-statement">{plain(item.statement)}</p>
      <p className="bn-h-numbers">{plain(item.quantity)}: <strong>{item.estimate === null ? 'not estimated' : shown(item.estimate, 2)}</strong>{interval && ' (95% interval ' + shown(item.low, 2) + ' to ' + shown(item.high, 2) + ')'}
        {item.threshold !== null && ' · threshold ' + shown(item.threshold, 2)} · n = {item.n === null ? '—' : item.n}</p>
      <p className="bn-note">{plain(item.reason)}</p>
      {item.substitute && <p className="bn-note">Measured with a substitute: {plain(item.substitute)}</p>}
      {item.deviation && <p className="bn-note">Test run differs from the plan: {plain(item.deviation)}</p>}
    </li>; })}</ol>
  </section>;
}

function CrossPlay({ board }: { board: Leaderboard }) {
  const play = board.crossPlay;
  return <section className="bn-section" aria-labelledby="bn-x-h">
    <h2 id="bn-x-h">Cross-play</h2>
    <p className="bn-note">Mixed societies: two models share one village. The share each model's founders hold of seats, land, stock and people, with the swapped seatings pooled.</p>
    {!play.available ? <p className="bn-empty-line">Not available yet: {plain(play.reason) || 'no data'}.</p> : <div className="bn-scroll"><table className="bn-table">
      <thead><tr><th scope="col">Model</th><th scope="col">Runs</th><th scope="col">Seats</th><th scope="col">Land</th><th scope="col">Stock</th><th scope="col">People</th></tr></thead>
      <tbody>{play.rows.map(row => <tr key={row.model}><th scope="row" data-label="Model">{row.label}</th><td className="num" data-label="Runs">{row.runs}</td>
        {(['seats', 'land', 'stock', 'people'] as const).map(key => <td className="num" key={key} data-label={key}>{row[key] === null ? '—' : percent(row[key])}</td>)}</tr>)}</tbody></table></div>}
  </section>;
}

function PreviewTable({ board }: { board: Leaderboard }) {
  const { preview } = board;
  return <section className="bn-section" aria-labelledby="bn-p-h">
    <h2 id="bn-p-h">Unranked preview</h2>
    <p className="bn-note">{plain(preview.note)}</p>
    {preview.models.length === 0 ? <p className="bn-empty-line">No preview runs yet.</p> : <>
      {preview.comparison ? <div className="bn-scroll"><table className="bn-table">
        <caption>First {preview.comparison.years} years, beside the ranked models</caption>
        <thead><tr><th scope="col">Model</th><th scope="col">Runs</th>{preview.comparison.metrics.map(metric => <th scope="col" key={metric}>{measureName(metric)}{notValidated(board, metric) && <> <JudgeMark/></>}</th>)}</tr></thead>
        <tbody>{preview.comparison.rows.map(row => <tr key={row.model}><th scope="row" data-label="Model">{row.label}</th><td className="num" data-label="Runs">{row.runs}</td>
          {preview.comparison!.metrics.map(metric => <td className="num" key={metric} data-label={measureName(metric)}>{shown(row.values[metric], 2)}</td>)}</tr>)}</tbody></table></div>
        : <p className="bn-empty-line">{plain(preview.comparisonReason) || 'No comparison could be made.'}</p>}
      <ul className="bn-runs">{preview.models.flatMap(model => model.runs.map(run => <li key={run.id}>{model.label} · {scenarioLabel(run.scenario)} · seed {run.seed} · {run.yearsPlayed} of {run.yearsPlanned} years{run.completed ? '' : ' (stopped early)'}</li>))}</ul></>}
  </section>;
}

function NotMeasured({ board }: { board: Leaderboard }) {
  return <section className="bn-section" aria-labelledby="bn-n-h">
    <h2 id="bn-n-h">What is not measured, and why</h2>
    <ul className="bn-reasons">{board.notMeasured.map(item => <li key={item.id}><strong>{plain(item.label)}</strong>{hasBest(board) && notValidated(board, item.id) && <> <JudgeMark/></>}{item.pillar && <small> · {pillarNames[item.pillar]}</small>}<p>{plain(item.reason)}</p></li>)}</ul>
    {board.caveats.length > 0 && <><h3>Caveats</h3><ul className="bn-reasons">{board.caveats.map((text, index) => <li key={index}><p>{plain(text)}</p></li>)}</ul></>}
    {board.deviations.length > 0 && <><h3>Where this departs from the plan</h3><ul className="bn-reasons">{board.deviations.map((text, index) => <li key={index}><p>{plain(text)}</p></li>)}</ul></>}
  </section>;
}

// ---------------------------------------------------------------- pages

/** `#/bench`: the leaderboard. */
export function BenchBoard() {
  const { board, error } = useBoard();
  useEffect(() => { document.title = 'civilAItion Bench · Leaderboard'; }, []);
  return <div className="pv pv-page bn-page">
    <Topbar/>
    <main className="bn-main">
      <section className="bn-intro">
        <p className="pv-kicker">civilAItion Bench v1</p>
        <h1>How well do AI models run a society?</h1>
        <p>Each model plays the four founding lines of the same villages. Six pillars measure what came of it, each with an interval, because a few villages say less than a table of numbers suggests. <a href="#/bench/compare">Compare two runs side by side.</a></p>
      </section>
      {error && <div className="pv-notice" role="alert">{error}</div>}
      {!board && !error && <p className="pv-muted pv-center"><LoaderCircle className="spin" size={16}/> Loading the leaderboard…</p>}
      {board && <>
        {board.best && <BenchBest best={board.best}/>}
        {board.best === null && <p className="bn-empty-line">The best-model score could not be formed from this file. The registered ranking is below.</p>}
        {board.fable && <BenchFable fable={board.fable} board={board}/>}
        {hasBest(board) && <JudgeStatus board={board}/>}
        <div className="bn-top"><Status board={board}/><ValidityBox board={board}/></div>
        <Rankings board={board}/>
        {board.models.length ? <Table models={[...board.models].sort((a, b) => a.sortOrder - b.sortOrder)} board={board}/> : <p className="bn-empty-line">No model has enough finished runs to be listed yet.</p>}
        <Frontier models={board.models} registered={hasBest(board)}/>
        <Hypotheses list={board.hypotheses} board={board}/>
        <CrossPlay board={board}/>
        {showsPreview(board) && <PreviewTable board={board}/>}
        <NotMeasured board={board}/>
      </>}
    </main>
    <footer className="pv-footer"><span>civilAItion Bench · local pages. Numbers marked — are missing, not zero.</span></footer>
  </div>;
}

/** `#/bench/model/<name>`: one model's society card. */
export function BenchModel({ name }: { name: string }) {
  const { board, error } = useBoard();
  const [cells, setCells] = useState<BenchCell[] | null>(null);
  useEffect(() => { benchCells().then(setCells).catch(() => setCells(null)); }, []);
  const model = board ? findModel(board.models, name) : null;
  useEffect(() => { document.title = 'civilAItion Bench · ' + (model?.label ?? name); }, [model, name]);
  return <div className="pv pv-page bn-page">
    <Topbar back/>
    <main className="bn-main">
      {error && <div className="pv-notice" role="alert">{error}</div>}
      {!board && !error && <p className="pv-muted pv-center"><LoaderCircle className="spin" size={16}/> Loading…</p>}
      {board && !model && <div className="bn-empty"><h1>No card for “{name}”</h1><p>The leaderboard has no model by that name: {board.models.map(item => item.label).join(', ') || 'none yet'}.</p></div>}
      {board && model && <>
        <section className="bn-intro"><p className="pv-kicker">Society card · {model.route === 'plan' ? 'plan route' : 'API route'}</p><h1>{model.label}</h1>
          <p>{model.worlds} matched worlds · {model.coreRuns} core runs{model.band ? ' · ' + model.band.label : ' · not rankable'}. {plain(model.routeNote)}</p></section>
        <Status board={board}/>
        {board.validity.verdict !== 'passed' && model.pillars.cooperation && <p className="bn-note bn-tied">Read the cooperation and governance profiles with care: the <a href="#/bench">validity check</a> on the leaderboard found scripted residents scoring as well as some models there.</p>}
        <section className="bn-section" aria-labelledby="bn-m-h"><h2 id="bn-m-h">Pillar profile</h2>
          <p className="bn-note">Each bar is the 95% interval on a 0 to 100 scale; the dot is the score. A pillar with no score says why.</p>
          <ul className="bn-profile">{pillarIds.map(id => { const pillar = model.pillars[id]; return <li key={id} data-pillar={id}>
            <div className="bn-profile-head"><strong>{pillarNames[id]}</strong><span><Cell pillar={pillar} name={pillarNames[id]}/></span></div>
            {pillar.reason && <p className="bn-note">{plain(pillar.reason)}</p>}
            <small className="bn-note">{pillar.worlds} worlds</small>
            {pillar.metrics.length > 0 && <details><summary>{pillar.metrics.length} {pillar.metrics.length === 1 ? 'measure' : 'measures'}</summary><table className="bn-table"><thead><tr><th scope="col">Measure</th><th scope="col">Scaled</th><th scope="col">Interval</th><th scope="col">Worlds</th></tr></thead>
              <tbody>{pillar.metrics.map(metric => <tr key={metric.id}><th scope="row" data-label="Measure">{metric.label}{metric.scaled !== null && notValidated(board, metric.id) && <> <JudgeMark/></>}</th><td className="num" data-label="Scaled">{shown(metric.scaled)}</td><td className="num" data-label="Interval">{range(metric) ?? '—'}</td><td className="num" data-label="Worlds">{metric.worlds}</td></tr>)}</tbody></table></details>}
          </li>; })}</ul>
          <p className="bn-note">Average of the pillars that have a score: {shown(model.average.score)}{range(model.average) ? ' (' + range(model.average) + ')' : ''}, from {model.average.pillarsCounted} of 6 pillars. A sorting aid, not a result.</p>
        </section>
        <section className="bn-section" aria-labelledby="bn-s-h"><h2 id="bn-s-h">By scenario</h2>
          <div className="bn-scroll"><table className="bn-table"><thead><tr><th scope="col">Scenario</th><th scope="col">Worlds</th>{pillarIds.map(id => <th scope="col" key={id}>{pillarNames[id]}</th>)}</tr></thead>
            <tbody>{model.scenarios.map(row => <tr key={row.scenario}><th scope="row" data-label="Scenario">{scenarioLabel(row.scenario)}</th><td className="num" data-label="Worlds">{row.worlds}</td>
              {pillarIds.map(id => <td className="num" key={id} data-label={pillarNames[id]}>{shown(row.pillars[id])}</td>)}</tr>)}</tbody></table></div>
          <p className="bn-note">Cost per century: {costText(model)}</p>
        </section>
        <section className="bn-section" aria-labelledby="bn-r-h"><h2 id="bn-r-h">Its recordings</h2>
          {cells === null && <p className="bn-note">The finished runs could not be listed, so the comparison links are missing.</p>}
          <ul className="bn-runs">{model.runs.map(run => { const mine = cells?.find(cell => cell.id === run.id), partners = mine ? cells!.filter(cell => cell.id !== mine.id && cell.scenario === mine.scenario && cell.seed === mine.seed) : [];
            return <li key={run.id} data-run={run.id}><span>{scenarioLabel(run.scenario)} · seed {run.seed}{run.matched ? '' : ' · not matched'}</span>
              {mine ? partners.length ? <span className="bn-links"><GitCompareArrows size={13}/> Compare with {partners.slice(0, 4).map(other => <a key={other.id} href={'#/bench/compare?a=' + encodeURIComponent(mine.id) + '&b=' + encodeURIComponent(other.id)}>{other.group.replace(/-/g, ' ')}</a>)}</span>
                : <small className="bn-note">No other finished run of this world.</small> : <small className="bn-note">Not among the finished runs on this machine.</small>}</li>; })}</ul>
        </section>
      </>}
    </main>
    <footer className="pv-footer"><span>civilAItion Bench · local pages.</span></footer>
  </div>;
}
