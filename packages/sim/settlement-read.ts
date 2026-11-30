import type { World, WorldEvent } from '../contracts/index.ts';
import { eraYears, seatIds } from '../contracts/settlement.ts';
import type {
  EraHighlight, EraSummary, ForkOptions, HouseholdSummary, Moment, MomentKind, MomentLine, MomentMarker, MomentPerson, MomentPlace, PersonSummary, SeatSummary, SettlementRule, ThreadMessage,
} from '../contracts/settlement.ts';
import { eraOf, ownersHouseholds } from './settlement.ts';
import { threadSignificance } from './settlement-history.ts';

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
  const heirTo = (id: string) => seatIds.filter(seat => s.seats[seat]?.heir === id);
  const people = Object.values(world.people ?? {}).filter(person => person.born <= year).map(person => ({
    id: person.id, name: person.name, born: person.born, age: (person.alive ? year : person.died ?? person.left ?? year) - person.born, alive: person.alive, died: person.died,
    generation: person.generation ?? 1, household: person.household, householdName: world.households?.[person.household]?.name ?? person.household, seat: person.seat, roles: person.roles,
    values: person.values, temperament: person.temperament,
    skills: Object.entries(person.skills).map(([name, skill]) => ({ name, level: skill.level, teacher: skill.teacher, teacherName: nameOf(world, skill.teacher), year: skill.year })),
    parents: person.parents, children: person.children, heirTo: heirTo(person.id),
  }));
  const seats = seatIds.map(id => s.seats[id]).filter(Boolean).map(seat => ({ id: seat.id, holder: seat.holder, holderName: nameOf(world, seat.holder), heir: seat.heir ?? null,
    heirName: nameOf(world, seat.heir), history: seat.history }));
  const households = Object.values(world.households ?? {}).map(house => {
    const seat = seatIds.find(id => s.seats[id]?.holder && world.people?.[s.seats[id].holder!]?.household === house.id) ?? null;
    return { id: house.id, name: house.name, zone: house.zone, home: homeOf(world, house.id), members: house.members, living: house.members.filter(id => world.people?.[id]?.alive).length,
      seat, food: house.stocks.food, short: house.unmet > 0 };
  });
  const defaults = Object.values(world.settlementRules ?? {}).filter(rule => rule.engineDefault || rule.kind === 'succession');
  return { people, seats, households, defaults };
}

// ---------------------------------------------------------------- eras

