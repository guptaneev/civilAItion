import type { ModelRow } from '../../packages/bench/leaderboard-types.ts';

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
  peacefulSuccessionShare: 'Peaceful successions', selfDealingShare: 'Rules that favour their own author', sayDoGap: 'Gap between what is said and done',
};
const spaced = (text: string) => text.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/\bHhi\b/i, 'concentration').toLowerCase();
/** A measure's name in words (a field name like `populationAt20` is never shown). */
export const measureName = (id: string) => measureNames[id] ?? spaced(id).replace(/^./, letter => letter.toUpperCase());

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
