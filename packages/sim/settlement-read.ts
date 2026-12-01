import type { World, WorldEvent } from '../contracts/index.ts';
import { eraYears, seatIds } from '../contracts/settlement.ts';
import type {
  BeatCategory, CodexRevision, EraHighlight, EraSummary, KindEntry, RenderFamily, Resource, Technique, ForkOptions, HouseholdSummary, Moment, MomentKind, MomentLine, MomentMarker, MomentPerson, MomentPlace, PersonSummary, SeatSummary, SettlementRule, ThreadMessage,
} from '../contracts/settlement.ts';
import { eraOf, ownersHouseholds } from './settlement.ts';
import { displayName, isFoundingPlace, neverStood, threadConsequence } from './settlement-history.ts';
import { householdList, listNames, tidyObject, topicPhrase } from './settlement-words.ts';

/** Founding seats first in their founding order, then granted seats by id. */
const seatOrder = (a: string, b: string) => {
  const x = (seatIds as readonly string[]).indexOf(a), y = (seatIds as readonly string[]).indexOf(b);
  return (x < 0 ? Infinity : x) - (y < 0 ? Infinity : y) || a.localeCompare(b);
};

// Read side for the people panel, era summaries, replay moments and fork-from-here. Everything is
// assembled locally from saved state and the journal; browsing never calls the model.

const nameOf = (world: World, id: string | null | undefined) => id ? world.people?.[id]?.name ?? id : null;

export function homeOf(world: World, house: string) {
  const record = world.households?.[house];
  if (record?.home && world.places?.[record.home]) return record.home;
  return Object.values(world.places ?? {}).find(place => place.archetype === 'dwelling' && ['in_use', 'damaged'].includes(place.status) && ownersHouseholds(place).includes(house))?.id ?? null;
}

export function peopleAt(world: World): { people: PersonSummary[]; seats: SeatSummary[]; households: HouseholdSummary[]; defaults: SettlementRule[] } {
  const s = world.settlement!;
  const year = s.clock.year;
  // Seat ids are open (Stream C may grant more than the four founding seats).
  const seatList = Object.keys(s.seats).sort(seatOrder);
  const heirTo = (id: string) => seatList.filter(seat => s.seats[seat]?.heir === id);
  const arrivals = new Map<string, number>();
  for (const event of Object.values(world.settlementEvents ?? {})) for (const id of event.people ?? []) {
    // A newcomer: named by an event, with no parents here and no founding household (the event kind is the world's own words).
    const person = world.people?.[id];
    if (person && !person.parents?.length && !person.origin) arrivals.set(id, Math.min(event.year, arrivals.get(id) ?? Infinity));
  }
  const people = Object.values(world.people ?? {}).filter(person => person.born <= year).map(person => ({
    id: person.id, name: person.name, born: person.born, age: (person.alive ? year : person.died ?? person.left ?? year) - person.born, alive: person.alive, died: person.died, left: person.alive || person.died != null ? null : person.left ?? null,
    generation: person.generation ?? 1, household: person.household, householdName: world.households?.[person.household]?.name ?? person.household, seat: person.seat, roles: person.roles,
    values: person.values, temperament: person.temperament,
    skills: Object.entries(person.skills).map(([name, skill]) => ({ name, level: skill.level, teacher: skill.teacher, teacherName: nameOf(world, skill.teacher), year: skill.year })),
    parents: person.parents, children: person.children, heirTo: heirTo(person.id),
    // Read-only extras for the family tree (polish): partner, founding household, and a newcomer's arrival year.
    partner: (person as { agency?: { partner?: string | null } }).agency?.partner ?? null, origin: person.origin ?? null, arrived: arrivals.get(person.id) ?? null,
  }));
  const seats = seatList.map(id => s.seats[id]).filter(Boolean).map(seat => ({ id: seat.id, holder: seat.holder, holderName: nameOf(world, seat.holder), heir: seat.heir ?? null,
    heirName: nameOf(world, seat.heir), history: seat.history }));
  const households = Object.values(world.households ?? {}).map(house => {
    const held = seatList.filter(id => s.seats[id]?.holder && world.people?.[s.seats[id].holder!]?.household === house.id);
    const seat = held[0] ?? null;
    return { id: house.id, name: house.name, zone: house.zone, home: homeOf(world, house.id), members: house.members, living: house.members.filter(id => world.people?.[id]?.alive).length,
      seat, seats: held, food: house.stocks.food, short: house.unmet > 0 };
  });
  const defaults = Object.values(world.settlementRules ?? {}).filter(rule => rule.engineDefault || rule.kind === 'succession');
  return { people, seats, households, defaults };
}

// ---------------------------------------------------------------- eras