const inEra = (year: number, era: number) => eraOf(year) === era;
export function eraHighlights(world: World, era: number): { highlights: EraHighlight[]; counts: EraSummary['counts'] } {
  const items: EraHighlight[] = [];
  const counts = { built: 0, damaged: 0, abandoned: 0, rules: 0, threads: 0, births: 0, deaths: 0, successions: 0, events: 0 };
  for (const place of Object.values(world.places ?? {})) {
    for (const entry of place.history) {
      if (!inEra(entry.year, era)) continue;
      if (entry.kind === 'built' || entry.kind === 'partial') {
        counts.built++;
        const project = place.project ? world.settlementProjects?.[place.project] : undefined;
        items.push({ record: place.id, kind: 'place', year: entry.year, season: entry.season, text: place.name + ' built by ' + place.builders.map(id => nameOf(world, id)).join(' and '),
          significance: 5 + Math.min(4, place.capacity / 20) + new Set(place.history.flatMap(line => line.threads)).size, decided: !!project });
      } else if (entry.kind === 'damaged') {
        counts.damaged++;
        items.push({ record: place.id, kind: 'place', year: entry.year, season: entry.season, text: place.name + ': ' + entry.text, significance: entry.event ? 3.5 : 2.5, decided: false });
      } else if (entry.kind === 'abandoned') {
        counts.abandoned++;
        items.push({ record: place.id, kind: 'place', year: entry.year, season: entry.season, text: place.name + ': ' + entry.text, significance: 4, decided: /decision/.test(entry.text) || entry.threads.length > 0 });
      }
    }
  }
  for (const thread of Object.values(world.threads ?? {})) {
    if (!inEra(thread.opened.year, era)) continue;
    counts.threads++;
    if (thread.tier === 'routine' && !thread.produced.project && !thread.produced.rule) continue;
    items.push({ record: thread.id, kind: 'thread', year: thread.opened.year, season: thread.opened.season, text: thread.topic + ' (' + thread.status + ', ' + thread.tier + ')',
      significance: threadSignificance(world, thread), decided: true });
  }
  for (const rule of Object.values(world.settlementRules ?? {})) {
    for (const revision of rule.revisions) {
      if (!inEra(revision.year, era) || (rule.engineDefault && revision.thread === null)) continue;
      counts.rules++;
      items.push({ record: rule.id, kind: 'rule', year: revision.year, season: revision.season, text: 'Rule: ' + revision.text, significance: 4 + Math.min(3, rule.revisions.length - 1), decided: !rule.engineDefault });
    }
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
  items.sort((a, b) => b.significance - a.significance || a.year - b.year || a.record.localeCompare(b.record));
  return { highlights: items.slice(0, 10), counts };
}
export function erasAt(world: World): EraSummary[] {
  const s = world.settlement!;
  const last = Math.min(eraOf(Math.max(0, s.clock.year - (s.clock.season === 0 && s.clock.year > 0 ? 1 : 0))), Math.max(0, Math.ceil(s.settings.years / eraYears) - 1));
  return Array.from({ length: last + 1 }, (_, era) => {
    const from = era * eraYears, to = Math.min(from + eraYears, s.settings.years) - 1;
    const { highlights, counts } = eraHighlights(world, era);
    const top = highlights.slice(0, 5);
    const summary = top.length ? top.map(item => item.text + ' (year ' + item.year + ', ' + item.record + ').').join(' ') : 'A quiet stretch: nothing of lasting note is recorded.';
    const narration = s.narrations?.[era];
    return { era, from, to, complete: s.clock.year > to || world.minute >= world.horizon,
      title: 'Years ' + from + ' to ' + to + (top[0] ? ': ' + top[0].text.split(':')[0].toLowerCase() : ''), summary, highlights, counts,
      narration: narration?.summary ? narration : null };
  });
}

// ---------------------------------------------------------------- moments

const durations: Record<MomentKind, number> = { build: 6000, repair: 5000, damage: 5000, flood: 7000, abandon: 4000, gathering: 4000, dispute: 6000, succession: 6000,
  arrival: 5000, departure: 4000, birth: 3000, death: 4000, teaching: 4000 };
const yearOf = (event: WorldEvent) => Math.floor(event.minute / 4);
export function momentEvents(events: WorldEvent[]) { return events.filter(event => event.moment); }
export function markerOf(event: WorldEvent): MomentMarker {
  return { id: event.moment!.record + '@' + event.scene, kind: event.moment!.kind, record: event.moment!.record, scene: event.scene, year: yearOf(event), season: event.minute % 4, title: event.title };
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
  const project = record.startsWith('project:') ? record : event.links?.find(id => id.startsWith('project:')) ?? null;
  const placeIds = new Set(event.links?.filter(id => id.startsWith('place:')) ?? []);
  if (record.startsWith('place:')) placeIds.add(record);
  if (project && after.settlementProjects?.[project]?.place) placeIds.add(after.settlementProjects[project].place!);
  if (thread && record === thread) for (const id of [...(after.threads?.[thread]?.places ?? []), ...(after.threads?.[thread]?.produced.place ? [after.threads[thread].produced.place!] : [])]) placeIds.add(id);
  const eventRecord = record.startsWith('event:') ? after.settlementEvents?.[record] : undefined;
  const places: MomentPlace[] = [...placeIds].map(id => after.places?.[id] ?? before?.places?.[id]).filter(place => !!place).map(place => {
    const was = before?.places?.[place!.id], now = after.places?.[place!.id];
    return { id: place!.id, name: place!.name, archetype: place!.archetype, zone: place!.zone, position: place!.position,
      before: was ? { status: was.status, condition: was.condition } : null, after: now ? { status: now.status, condition: now.condition } : null };
  });
  const people = new Map<string, MomentPerson['part']>();
  for (const item of event.moment!.people ?? []) people.set(item.id, item.part);
  for (const id of eventRecord?.people ?? []) if (!people.has(id)) people.set(id, eventRecord!.kind === 'newcomers' ? 'newcomer' : 'owner');
  if (event.person && !people.has(event.person)) people.set(event.person, 'speaker');
  const lines = thread && ['gathering', 'dispute', 'succession'].includes(marker.kind) ? linesFor(events, thread, event.scene).map(line => ({ ...line, name: nameOf(after, line.from) ?? line.from })) : [];
  for (const line of lines) if (!people.has(line.from)) people.set(line.from, 'speaker');
  return { ...marker, places,
    people: [...people].map(([id, part]) => ({ id, name: nameOf(after, id) ?? id, household: after.people?.[id]?.household ?? before?.people?.[id]?.household ?? '', part })),
    lines, thread, event: eventRecord?.id ?? null, project,
    durationMs: Math.min(8000, Math.max(3000, durations[marker.kind] + (lines.length > 3 ? (lines.length - 3) * 500 : 0))) };
}

// ---------------------------------------------------------------- fork options

export function forkOptions(world: World): Omit<ForkOptions, 'revision'> {
  const s = world.settlement!;
  return {
    year: s.clock.year, season: s.clock.season, hazard: s.settings.hazard,
    people: Object.values(world.people ?? {}).filter(person => person.alive).map(person => ({ id: person.id, name: person.name, seat: person.seat, values: person.values, temperament: person.temperament,
      skills: Object.entries(person.skills).map(([name, skill]) => ({ name, level: skill.level })) })),
    projects: Object.values(world.settlementProjects ?? {}).filter(project => ['awaiting_ruling', 'building', 'stalled'].includes(project.status))
      .map(project => ({ id: project.id, object: project.object, status: project.status, odds: project.ruling?.adjusted ?? null })),
    threads: Object.values(world.threads ?? {}).filter(thread => ['open', 'parked'].includes(thread.status)).map(thread => ({ id: thread.id, topic: thread.topic, status: thread.status, tier: thread.tier })),
  };
}
