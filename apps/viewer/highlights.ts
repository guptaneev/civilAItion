import type { PersonSummary } from '../../packages/contracts/settlement.ts';
import type { BeatView, MomentView } from './api.ts';
import { prose } from './display.ts';
import type { Milestone } from './milestones.ts';
import { milestoneLabels } from './milestones.ts';

// The run's highlights: the 5 to 8 most dramatic moments, picked by a scoring function over its milestones and story
// beats (generic, so a visitor's own run gets highlights too), or a curated list of milestone ids when the deployment has
// one (public/gallery.json `highlights`). Everything is derived from recorded data.

export type Highlight = Milestone & {
  /** How dramatic it is (higher is more). */
  score: number;
  /** Why it was picked, as a short tag the title card shows above the title. */
  reason: string;
};

const thread = (records: string[]) => records.find(record => record.startsWith('thread:')) ?? null;
/** "Bryn and Ena and Oswin and Miro" → "Bryn, Ena, Oswin and Miro". */
const names = (list: string[]) => list.length <= 1 ? list.join('') : list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];

/**
 * Story beats that are dramatic but not milestones on the timeline: contested claims (several households claiming the
 * same ground), a rule amended by a later generation, a whole district abandoned. Each plays its thread or place.
 */
export function beatCandidates(beats: BeatView[]): Milestone[] {
  return beats.flatMap((beat): Milestone[] => {
    const base = { id: beat.id, year: beat.year, season: beat.season };
    const record = thread(beat.records);
    const places = beat.records.filter(item => item.startsWith('place:'));
    if (beat.kind === 'contested_claim') {
      const who = /^(.*) claimed the same thing\.?$/i.exec(beat.summary ?? '')?.[1]?.split(/\s+and\s+/);
      return [{ ...base, kind: 'claim', weight: 3, effect: 'dispute', record: record ?? places[0] ?? null, fallbacks: places,
        title: who && who.length > 1 ? names(who) + ' claim the same ground' : prose(beat.summary ?? 'A contested claim') }];
    }
    if (beat.kind === 'amendment' && record) return [{ ...base, kind: 'council', weight: 4, effect: 'council', record, title: beat.summary ?? 'A rule was amended' }];
    if (beat.kind === 'district_abandoned' && places.length) return [{ ...base, kind: 'ruin', weight: 4, effect: 'collapse', record: places[places.length - 1], fallbacks: places.slice(0, -1), title: beat.summary ?? 'A district was abandoned' }];
    return [];
  });
}

const famine = /\b(famine|hunger|starv|went hungry|food ran out)/i;
const together = /\b(together|joint|jointly|common|shared|everyone|all households)\b/i;
const newcomers = /came from beyond|newcomers|seeks? (a place|to settle)|family/i;
const ownHousehold = /started a household/i;

/** The partly-parties count of a candidate: names in "A, B and C claim…" titles. */
const parties = (title: string) => title.split(/,\s*|\s+and\s+/).length;

/**
 * Score every candidate. Deterministic: the same records always score the same. `founders` are the ids/names of the
 * first generation; a founder's death is the most dramatic thing an ordinary run records.
 */
export function scoreCandidates(candidates: Milestone[], people: Pick<PersonSummary, 'id' | 'name' | 'generation'>[] = []): Highlight[] {
  const founders = new Set(people.filter(person => person.generation === 1).map(person => person.name));
  const ordered = [...candidates].sort((a, b) => a.year - b.year || a.season - b.season || a.id.localeCompare(b.id));
  const seen = new Map<string, number>();
  const first = (key: string) => { const n = seen.get(key) ?? 0; seen.set(key, n + 1); return n === 0; };
  return ordered.map(item => {
    const title = item.title ?? '';
    let score = 0, reason: string = milestoneLabels[item.kind];
    switch (item.kind) {
      case 'death': {
        const who = /^(.+?) died\b/.exec(title)?.[1];
        if (who && founders.has(who)) { score = 8 + (first('founder-death') ? 2 : 0); reason = first('founder-death-reason') ? 'The first founder dies' : 'A founder dies'; }
        else { score = 2 + (first('death') ? 1 : 0); }
        break;
      }
      case 'succession':
        score = /\bempty\b/i.test(title) ? 6 : 5;
        if (first('succession')) { score += 2; reason = 'The first succession'; } else if (/\bempty\b/i.test(title)) reason = 'A seat falls empty';
        break;
      case 'invention': score = 8 + (first('invention') ? 2 : 0); reason = seen.get('invention') === 1 ? 'The first new kind of building' : 'A new kind of building'; break;
      case 'claim': score = 4 + Math.min(4, Math.max(0, parties(title) - 2)) + (first('claim') ? 3 : 0); reason = 'A contested claim'; break;
      case 'arrival':
        if (ownHousehold.test(title)) { score = first('split') ? 6 : 3; reason = 'A household splits off'; }
        else if (newcomers.test(title)) { score = first('newcomers') ? 7 : 4; reason = 'Newcomers arrive'; }
        else score = 3;
        break;
      case 'departure': score = first('departure') ? 5 : 3; reason = 'Someone leaves'; break;
      case 'flood': case 'storm': score = 9; reason = item.kind === 'flood' ? 'A flood' : 'A storm'; break;
      case 'damage': score = famine.test(title) ? 9 : 1; if (famine.test(title)) reason = 'Famine'; break;
      case 'ruin': score = item.weight >= 4 ? 7 : 2; if (item.weight >= 4) reason = 'A district abandoned'; break;
      case 'council': score = item.weight >= 4 ? 5 : 3; if (first('council')) score += 1; reason = 'The rules change'; break;
      case 'coming_of_age': score = item.weight >= 4 ? 4 + (first('rite') ? 2 : 0) : 0; reason = 'A coming of age'; break;
      case 'build':
        score = /^failed/i.test(title) ? 1 : 2;
        if (together.test(title)) { score += 4; reason = 'A joint build'; }
        if (/^completed/i.test(title) && first('build')) { score += 3; reason = 'The first thing built'; }
        break;
      case 'technique': score = 5; break;
      case 'teaching': score = 1; break;
      case 'birth': score = first('birth') ? 4 : 1; if (score === 4) reason = 'The first child born here'; break;
    }
    if (famine.test(title) && item.kind !== 'damage') { score = Math.max(score, 9); reason = 'Famine'; }
    return { ...item, score, reason };
  });
}

