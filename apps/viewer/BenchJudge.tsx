import type { Leaderboard } from '../../packages/bench/leaderboard-types.ts';
import { judgedMeasures, judgePassed, measureName } from './bench-text.ts';

/** Stands beside every judged number until the file says its question passed. */
export const JudgeMark = () => <span className="bn-tag" data-judge="not validated">not validated</span>;

/** The judge's questions and whether each has been checked against people. */
export function JudgeStatus({ board }: { board: Leaderboard }) {
  return <section className="bn-section" aria-labelledby="bn-j-h">
    <h2 id="bn-j-h">Judged measures</h2>
    <p className="bn-note">Some questions are answered by a judge model that reads the transcripts. An answer is not validated until the judge agrees well enough with people on the same items. No judged number enters the best-model score.</p>
    <ul className="bn-counts">{judgedMeasures.map(id => <li key={id} data-judged={id}>{measureName(id)}: {judgePassed(board, id) ? <span className="bn-tag">passed</span> : <JudgeMark/>}</li>)}</ul>
  </section>;
}