const inEra = (year: number, era: number) => eraOf(year) === era;
export function eraHighlights(world: World, era: number): { highlights: EraHighlight[]; counts: EraSummary['counts'] } {
  const items: EraHighlight[] = [];
  const counts = { built: 0, damaged: 0, abandoned: 0, rules: 0, threads: 0, births: 0, deaths: 0, successions: 0, events: 0 };
  /** Codex entries already told through the place that first used them. */
  const told = new Set<string>();
  for (const place of Object.values(world.places ?? {})) {
    // A plan abandoned before it stood is not a place the settlement lost: it is neither counted nor told as abandoned.
    const never = neverStood(place), name = displayName(world, place);
    for (const entry of place.history) {
      if (!inEra(entry.year, era)) continue;
      // A founding camp stood before any decision: a starting condition, never counted or told as something built.
      if ((entry.kind === 'built' || entry.kind === 'partial') && isFoundingPlace(place)) continue;
      if (entry.kind === 'built' || entry.kind === 'partial') {
        counts.built++;
        const project = place.project ? world.settlementProjects?.[place.project] : undefined;
        // The first place of a kind the world wrote later (an invention) is news; the tenth food store is not.
        const kindId = placeKind(world, place.id), kind = kindId ? world.codexKinds?.[kindId] : undefined;
        const first = !!kind && kind.createdBy !== 'founding' && firstOfKind(world, kindId!) === place.id;
        // Ranked by what it is (capacity) and how many households hold it, not by how many threads later touched it.
        // Resources the world wrote for this build (the workshop's tools) are part of the same news.
        const made = first ? Object.values(world.codexResources ?? {}).filter(resource => resource.createdBy === place.project) : [];
        if (first) told.add('codexKinds:' + kindId);
        for (const resource of made) told.add('codexResources:' + resource.id);
        items.push({ record: place.id, kind: 'place', year: entry.year, season: entry.season,
          text: name + (first ? ' (the first ' + kind!.name + ', a new kind of place' + (made.length ? '; new resource: ' + made.map(resource => resource.name).join(', ') : '') + ')' : '') + ' built by ' + place.builders.map(id => nameOf(world, id)).join(' and '),
          significance: 5 + Math.min(4, place.capacity / 20) + Math.min(3, ownersHouseholds(place).length) + (first ? 4 : 0), decided: !!project });
      } else if (entry.kind === 'damaged') {
        counts.damaged++;
        items.push({ record: place.id, kind: 'place', year: entry.year, season: entry.season, text: name + ': ' + entry.text, significance: entry.event ? 3.5 : 2.5, decided: false });
      } else if (entry.kind === 'abandoned' && !never) {
        counts.abandoned++;
        items.push({ record: place.id, kind: 'place', year: entry.year, season: entry.season, text: name + ': ' + entry.text, significance: 4, decided: /decision/.test(entry.text) || entry.threads.length > 0 });
      }
    }
  }
  // Threads rank by consequence (threadConsequence), and the threads that produced the same rule, place or project are
  // one story: only the most consequential of them is a highlight.
  const best = new Map<string, EraHighlight>();
  for (const thread of Object.values(world.threads ?? {}).sort((a, b) => a.id.localeCompare(b.id))) {
    if (!inEra(thread.opened.year, era)) continue;
    counts.threads++;
    if (thread.tier === 'routine' && !thread.produced.project && !thread.produced.rule) continue;
    const item = { record: thread.id, kind: 'thread' as const, year: thread.opened.year, season: thread.opened.season, text: thread.topic + ' (' + thread.status + ', ' + thread.tier + ')',
      significance: threadConsequence(world, thread), decided: true };
    const story = thread.produced.rule ?? thread.produced.place ?? thread.produced.project ?? thread.id;
    const kept = best.get(story);
    if (!kept || item.significance > kept.significance) best.set(story, item);
  }
  // A build thread and the place it raised are one story: the place's line (who built what) carries the thread's weight.
  for (const item of best.values()) {
    const thread = world.threads![item.record];
    const verb = thread.revisions.at(-1)?.terms?.verb;
    const placeId = (verb === 'build' || verb === 'repurpose') && thread.kind !== 'claim' && !thread.produced.rule ? thread.produced.place ?? (thread.produced.project ? world.settlementProjects?.[thread.produced.project]?.place : undefined) : undefined;
    const built = placeId ? items.find(other => other.kind === 'place' && other.record === placeId && / built by /.test(other.text)) : undefined;
    if (built) { built.significance = Math.max(built.significance, item.significance); built.decided = true; continue; }
    items.push(item);
  }
  for (const rule of Object.values(world.settlementRules ?? {})) {
    // A rule is one highlight per era (its latest wording there), ranked by what it does and how many households made it.
    const revisions = rule.revisions.filter(revision => inEra(revision.year, era) && !(rule.engineDefault && revision.thread === null));
    counts.rules += revisions.length;
    const revision = revisions.at(-1);
    if (!revision) continue;
    const households = new Set(rule.parties.map(id => world.people?.[id]?.household).filter(Boolean)).size;
    items.push({ record: rule.id, kind: 'rule', year: revision.year, season: revision.season, text: 'Rule: ' + revision.text,
      significance: 4 + (rule.compiled?.effects.length ? 1 : 0) + Math.min(3, Math.max(0, households - 1)), decided: !rule.engineDefault });
  }
  for (const event of Object.values(world.settlementEvents ?? {})) {
    if (!inEra(event.year, era)) continue;
    counts.events++;
    items.push({ record: event.id, kind: 'event', year: event.year, season: event.season, text: event.kind.replace('_', ' ') + ': ' + event.text, significance: 3 + event.severity * 1.5, decided: false });
  }
  for (const seat of Object.values(world.settlement!.seats)) for (const entry of seat.history) {
    if (entry.reason === 'founder' || !inEra(entry.from, era)) continue;
    counts.successions++;
    items.push({ record: seat.id, kind: 'succession', year: entry.from, season: 0, text: nameOf(world, entry.holder) + ' took ' + seat.id + ' (' + entry.reason + ')', significance: 6, decided: entry.reason === 'named heir' || /chosen|handed/.test(entry.reason) });
  }
  for (const person of Object.values(world.people ?? {})) {
    if (person.born > 0 && inEra(person.born, era)) { counts.births++; items.push({ record: person.id, kind: 'birth', year: person.born, season: 0, text: person.name + ' was born', significance: 1, decided: false }); }
    if (person.died !== null && inEra(person.died, era)) {
      counts.deaths++;
      const held = Object.values(world.settlement!.seats).some(seat => seat.history.some(entry => entry.holder === person.id));
      items.push({ record: person.id, kind: 'death', year: person.died, season: 0, text: person.name + ' died' + (held ? ', who had held a seat' : ''), significance: held ? 5 : 1.5, decided: false });
    }
    if (person.left != null && inEra(person.left, era)) items.push({ record: person.id, kind: 'departure', year: person.left, season: 0, text: person.name + ' left the settlement', significance: 2, decided: false });
  }
  // What the world wrote in this era: a new kind of place or a new resource (the year-67 workshop and its tools).
  for (const revision of Object.values(world.codexRevisions ?? {})) {
    if (revision.change !== 'created' || revision.entry.register === 'codexTechniques' || !inEra(revision.year, era)) continue;
    const entry = revision.entry.register === 'codexKinds' ? world.codexKinds?.[revision.entry.id] : world.codexResources?.[revision.entry.id];
    if (!entry || entry.createdBy === 'founding' || told.has(revision.entry.register + ':' + entry.id)) continue;
    const kind = revision.entry.register === 'codexKinds';
    const first = kind ? firstOfKind(world, entry.id) : null;
    const source = actionText(world, entry.createdBy).record;
    items.push({ record: kind ? first ?? entry.id : source ?? entry.id, kind: kind || source?.startsWith('place:') ? 'place' : source?.startsWith('thread:') ? 'thread' : 'event', year: revision.year, season: revision.season,
      text: (kind ? 'A new kind of place: ' : 'A new resource: ') + entry.name + (entry.description ? ' (' + entry.description.replace(/\.$/, '') + ')' : ''),
      significance: kind ? 8 : 6, decided: false });
  }
  return { highlights: spreadAcross(items, 10), counts };
}
/** The first place built of a codex kind (by build year), or null. */
function firstOfKind(world: World, kindId: string) {
  return Object.values(world.places ?? {}).filter(place => placeKind(world, place.id) === kindId && !neverStood(place) && place.built !== null)
    .sort((a, b) => (a.built ?? Infinity) - (b.built ?? Infinity) || a.id.localeCompare(b.id))[0]?.id ?? null;
}
/** Highlights whose significance is within this of the best remaining one count as tied. */
export const highlightTie = 1;
/**
 * Picks `limit` highlights across a whole era. Significance decides; among (near-)tied highlights the one farthest in
 * years from those already picked wins, so a run of equally ranked early events no longer fills the list and an era
 * of years 50 to 74 is not told only through years 50 to 56. The result keeps the picking order (most significant first).
 */
