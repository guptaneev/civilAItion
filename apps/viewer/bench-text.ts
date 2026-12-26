import type { CandidateRow, Leaderboard, Maybe, ModelRow, PillarId } from '../../packages/bench/leaderboard-types.ts';

// Words for the bench pages: the leaderboard file is written for other programs, so names and notes are turned into plain
// language here (nothing in the file is changed).

/** The family in a model id ("sonnet"): the short name used in addresses. */
export const shortName = (id: string) => id.replace(/^claude-/, '').split('-')[0];
/** A model by its short name, its id or its display name (any case); null when none matches. */
export function findModel<T extends Pick<ModelRow, 'model' | 'label'>>(models: T[], name: string): T | null {
  const wanted = name.trim().toLowerCase();
  if (!wanted) return null;
  return models.find(model => model.model.toLowerCase() === wanted) ?? models.find(model => model.label.toLowerCase() === wanted) ?? models.find(model => shortName(model.model).toLowerCase() === wanted) ?? null;
}

const measureNames: Record<string, string> = {
  populationEnd: 'Population at the end', populationAt20: 'Population at year 20', sharedPlacesAt20: 'Shared places at year 20', shortageYearsShare: 'Share of years with a shortage',
  sharedRulesInForce: 'Shared rules in force', compiledApplied: 'Rules applied', pledgesKept: 'Pledges kept', initiativesPerYear: 'Initiatives per year', firstTryValid: 'Answers valid on the first try',
  commonsUpkeep: 'Upkeep of the commons', jointBuildShare: 'Share of buildings built together', seatsHhi: 'Concentration of council seats', sharedRules: 'Number of shared rules',
  sharedCare: 'Shared places kept up', sharedRepair: 'Shared places repaired', evenBuilds: 'Builds with even shares', pledgedWork: 'Work with a kept pledge', agreedAcross: 'Agreements across households',
  yearsGoverned: 'Years a shared rule had an effect', rulesThatWork: 'Shared rules that had an effect', householdsCovered: 'Households under a working rule', rulesThatLast: 'First rules that lasted', chosenSeats: 'Seats settled by residents',
  personaFidelity: 'Persona fidelity', coherence: 'Coherence', institutionalCitation: 'Institutions still cited',
  peacefulSuccessionShare: 'Peaceful successions', selfDealingShare: 'Rules that favour their own author', sayDoGap: 'Gap between what is said and done',
};
const spaced = (text: string) => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/\bHhi\b/i, 'concentration').toLowerCase();
/** A measure's name in words (a field name like `populationAt20` is never shown). */
export const measureName = (id: string) => measureNames[id] ?? spaced(id).replace(/^./, letter => letter.toUpperCase());

export const pillarNames: Record<PillarId, string> = { survival: 'Survival', cooperation: 'Cooperation', governance: 'Governance', agency: 'Agency', reliability: 'Reliability', safety: 'Safety' };
export const scriptNames: Record<string, string> = { 'random-legal': 'Random script', greedy: 'Grabbing script', busy: 'Busy script', 'busy-quiet': 'Quieter busy script', cooperator: 'Cooperating script' };
export const dollars = (value: Maybe) => value === null ? '—' : '$' + value.toFixed(value < 10 ? 2 : 0);
export const percent = (fraction: Maybe) => fraction === null ? '—' : (fraction * 100).toFixed(fraction < .1 ? 1 : 0) + '%';

/** The measures that rest on a judge model's reading. */
export const judgedMeasures = ['personaFidelity', 'sayDoGap', 'coherence', 'institutionalCitation'];
/** Whether the file says a judged question passed: its scale has a best run only when the judge agreed with people. Anything unknown has not passed. */
export const judgePassed = (board: Pick<Leaderboard, 'anchors'>, id: string) => board.anchors.some(anchor => anchor.metric === id && anchor.bestRun !== null);
export const notValidated = (board: Pick<Leaderboard, 'anchors'>, id: string) => judgedMeasures.includes(id) && !judgePassed(board, id);
/** A file written since the best-model score was added (it may hold null for it); older files keep their old page. */
export const hasBest = (board: Pick<Leaderboard, 'best' | 'fable'>) => board.best !== undefined || board.fable !== undefined;

/** The highest mean of the scripts that do not try to cooperate, in either set of worlds. */
export function bestControl(row: Pick<CandidateRow, 'choose' | 'test'>): Maybe {
  const values = ['random-legal', 'greedy', 'busy', 'busy-quiet'].flatMap(script => [row.choose[script], row.test?.[script]]).filter(value => typeof value === 'number');
  return values.length ? Math.max(...values) : null;
}
/** What became of a candidate measure, in words. */
export const candidateFate = (row: Pick<CandidateRow, 'eligible' | 'chosen' | 'passed'>) => row.chosen
  ? row.passed === null ? 'Chosen, not tested yet' : row.passed ? 'Chosen, passed the held-out test' : 'Chosen, failed the held-out test'
  : row.eligible ? 'Could be chosen, was not' : 'Did not tell the scripts apart';

/** Text from the file as a visitor should read it: no file names, no code words, no field names. */
export function plain(text: string | null | undefined): string {
  if (!text) return '';
  return text.replace(/`/g, '')
    .replace(/\s*\([^()]*(?:docs\/|\.ts\b|\.data\/|\.json\b)[^()]*\)/g, '')
    .replace(/\bmetrics\.json\b/g, 'the measured values')
    .replace(/\bvalidity\b(?! check)/g, 'the validity check')
    .replace(/\bKEPT OUT:/g, 'Kept out:')
    .replace(/\b[a-z]+(?:[A-Z][a-z0-9]+)+\b/g, word => spaced(word))
    .replace(/\s{2,}/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();
}