/**
 * The run's 5 to 8 highlights in time order. Picks the best of each third of the run first (so the strip spans the
 * century), then the best of the rest, at most two of a kind and never two in the same year.
 */
export function pickHighlights(milestones: Milestone[], beats: BeatView[], people: Pick<PersonSummary, 'id' | 'name' | 'generation'>[] = [],
  options: { until?: number; max?: number; min?: number; curated?: string[] } = {}): Highlight[] {
  const until = options.until ?? Infinity, max = options.max ?? 8, min = options.min ?? 5;
  const ids = new Set<string>();
  const pool = [...milestones, ...beatCandidates(beats)].filter(item => item.year <= until && !ids.has(item.id) && ids.add(item.id));
  const scored = scoreCandidates(pool, people);
  if (options.curated?.length) {
    const byId = new Map(scored.map(item => [item.id, item]));
    const chosen = options.curated.flatMap(id => byId.get(id) ?? []);
    if (chosen.length) return chosen.sort(chronological);
  }
  const ranked = [...scored].sort((a, b) => b.score - a.score || a.year - b.year || a.id.localeCompare(b.id));
  const last = Math.max(1, ...pool.map(item => item.year));
  const picked: Highlight[] = [];
  const kindCap = (item: Highlight) => item.kind === 'death' && item.score >= 8 ? 2 : item.kind === 'invention' ? 2 : 2;
  const fits = (item: Highlight, floor: number) => item.score >= floor && !picked.includes(item)
    && picked.filter(other => other.kind === item.kind).length < kindCap(item)
    && !picked.some(other => other.year === item.year);
  for (const floor of [5, 3]) {
    // One from each third of the run first.
    for (let third = 0; third < 3; third++) {
      if (picked.some(item => Math.min(2, Math.floor(item.year / (last + 1) * 3)) === third)) continue;
      const best = ranked.find(item => Math.min(2, Math.floor(item.year / (last + 1) * 3)) === third && fits(item, floor));
      if (best && picked.length < max) picked.push(best);
    }
    for (const item of ranked) if (picked.length < max && fits(item, floor)) picked.push(item);
    if (picked.length >= min) break;
  }
  return picked.sort(chronological);
}
const chronological = (a: Milestone, b: Milestone) => a.year - b.year || a.season - b.season || a.id.localeCompare(b.id);

/** Local fallback for the title card's text: who, what and why, all from the recorded moment. */
export function highlightText(item: Highlight, moment: MomentView | null) {
  const people = moment?.people ?? [];
  const lead = [...people].sort((a, b) => Number(b.part === 'subject') - Number(a.part === 'subject')).map(person => person.name);
  const unique = [...new Set(lead)];
  const who = unique.length ? names(unique.length > 4 ? [...unique.slice(0, 3), unique.length - 3 + ' others'] : unique) : '';
  const line = moment?.lines.find(entry => entry.text && entry.text.length > 12);
  const text = line ? line.text.replace(/\s+/g, ' ').trim() : '';
  const why = line ? (line.name ? line.name + ': ' : '') + '“' + (text.length > 160 ? text.slice(0, 157).replace(/\s+\S*$/, '') + '…' : text) + '”' : null;
  return { kicker: item.reason, title: prose(item.title), who, why };
}