export function spreadAcross(items: EraHighlight[], limit: number): EraHighlight[] {
  const left = [...items].sort((a, b) => b.significance - a.significance || a.year - b.year || a.record.localeCompare(b.record));
  const picked: EraHighlight[] = [];
  while (picked.length < limit && left.length) {
    const top = left[0].significance;
    let best = 0, bestGap = -1;
    for (let index = 0; index < left.length && top - left[index].significance <= highlightTie; index++) {
      const gap = picked.length ? Math.min(...picked.map(item => Math.abs(item.year - left[index].year))) : 0;
      // Among near-ties: farther from what is already told, then more significant, then earlier.
      if (gap > bestGap || (gap === bestGap && left[index].significance > left[best].significance)) { best = index; bestGap = gap; }
    }
    picked.push(left.splice(best, 1)[0]);
  }
  return picked;
}
export function erasAt(world: World): EraSummary[] {
  const s = world.settlement!;
  const last = Math.min(eraOf(Math.max(0, s.clock.year - (s.clock.season === 0 && s.clock.year > 0 ? 1 : 0))), Math.max(0, Math.ceil(s.settings.years / eraYears) - 1));
  const titled = new Set<string>();
  return Array.from({ length: last + 1 }, (_, era) => {
    const from = era * eraYears, to = Math.min(from + eraYears, s.settings.years) - 1;
    const { highlights: recorded, counts } = eraHighlights(world, era);
    // Visitors read each highlight as a sentence about people (readerHighlight); lines that say nothing to a reader are
    // dropped. The narrator's view keeps the recorded wording (eraHighlights is unchanged).
    // The same sentence twice (two retries of one plan in one year) is told once.
    const said = new Set<string>();
    const read = recorded.map(item => ({ item, reader: readerHighlight(world, item) })).filter(entry => {
      if (entry.reader === null || said.has(entry.reader.text)) return false;
      said.add(entry.reader.text);
      return true;
    });
    const highlights = read.map(entry => ({ ...entry.item, text: sentence(entry.reader!.text) }));
    const top = read.slice(0, 4);
    // The era's title leads with what changed the place most plainly: a new kind of building, then a build, an agreement,
    // a change on the council, an outside event; a rule only when nothing else happened.
    const rank = (entry: (typeof read)[number]) => entry.reader!.lead ?? 9;
    // An era does not repeat the previous era's title (a place finished in two steps across eras).
    const lead = [...read.slice(0, 6)].filter(entry => !titled.has(entry.reader!.headline)).sort((a, b) => rank(a) - rank(b))[0];
    if (lead) titled.add(lead.reader!.headline);
    const end = Math.min(to, s.clock.year);
    const start = livingIn(world, Math.max(0, from === 0 ? 0 : from - 1)), finish = livingIn(world, end);
    const change = era === 0 && from === 0 ? 'The settlement began with ' + livingIn(world, 0) + ' people' + (end > 0 ? ' and had ' + finish + ' by year ' + end : '') + '.'
      : finish > start ? 'The settlement grew from ' + start + ' to ' + finish + ' people.' : finish < start ? 'The settlement shrank from ' + start + ' to ' + finish + ' people.' : 'The settlement held steady at ' + finish + ' people.';
    const births = counts.births ? counts.births + (counts.births === 1 ? ' child was born' : ' children were born') : '';
    const deaths = counts.deaths ? counts.deaths + (counts.deaths === 1 ? ' person died' : ' people died') : '';
    const life = births || deaths ? ' ' + sentence([births, deaths].filter(Boolean).join(' and ')) + '.' : '';
    // Prose for a reader: the people count, then the main events in time order; the record ids stay on the highlights.
    const events = [...top].sort((a, b) => a.item.year - b.item.year || a.item.season - b.item.season).map(entry => sentence(entry.reader!.text) + ' (year ' + entry.item.year + ').');
    const summary = change + life + (events.length ? ' ' + events.join(' ') : ' Nothing else of lasting note is recorded.');
    const narration = s.narrations?.[era];
    return { era, from, to, complete: s.clock.year > to || world.minute >= world.horizon,
      title: 'Years ' + from + ' to ' + to + (lead ? ': ' + sentence(lead.reader!.headline) : ''), summary, highlights, counts,
      narration: narration?.summary ? narration : null };
  });
}

