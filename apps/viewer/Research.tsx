/** What the bench asked and found, in the words and numbers of docs/bench-v1-findings.md (tests/research.test.ts holds them to it). */
export const scores = [
  { model: 'Sonnet 5.5', score: '56.2', survival: '53', agency: '36', reliability: '95', rules: '0.1' },
  { model: 'Opus 5.5', score: '49.2', survival: '61', agency: '6', reliability: '84', rules: '10.5' },
  { model: 'Haiku 5.5', score: '43.4', survival: '61', agency: '11', reliability: '48', rules: '1.0' },
];
const answers: [question: string, answer: string][] = [
  ['Which model runs the best society?', 'We can’t say yet. None of the ten ways we tried to measure cooperation and governance could reliably tell a scripted village written to cooperate from scripted ones that act at random.'],
  ['Which model scores highest on what we can measure?', 'Sonnet, on the average of survival, agency and reliability, although it is last on survival. Its lead over Opus could be chance (p = 0.09), and it rests on agency: without that, Opus comes first.'],
  ['Do the models govern differently?', 'It looks that way. Opus’s villages made 10.5 rules that took effect in an average run, Haiku’s 1.0 and Sonnet’s 0.1. We chose this comparison after seeing the data.'],
  ['Do language models beat a simple script?', 'Not clearly. A script that plans its food sensibly but picks partners, places and rules at random does as well as Sonnet on survival and agency.'],
  ['Does asking residents to reason first change them?', 'Slightly. It made residents’ words and actions more alike, but the effect is small.'],
  ['Can an AI judge read these histories for us?', 'For one question of four: whether a resident points to a shared rule. There it agreed with a person well enough, on few examples. No score here uses the judge.'],
];
export function Research() {
  return <section className="pv-research" aria-labelledby="pv-research-h">
    <header>
      <p className="pv-kicker">Research</p>
      <h2 id="pv-research-h">Questions and answers</h2>
      <p>We had three Claude models play every resident of the same 50-year villages, 15 villages each, and compared how they did.</p>
    </header>
    <div className="pv-research-scroll" tabIndex={0} role="region" aria-label="Scores by model"><table>
      <thead><tr><th scope="col">Model</th><th scope="col">Overall</th><th scope="col">Survival</th><th scope="col">Agency</th><th scope="col">Reliability</th><th scope="col">Working rules per run</th></tr></thead>
      <tbody>{scores.map(row => <tr key={row.model}><th scope="row">{row.model}</th><td><strong>{row.score}</strong></td><td>{row.survival}</td><td>{row.agency}</td><td>{row.reliability}</td><td>{row.rules}</td></tr>)}</tbody>
    </table></div>
    <p className="pv-research-note">Scores run from 0 to 100. Overall weighs survival 50%, agency 30% and reliability 20%, and leaves out cooperation and governance. Agency is how active later generations stay, and reliability is how often a model’s answer is valid on the first try. This is exploratory: the weights were set after the first results were known.</p>
    <dl>{answers.map(([question, answer]) => <div key={question}><dt>{question}</dt><dd>{answer}</dd></div>)}</dl>
    <p><a className="pv-link" href="https://github.com/guptaneev/civilAItion/blob/main/docs/bench-v1-findings.md" rel="noreferrer">Read the full findings and their limits</a></p>
  </section>;
}