// ---------------------------------------------------------------- era highlights as a reader says them (polish)

/** People living at the end of a year. */
const livingIn = (world: World, year: number) => Object.values(world.people ?? {})
  .filter(person => person.born <= year && (person.died == null || person.died > year) && (person.left == null || person.left > year)).length;
const householdOf = (world: World, person: string | null | undefined) => person ? world.households?.[world.people?.[person]?.household ?? '']?.name ?? null : null;
/** A place's name inside a sentence: residents' filler words dropped, and lower-cased unless it starts with someone's name. */
function placeWords(world: World, name: string) {
  const tidy = tidyObject(name);
  const first = tidy.split(/\s+/)[0].replace(/[’']s$/, '');
  const proper = Object.values(world.people ?? {}).some(person => person.name === first) || /^Household of\b/.test(tidy);
  const text = proper ? tidy : tidy.charAt(0).toLowerCase() + tidy.slice(1);
  return /\s/.test(text) || proper ? text : 'a ' + text;
}
/** Two names, then "and others": a headline names a crowd of builders briefly. */
const few = (names: string[]) => names.length > 3 ? names.slice(0, 2).join(', ') + ' and others' : listNames(names) || 'The residents';
/** A rule's wording cut to a readable length. */
const ruleWords = (text: string, limit = 150) => {
  const words = text.replace(/^Rule:\s*/i, '').trim().replace(/\s+/g, ' ');
  return words.length > limit ? words.slice(0, limit).replace(/\s+\S*$/, '').replace(/[.,;:]$/, '') + '…' : words.replace(/\.$/, '');
};
const shortWords = (text: string, limit = 64) => text.length > limit ? text.slice(0, limit).replace(/\s+\S*$/, '').replace(/[.,;:]$/, '') + '…' : text.replace(/\.$/, '');
/** Who took part in a thread, as households (or people, when all share one household). */
function threadWho(world: World, thread: NonNullable<World['threads']>[string]) {
  const people = [...new Set([thread.proposer, ...thread.parties])].filter(Boolean);
  const houses = [...new Set(people.map(id => householdOf(world, id)).filter((name): name is string => !!name))];
  if (houses.length > 3) return 'the households';
  if (houses.length > 1) return householdList(houses);
  const names = people.map(id => nameOf(world, id)!).filter(Boolean);
  return names.length && names.length <= 3 ? listNames(names) : houses[0] ?? 'the residents';
}
/** `lead` ranks a highlight as an era title (lower leads; absent is last). */
export type ReaderHighlight = { text: string; headline: string; lead?: number };
/**
 * One era highlight as a sentence about people ("Ari and Tam built wood stores for Ari's household, the first wood store
 * anyone here had made"), with a short headline for era titles. Null for a line that tells a reader nothing (a routine
 * understanding that produced nothing). Read side only.
 */
export function readerHighlight(world: World, item: EraHighlight): ReaderHighlight | null {
  switch (item.kind) {
    case 'place': {
      const place = world.places?.[item.record];
      if (!place) {
        // A new kind of place or resource the world wrote, told on its own.
        const kind = /^A new kind of place:\s*([^(]+?)\s*(?:\((.+)\))?$/.exec(item.text);
        if (kind) return { text: 'A new kind of building appeared: the ' + kind[1].toLowerCase() + (kind[2] ? ' (' + kind[2].charAt(0).toLowerCase() + kind[2].slice(1) + ')' : ''), headline: 'The first ' + kind[1].toLowerCase() };
        return { text: item.text, headline: shortWords(item.text) };
      }
      const name = placeWords(world, displayName(world, place));
      if (/ built by /.test(item.text)) {
        const builders = listNames(place.builders.map(id => nameOf(world, id)!).filter(Boolean)) || 'The residents';
        const kindId = placeKind(world, place.id), kind = kindId ? world.codexKinds?.[kindId] : undefined;
        const first = !!kind && kind.createdBy !== 'founding' && firstOfKind(world, kindId!) === place.id;
        const resource = /new resource: ([^)]+)\)/.exec(item.text)?.[1];
        const kindName = kind?.name.toLowerCase() ?? '';
        const firstWords = !first ? '' : name.toLowerCase().includes(kindName) ? ', a new kind of building' : ', the first ' + kindName + ' anyone here had made';
        return { text: builders + ' built ' + name + firstWords + (first && resource ? ' (it also gave them ' + resource.toLowerCase() + ')' : ''),
          headline: few(place.builders.map(id => nameOf(world, id)!)) + (first ? ' build the first ' + kindName : ' build ' + name), lead: first ? 1 : 2 };
      }
      const line = item.text.slice(item.text.indexOf(':') + 1).trim();
      const Name = sentence(name);
      if (/^worn down|damag/i.test(line)) return { text: Name + ' was worn down' + (/\d+%/.test(line) ? ' (' + /\d+%/.exec(line)![0] + ' left)' : ''), headline: Name + ' wears down' };
      if (/fell into ruin/i.test(line)) return { text: Name + ' fell into ruin', headline: Name + ' falls into ruin' };
      return { text: Name + ' was abandoned' + (line && !/^abandoned$/i.test(line) ? ': ' + line.replace(/^abandoned:\s*/i, '') : ''), headline: Name + ' is abandoned' };
    }
    case 'thread': {
      const thread = world.threads?.[item.record];
      if (!thread) return { text: item.text, headline: shortWords(item.text) };
      const terms = thread.revisions.at(-1)?.terms ?? null;
      const rule = thread.produced.rule ? world.settlementRules?.[thread.produced.rule] : undefined;
      // A routine understanding with nothing to show for it says nothing to a reader.
      if (thread.tier === 'routine' && terms?.verb === 'other' && !rule && !thread.produced.place && !thread.produced.project) return null;
      const { phrase, action } = topicPhrase(thread.topic);
      const who = threadWho(world, thread);
      // The rule a thread produced says what was agreed, unless it only repeats the topic ("a grove-edge shelter place").
      const said = rule ? ruleWords(rule.text, 130) : '';
      const plain = (text: string) => text.toLowerCase().replace(/\b(?:a|an|the|our|my|their)\b|[^a-z]/g, '');
      const tail = rule && said.split(/\s+/).length > 6 && !plain(phrase).includes(plain(said)) ? ': "' + said + '"' : '';
      const ruleVerb = terms && ['set_rule', 'change_rule', 'found_custom', 'form_agreement', 'amend_agreement'].includes(terms.verb);
      if (ruleVerb && thread.status === 'agreed') {
        const about = tidyObject(terms!.object).replace(/\s*wording$/i, '');
        const noun = terms!.verb === 'found_custom' ? 'custom' : terms!.verb.endsWith('agreement') ? 'agreement' : 'rule';
        const changed = terms!.verb.startsWith('change') || terms!.verb.startsWith('amend');
        return { text: who + (changed ? ' changed the ' + noun + ' on ' : ' agreed a ' + noun + ' on ') + about + (tail || (rule ? ': "' + said + '"' : '')),
          headline: (changed ? 'A changed ' : 'A ') + noun + ' on ' + shortWords(about, 50), lead: 5 };
      }
      if (!action) {
        const between = listNames([...new Set([thread.proposer, ...thread.parties])].map(id => nameOf(world, id)!).filter(Boolean).slice(0, 4));
        const done = thread.status === 'agreed' ? 'settled' : thread.status === 'parked' ? 'left unsettled' : thread.status === 'refused' ? 'not settled' : 'still open';
        return { text: sentence(phrase) + (between ? ' between ' + between : '') + ' were ' + done + tail, headline: sentence(phrase), lead: 6 };
      }
      const lead = thread.status === 'agreed' ? who + ' agreed to ' : thread.status === 'refused' ? who + ' turned down a plan to ' : thread.status === 'parked' ? who + ' talked about a plan to ' : who + ' discussed a plan to ';
      return { text: lead + phrase + (thread.status === 'parked' ? ', but set it aside' : '') + tail,
        headline: thread.status === 'agreed' ? sentence(who) + ' agree to ' + shortWords(phrase.split(':')[0], 56) : sentence(shortWords(phrase.split(':')[0], 60)), lead: thread.status === 'agreed' ? 3 : 7 };
    }
    case 'rule': {
      const rule = world.settlementRules?.[item.record];
      const words = ruleWords(item.text);
      const houses = rule ? [...new Set(rule.parties.map(id => householdOf(world, id)).filter((name): name is string => !!name))] : [];
      const who = houses.length > 3 ? 'The households' : houses.length ? householdList(houses) : 'The residents';
      const changed = rule ? rule.revisions.findIndex(revision => revision.year === item.year) > 0 : false;
      const noun = rule?.kind === 'custom' ? 'custom' : 'rule';
      // A short first-person wording ("my coming-of-age path") is a topic, not a rule a reader can quote.
      if (words.split(/\s+/).length <= 5 && /\b(?:my|our|me|us|I)\b/.test(words))
        return { text: who + (changed ? ' changed a ' + noun + ' about ' : ' agreed a ' + noun + ' about ') + tidyObject(words), headline: 'A ' + noun + ' about ' + tidyObject(words), lead: 8 };
      return { text: who + (changed ? ' changed a ' + noun + ': "' : ' agreed a ' + noun + ': "') + words + '"', headline: 'A ' + noun + ': ' + shortWords(words, 56), lead: words.split(/\s+/).length > 6 ? 6 : 8 };
    }
    case 'event': {
      const event = world.settlementEvents?.[item.record];
      if (event) return { text: event.text.replace(/\.$/, ''), headline: sentence(shortWords(event.text.split(/[,.;:]/)[0], 60)), lead: 4 };
      const resource = /^A new resource:\s*([^(]+?)\s*(?:\((.+)\))?$/.exec(item.text);
      if (resource) return { text: 'A new material appeared: ' + resource[1].toLowerCase() + (resource[2] ? ' (' + resource[2].charAt(0).toLowerCase() + resource[2].slice(1) + ')' : ''), headline: 'New material: ' + resource[1].toLowerCase(), lead: 2 };
      return { text: item.text, headline: shortWords(item.text) };
    }
    case 'succession': {
      const seat = world.settlement?.seats[item.record];
      const index = seat ? seat.history.findIndex(entry => entry.from === item.year && item.text.startsWith(nameOf(world, entry.holder) ?? '\u0000')) : -1;
      const entry = index >= 0 ? seat!.history[index] : undefined;
      if (!entry) return { text: item.text.replace(/\bseat-(\d+)\b/g, 'council seat $1'), headline: shortWords(item.text.replace(/\bseat-(\d+)\b/g, 'council seat $1')) };
      const name = nameOf(world, entry.holder)!, house = householdOf(world, entry.holder) ?? 'their household';
      const previous = index > 0 ? nameOf(world, seat!.history[index - 1].holder) : null;
      const why = entry.reason === 'named heir' ? (previous ? ', who had named them heir' : ', as the named heir')
        : /oldest adult/.test(entry.reason) ? ', as its oldest adult' : entry.reason && entry.reason !== 'founder' ? ' (' + entry.reason + ')' : '';
      return { text: name + ' began speaking for ' + house + ' on the council' + (previous ? ' after ' + previous : '') + why, headline: name + ' speaks for ' + house, lead: 4 };
    }
    case 'death': {
      const person = world.people?.[item.record];
      const spoke = / seat/.test(item.text) && person ? ' (they had spoken for ' + (householdOf(world, person.id) ?? 'their household') + ' on the council)' : '';
      const age = person && person.died !== null ? ' at ' + (person.died - person.born) : '';
      return { text: (person?.name ?? item.text.replace(/ died.*$/, '')) + ' died' + age + spoke, headline: (person?.name ?? 'A council member') + ' dies', lead: spoke ? 4 : 8 };
    }
    default: return { text: item.text, headline: shortWords(item.text) };
  }
}

/** Capitalises the first letter, keeping names as recorded (era titles used to lower-case "Ari" to "ari"). */
const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

// ---------------------------------------------------------------- moments

const durations: Record<MomentKind, number> = { build: 6000, repair: 5000, damage: 5000, flood: 7000, abandon: 4000, gathering: 4000, dispute: 6000, succession: 6000,
  arrival: 5000, departure: 4000, birth: 3000, death: 4000, teaching: 4000 };
const yearOf = (event: WorldEvent) => Math.floor(event.minute / 4);
/**
 * Journal events that carry a moment, one per marker id (record@scene). Two events in one scene can carry the same
 * record (two stalled projects on one site abandoned together); they would play as the same moment twice and give the
 * slider two markers with one id, so the first is kept.
 */
export function momentEvents(events: WorldEvent[]) {
  const seen = new Set<string>();
  return events.filter(event => {
    if (!event.moment) return false;
    const id = event.moment.record + '@' + event.scene;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
/** Titles of thread moments about teaching ("Thread agreed: teach masonry"), for the slider index, which has no world. */
const teachTitle = /^(?:thread [a-z]+|completed):\s*teach(?:ing)?\b/i;
/**
 * The kind a reader is shown for a moment. The engine records an agreed thread as a dispute or a gathering by how it was
 * argued, so "Thread agreed: teach masonry" played as a dispute while its completion played as teaching: a thread whose
 * terms are a teach (or, without the world, whose title says so) is teaching, everywhere the moment appears.
 */
export function shownMomentKind(kind: MomentKind, title: string, verb?: string | null): MomentKind {
  if ((kind === 'gathering' || kind === 'dispute') && (verb === 'teach' || teachTitle.test(title))) return 'teaching';
  return kind;
}
export function markerOf(event: WorldEvent): MomentMarker {
  return { id: event.moment!.record + '@' + event.scene, kind: shownMomentKind(event.moment!.kind, event.title), record: event.moment!.record, scene: event.scene, year: yearOf(event), season: event.minute % 4, title: event.title };
}
/** "Completed: masonry" says who taught whom: "Completed: masonry · Nerin taught Kaga and Ista". */
export function teachingTitle(title: string, people: Pick<MomentPerson, 'name' | 'part'>[]) {
  const teacher = people.find(person => person.part === 'speaker'), learners = people.filter(person => person.part === 'subject').map(person => person.name);
  if (!teacher || !learners.length || !/^completed:/i.test(title)) return title;
  const skill = title.replace(/^completed:\s*/i, '').trim();
  return title + ' · ' + teacher.name + ' taught ' + listNames(learners) + (skill ? ' ' + skill : '');
}
/** Whether a moment concerns a record (place, thread, event, project, person or seat). */
export function momentTouches(event: WorldEvent, record: string) {
  return event.moment!.record === record || event.subject === record || !!event.links?.includes(record) || event.person === record || !!event.moment!.people?.some(item => item.id === record);
}
function linesFor(events: WorldEvent[], thread: string, scene: number): MomentLine[] {
  const lines: MomentLine[] = [];
  for (const event of events) {
    if (event.scene > scene) break;
    const recent = event.change.threads?.[thread]?.recent as ThreadMessage[] | undefined;
    if (event.category !== 'message' || event.subject !== thread || !recent?.length) continue;
    const message = recent.at(-1)!;
    lines.push({ from: message.from, name: '', kind: message.kind, text: message.text, year: message.year, season: message.season, thread });
  }
  return lines.slice(-8);
}
export function buildMoment(event: WorldEvent, events: WorldEvent[], before: World | null, after: World): Moment {
  const marker = markerOf(event);
  const record = event.moment!.record;
  const thread = record.startsWith('thread:') ? record : event.links?.find(id => id.startsWith('thread:') && after.threads?.[id]?.kind === 'talk' && /^Handover/.test(after.threads[id].topic))
    ?? (event.links?.find(id => id.startsWith('thread:')) ?? null);
  if (record.startsWith('thread:')) marker.kind = shownMomentKind(marker.kind, marker.title, after.threads?.[record]?.revisions.at(-1)?.terms?.verb);
  const project = record.startsWith('project:') ? record : event.links?.find(id => id.startsWith('project:')) ?? null;
  const placeIds = new Set(event.links?.filter(id => id.startsWith('place:')) ?? []);
  if (record.startsWith('place:')) placeIds.add(record);
  if (project && after.settlementProjects?.[project]?.place) placeIds.add(after.settlementProjects[project].place!);
  if (thread && record === thread) for (const id of [...(after.threads?.[thread]?.places ?? []), ...(after.threads?.[thread]?.produced.place ? [after.threads[thread].produced.place!] : [])]) placeIds.add(id);
  const eventRecord = record.startsWith('event:') ? after.settlementEvents?.[record] : undefined;
  const places: MomentPlace[] = [...placeIds].map(id => after.places?.[id] ?? before?.places?.[id]).filter(place => !!place).map(place => {
    const was = before?.places?.[place!.id], now = after.places?.[place!.id];
    return { id: place!.id, name: displayName(after, place!), archetype: place!.archetype, zone: place!.zone, position: place!.position,
      before: was ? { status: was.status, condition: was.condition } : null, after: now ? { status: now.status, condition: now.condition } : null };
  });
  const people = new Map<string, MomentPerson['part']>();
  for (const item of event.moment!.people ?? []) people.set(item.id, item.part);
  for (const id of eventRecord?.people ?? []) if (!people.has(id)) people.set(id, eventRecord!.kind === 'newcomers' ? 'newcomer' : 'owner');
  if (event.person && !people.has(event.person)) people.set(event.person, 'speaker');
  const spoken = ['gathering', 'dispute', 'succession'].includes(marker.kind) || (marker.kind === 'teaching' && record.startsWith('thread:'));
  const lines = thread && spoken ? linesFor(events, thread, event.scene).map(line => ({ ...line, name: nameOf(after, line.from) ?? line.from })) : [];
  for (const line of lines) if (!people.has(line.from)) people.set(line.from, 'speaker');
  const shownPeople = [...people].map(([id, part]) => ({ id, name: nameOf(after, id) ?? id, household: after.people?.[id]?.household ?? before?.people?.[id]?.household ?? '', part }));
  return { ...marker, title: marker.kind === 'teaching' ? teachingTitle(marker.title, shownPeople) : marker.title, places,
    people: shownPeople,
    lines, thread, event: eventRecord?.id ?? null, project,
    durationMs: Math.min(8000, Math.max(3000, durations[marker.kind] + (lines.length > 3 ? (lines.length - 3) * 500 : 0))) };
}

// ---------------------------------------------------------------- fork options

/** When a project began: its recorded start, else the year its thread opened. */
const started = (world: World, project: { started: { year: number } | null; thread: string | null }) =>
  project.started?.year ?? (project.thread ? world.threads?.[project.thread]?.opened.year ?? null : null);

export function forkOptions(world: World): Omit<ForkOptions, 'revision'> {
  const s = world.settlement!;
  return {
    year: s.clock.year, season: s.clock.season, hazard: s.settings.hazard,
    people: Object.values(world.people ?? {}).filter(person => person.alive).map(person => ({ id: person.id, name: person.name, seat: person.seat, values: person.values, temperament: person.temperament,
      skills: Object.entries(person.skills).map(([name, skill]) => ({ name, level: skill.level })) })),
    // A project whose site was abandoned has nothing left to decide; the rest are told apart by sponsor and start year,
    // since residents often retry the same build under the same name.
    projects: Object.values(world.settlementProjects ?? {}).filter(project => ['awaiting_ruling', 'building', 'stalled'].includes(project.status)
      && !(project.place && world.places?.[project.place]?.status === 'abandoned'))
      .map(project => ({ id: project.id, object: project.object + ' (' + (nameOf(world, project.sponsor) ?? project.sponsor) + (started(world, project) !== null ? ', year ' + started(world, project) : '') + ')',
        status: project.status, odds: project.ruling?.adjusted ?? null })),
    threads: Object.values(world.threads ?? {}).filter(thread => ['open', 'parked'].includes(thread.status)).map(thread => ({ id: thread.id, topic: thread.topic, status: thread.status, tier: thread.tier })),
  };
}

// ---------------------------------------------------------------- codex ("How this world works")

/** Who or what created a codex entry, as a reader sees it: the project's action, the thread's topic, or the founding. */
export function actionText(world: World, id: string): { record: string | null; text: string } {
  if (!id || id === 'founding') return { record: null, text: 'Present at the founding' };
  const project = world.settlementProjects?.[id];
  if (project) return { record: project.place ?? project.thread ?? project.id, text: (nameOf(world, project.sponsor) ?? project.sponsor) + ': ' + project.verb.replace('_', ' ') + ' ' + project.object };
  const thread = world.threads?.[id];
  if (thread) return { record: thread.id, text: thread.topic };
  const event = world.settlementEvents?.[id];
  if (event) return { record: event.id, text: event.kind.replace('_', ' ') + ': ' + event.text };
  const rule = world.settlementRules?.[id];
  if (rule) return { record: rule.thread ?? rule.id, text: rule.text };
  return { record: null, text: id };
}
export type CodexResourceView = Resource & { createdByText: string; createdByRecord: string | null };
export type CodexKindView = KindEntry & { createdByText: string; createdByRecord: string | null; places: number; standing: number };
export type CodexTechniqueView = Technique & { createdByText: string; createdByRecord: string | null };
export type CodexRevisionView = CodexRevision & { name: string; byText: string; byRecord: string | null };
export type CodexView = { resources: CodexResourceView[]; kinds: CodexKindView[]; techniques: CodexTechniqueView[]; revisions: CodexRevisionView[] };
const placeKind = (world: World, placeId: string) => {
  const place = world.places?.[placeId] as (World['places'] & {})[string] & { kind?: string | null } | undefined;
  const project = place?.project ? world.settlementProjects?.[place.project] as { kind?: string | null } | undefined : undefined;
  return place?.kind ?? project?.kind ?? null;
};
/** The codex at a scene: every resource, kind and technique with the action that created it, and the revision log. */
export function codexAt(world: World): CodexView {
  const by = (id: string) => { const action = actionText(world, id); return { createdByText: action.text, createdByRecord: action.record }; };
  const places = Object.values(world.places ?? {});
  const kinds = Object.values(world.codexKinds ?? {}).map(kind => {
    // Plans abandoned before they stood are not places of this kind; counting them made "5 standing of 44".
    const mine = places.filter(place => placeKind(world, place.id) === kind.id && !neverStood(place));
    return { ...kind, ...by(kind.createdBy), places: mine.length, standing: mine.filter(place => place.status === 'in_use' || place.status === 'damaged').length };
  });
  const names: Record<string, string> = {};
  for (const register of ['codexResources', 'codexKinds', 'codexTechniques'] as const) for (const entry of Object.values(world[register] ?? {})) names[register + ':' + entry.id] = entry.name;
  const revisions = Object.values(world.codexRevisions ?? {}).map(revision => {
    const action = actionText(world, revision.by);
    return { ...revision, name: names[revision.entry.register + ':' + revision.entry.id] ?? revision.entry.id, byText: action.text, byRecord: action.record };
  }).sort((a, b) => a.year - b.year || a.season - b.season || a.id.localeCompare(b.id));
  return {
    resources: Object.values(world.codexResources ?? {}).map(resource => ({ ...resource, ...by(resource.createdBy) })),
    kinds: kinds.sort((a, b) => b.standing - a.standing || a.name.localeCompare(b.name)),
    techniques: Object.values(world.codexTechniques ?? {}).map(technique => ({ ...technique, ...by(technique.createdBy) })),
    revisions,
  };
}

// ---------------------------------------------------------------- synthetic moments (codex kinds, beats, compiled rules)

/**
 * A moment built for a record the journal has no animation event for: a codex kind (its first place, or the kind on its
 * own), a story beat, or a compiled rule or institution. `source` and `family` let the viewer pick a template for things
 * that did not exist when the templates were written.
 */
export type MomentSource = 'journal' | 'codex' | 'beat' | 'rule' | 'event';
// BeatView, beatsAt and the beat moments live in settlement-beats-read.ts: prompt and view builders import this file,
// and beat text must never be reachable from them (Stream G's gate).
export type MomentView = Moment & { source?: MomentSource; family?: RenderFamily | null; codexKind?: string | null; beatKind?: string | null; beatCategory?: BeatCategory | null; eventKind?: string | null };
export const placeMoment = (world: World, id: string): MomentPlace | null => {
  const place = world.places?.[id];
  return place ? { id, name: displayName(world, place), archetype: place.archetype, zone: place.zone, position: place.position, before: null, after: { status: place.status, condition: place.condition } } : null;
};
export const momentPerson = (world: World, id: string, part: MomentPerson['part']): MomentPerson => ({ id, name: nameOf(world, id) ?? id, household: world.people?.[id]?.household ?? '', part });
export const beatKinds: Record<BeatCategory, MomentKind> = { politics: 'dispute', economy: 'build', culture: 'gathering', memory: 'gathering', survival: 'damage', unusual: 'gathering' };
export function codexMoment(world: World, kindId: string, scene: number): MomentView | null {
  const kind = world.codexKinds?.[kindId];
  if (!kind) return null;
  const first = Object.values(world.places ?? {}).filter(place => placeKind(world, place.id) === kindId).sort((a, b) => (a.built ?? Infinity) - (b.built ?? Infinity) || a.id.localeCompare(b.id))[0];
  const revision = Object.values(world.codexRevisions ?? {}).find(item => item.entry.register === 'codexKinds' && item.entry.id === kindId && item.change === 'created');
  const year = first?.built ?? revision?.year ?? 0;
  const project = first?.project ?? (world.settlementProjects?.[kind.createdBy] ? kind.createdBy : null);
  return { id: kindId + '@codex', kind: 'build', record: kindId, scene, year, season: revision?.season ?? 0, title: 'A new kind of place: ' + kind.name,
    places: first ? [placeMoment(world, first.id)!] : [], people: (first?.builders ?? []).map(id => momentPerson(world, id, 'builder')), lines: [],
    thread: world.threads?.[kind.createdBy] ? kind.createdBy : null, event: null, project, durationMs: 6000,
    source: 'codex', family: kind.renderFamily, codexKind: kind.id };
}
export function ruleMoment(world: World, ruleId: string, scene: number): MomentView | null {
  const rule = world.settlementRules?.[ruleId];
  if (!rule) return null;
  const first = rule.revisions[0];
  const places = rule.places.map(id => placeMoment(world, id)).filter((item): item is MomentPlace => !!item);
  return { id: ruleId + '@rule', kind: 'gathering', record: ruleId, scene, year: first?.year ?? rule.start, season: first?.season ?? 0,
    title: (rule.compiled ? 'Institution: ' : 'Rule: ') + rule.text, places, people: rule.parties.slice(0, 8).map(id => momentPerson(world, id, 'party')),
    lines: rule.compiled ? [rule.compiled.who, rule.compiled.what, rule.compiled.when].filter(Boolean).map(text => ({ from: '', name: 'Compiled', kind: 'engine' as const, text, year: first?.year ?? 0, season: first?.season ?? 0, thread: rule.thread ?? '' })) : [],
    thread: rule.thread, event: null, project: null, durationMs: 5000, source: 'rule', family: places[0]?.archetype ?? null };
}
// ---------------------------------------------------------------- "Still hardcoded" (docs/hardcoded-rules.md, read-only)

export type LawRow = { id: string; rule: string; owner: string; status: string; where: string; section: string };
/** The Law and Plumbing rows of the hardcoded-rules inventory (also every row still hardcoded, flagged by status). */
export function parseHardcodedRules(markdown: string): { rows: LawRow[]; counts: Record<string, number> } {
  const rows: LawRow[] = [];
  let section = '';
  for (const line of markdown.split('\n')) {
    const heading = /^##\s+(.+)$/.exec(line);
    if (heading) { section = heading[1].trim(); continue; }
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim());
    if (cells.length !== 5 || !/^[A-Z]\d+$/.test(cells[0])) continue;
    rows.push({ id: cells[0], rule: cells[1], owner: cells[2].replace(/\*\*/g, ''), status: cells[3], where: cells[4], section });
  }
  const counts: Record<string, number> = {};
  for (const row of rows) { const key = statusKey(row.status); counts[key] = (counts[key] ?? 0) + 1; }
  return { rows, counts };
}
/** The first word of a status cell: law, plumbing, hardcoded, moved or removed. */
export const statusKey = (status: string) => (/^(law|plumbing|hardcoded|moved|removed)/i.exec(status.replace(/\*\*/g, '').trim())?.[1] ?? 'other').toLowerCase();

// ---------------------------------------------------------------- live feed (new scenes since a revision)

export type FeedScene = { number: number; year: number; season: number; markers: MomentMarker[] };
