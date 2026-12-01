import type { World, WorldEvent } from '../contracts/index.ts';
import type { Beat, BeatCategory, Constitution, KindEntry, Person, Place, SettlementRule, Thread } from '../contracts/settlement.ts';
import { adultAge, eraYears } from '../contracts/settlement.ts';

// Stream G: story beats (docs/plan-v3.md section 4c), detected read-side from the records afterwards. Pure: no model
// calls, no writes, never stored in run state. Beat text must NEVER reach a prompt or a view a model sees: no view or
// prompt builder may import this module (tests/settlement-gates.test.ts checks the import graph).
//
// The thresholds below decide only what gets *flagged* for a reader; they never change an outcome in the world.

export const beatSettings = {
  /** Two households are a faction when they sided together in at least this many contested threads... */
  factionMinThreads: 3,
  /** ...and agreed at least this share of the time, while opposing someone else at least once. */
  factionAgreement: .75,
  /** A household holding at least this share of something (with at least `concentrationMinItems` items in play). */
  concentrationShare: .5,
  concentrationMinItems: 3,
  /** Gini of household wealth above which inequality is flagged, with at least this many households. */
  inequalityGini: .4,
  inequalityMinHouseholds: 3,
  /** Departures in one year that make a schism (or a whole household leaving together). */
  schismMinPeople: 3,
  /** A broken promise counts as remembered when a grudge about the promiser's line is noted this many years later. */
  rememberedAfterYears: 10,
  /** Recovery: share of the places a disaster damaged that are repaired within `recoveryYears`. */
  recoveryShare: .5,
  recoveryYears: 5,
  /** Unusual: a verb used in at most this share of initiatives (given at least `rareMinInitiatives`). */
  rareShare: .03,
  rareMinInitiatives: 20,
  /** Unprecedented kind or outlier rule: unique among at least this many. */
  outlierMinPopulation: 5,
} as const;

type Ctx = { world: World; people: Record<string, Person>; threads: Thread[]; rules: SettlementRule[]; places: Place[]; kinds: Record<string, KindEntry>; now: number };
const standing = (place: Place) => place.status === 'in_use' || place.status === 'damaged';
const generation = (person: Person | undefined) => person?.generation ?? 1;
const kindOf = (ctx: Ctx, place: Place) => { const id = (place as Place & { kind?: string }).kind; return id ? ctx.kinds[id] : undefined; };
const signatureOf = (kind: KindEntry) => [[...kind.relieves].sort().join('+'), kind.inputs.map(item => item.resource).sort().join('+'), kind.outputs.map(item => item.resource).sort().join('+'), [...kind.holds].sort().join('+')].join('|');
const householdOf = (ctx: Ctx, person: string) => ctx.people[person]?.household ?? null;
const name = (ctx: Ctx, person: string) => ctx.people[person]?.name ?? person;
const houseName = (ctx: Ctx, id: string) => ctx.world.households?.[id]?.name ?? id;
const share = (part: number, whole: number) => whole ? part / whole : 0;
const firstTerms = (thread: Thread) => thread.revisions[0]?.terms ?? null;
const descendantsOf = (ctx: Ctx, id: string): Set<string> => {
  const out = new Set<string>(), queue = [...(ctx.people[id]?.children ?? [])];
  while (queue.length) { const next = queue.shift()!; if (out.has(next)) continue; out.add(next); queue.push(...(ctx.people[next]?.children ?? [])); }
  return out;
};
const lineOf = (ctx: Ctx, id: string) => new Set([id, ...descendantsOf(ctx, id)]);
const sideOf = (kind: string | undefined) => kind === 'accept' ? 1 : kind === 'decline' || kind === 'counter' ? -1 : 0;

function beat(category: BeatCategory, kind: string, when: { year: number; season?: number }, records: string[], people: string[], summary: string, unusual = false): Beat {
  const ids = [...new Set(records)].sort();
  return { id: kind + ':' + (ids.length ? ids.join(',') : when.year), kind, category, year: when.year, season: when.season ?? 0, records: ids, people: [...new Set(people)].sort(), summary, ...(unusual ? { unusual: true } : {}) };
}

// ---------------------------------------------------------------- politics

function factions(ctx: Ctx): Beat[] {
  const pairs = new Map<string, { together: number; apart: number; threads: string[]; last: number }>();
  const opposed = new Map<string, number>();
  for (const thread of ctx.threads) {
    const sides = new Map<string, number>();
    for (const [person, reply] of Object.entries(thread.responses)) {
      const house = householdOf(ctx, person), side = person === thread.proposer ? 1 : sideOf(reply);
      if (house && side) sides.set(house, side);
    }
    if (thread.proposer && householdOf(ctx, thread.proposer)) sides.set(householdOf(ctx, thread.proposer)!, 1);
    const houses = [...sides.keys()].sort();
    if (houses.length < 3 || new Set(sides.values()).size < 2) continue; // only threads where households actually split
    for (let i = 0; i < houses.length; i++) for (let j = i + 1; j < houses.length; j++) {
      const key = houses[i] + '|' + houses[j], item = pairs.get(key) ?? { together: 0, apart: 0, threads: [], last: 0 };
      if (sides.get(houses[i]) === sides.get(houses[j])) item.together++; else { item.apart++; opposed.set(houses[i], (opposed.get(houses[i]) ?? 0) + 1); opposed.set(houses[j], (opposed.get(houses[j]) ?? 0) + 1); }
      item.threads.push(thread.id); item.last = Math.max(item.last, thread.closed?.year ?? thread.opened.year);
      pairs.set(key, item);
    }
  }
  // Join allied pairs into blocs.
  const allied = [...pairs].filter(([, item]) => item.together >= beatSettings.factionMinThreads && share(item.together, item.together + item.apart) >= beatSettings.factionAgreement);
  const parent = new Map<string, string>();
  const find = (x: string): string => { while (parent.get(x) && parent.get(x) !== x) x = parent.get(x)!; return x; };
  for (const [key] of allied) { const [a, b] = key.split('|'); parent.set(a, find(a)); parent.set(b, find(b)); parent.set(find(b), find(a)); }
  const blocs = new Map<string, string[]>();
  for (const house of parent.keys()) blocs.set(find(house), [...(blocs.get(find(house)) ?? []), house]);
  return [...blocs.values()].filter(bloc => bloc.some(house => (opposed.get(house) ?? 0) > 0)).map(bloc => {
    const items = allied.filter(([key]) => key.split('|').every(house => bloc.includes(house))).map(([, item]) => item);
    const members = bloc.flatMap(house => ctx.world.households?.[house]?.members ?? []);
    return beat('politics', bloc.length > 2 ? 'coalition' : 'faction', { year: Math.max(...items.map(item => item.last)) }, [...bloc.sort(), ...items.flatMap(item => item.threads)], members,
      bloc.map(house => houseName(ctx, house)).join(', ') + ' consistently side together in split threads.');
  });
}

function powerConcentration(ctx: Ctx): Beat[] {
  const out: Beat[] = [];
  const seats = Object.values(ctx.world.settlement?.seats ?? {});
  const holders = seats.map(seat => seat.holder).filter((id): id is string => !!id && !!ctx.people[id]?.alive);
  const tally = (houses: string[]) => { const counts = new Map<string, number>(); for (const house of houses) counts.set(house, (counts.get(house) ?? 0) + 1); return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]; };
  const check = (what: string, houses: string[], records: string[]) => {
    if (houses.length < beatSettings.concentrationMinItems) return;
    const top = tally(houses);
    if (top && top[1] > 1 && share(top[1], houses.length) >= beatSettings.concentrationShare)
      out.push(beat('politics', 'power_concentration', { year: ctx.now }, [top[0], ...records], ctx.world.households?.[top[0]]?.members ?? [], houseName(ctx, top[0]) + ' holds ' + top[1] + ' of ' + houses.length + ' ' + what + '.'));
  };
  // Wave 2 (M6): concentration the defaults produced is not a beat. A seat held since founding or passed on by the
  // day-0 succession default, and a founding place (no project), concentrate nothing anyone decided.
  const decidedSeats = seats.filter(seat => { const reason = seat.history.at(-1)?.reason ?? ''; return reason !== 'founder' && !reason.startsWith('world default'); });
  const decidedHolders = decidedSeats.map(seat => seat.holder).filter((id): id is string => !!id && !!ctx.people[id]?.alive);
  if (decidedHolders.length) check('seats', holders.map(id => ctx.people[id].household), seats.map(seat => seat.id));
  const kept = ctx.places.filter(place => standing(place) && !!place.project).flatMap(place => place.maintainers.filter(item => item.to === null).map(item => ({ place: place.id, house: item.by.kind === 'household' ? item.by.id : householdOf(ctx, item.by.id) })))
    .filter((item): item is { place: string; house: string } => !!item.house);
  check('kept places', kept.map(item => item.house), kept.map(item => item.place));
  const stores = ctx.places.filter(place => standing(place) && !!place.project && Object.values(place.holdings).some(amount => (amount ?? 0) > 0));
  const storeOwners = stores.flatMap(place => place.owners.map(owner => owner.kind === 'household' ? owner.id : householdOf(ctx, owner.id))).filter((id): id is string => !!id);
  check('stores', storeOwners, stores.map(place => place.id));
  return out;
}

function successionFights(ctx: Ctx): Beat[] {
  const out: Beat[] = [];
  for (const seat of Object.values(ctx.world.settlement?.seats ?? {})) {
    // The holder's last handover words name an heir; the seat then went to someone else while that heir lived.
    const words = seat.handover, after = seat.history.at(-1), before = seat.history.at(-2);
    const named = words?.heir ?? null;
    if (words && named && after && before && after.from >= words.year && named !== after.holder && ctx.people[named] && (ctx.people[named].died ?? Infinity) > after.from)
      out.push(beat('politics', 'passed_over_heir', { year: after.from }, [seat.id], [before.holder, named, after.holder], name(ctx, named) + ' was named heir to ' + seat.id + ' but ' + name(ctx, after.holder) + ' took it.'));
  }
  for (const thread of ctx.threads) if (thread.kind === 'claim' && (thread.claimants?.length ?? 0) > 1)
    out.push(beat('politics', 'contested_claim', thread.opened, [thread.id, ...thread.places], thread.claimants!, (thread.claimants ?? []).map(id => name(ctx, id)).join(' and ') + ' claimed the same thing.'));
  for (const rule of ctx.rules) if (rule.kind === 'succession' && !rule.engineDefault && rule.revisions.length > 1)
    out.push(beat('politics', 'succession_rewritten', rule.revisions.at(-1)!, [rule.id, ...rule.revisions.map(item => item.thread).filter((id): id is string => !!id)], rule.parties, 'The succession rule was rewritten ' + (rule.revisions.length - 1) + ' times.'));
  return out;
}

function reformAndRevolt(ctx: Ctx): Beat[] {
  const out: Beat[] = [];
  for (const rule of ctx.rules) {
    if (rule.engineDefault) continue;
    const authors = rule.parties.filter(id => ctx.people[id]);
    const authorGeneration = Math.min(...authors.map(id => generation(ctx.people[id])), Infinity);
    const changes = [...rule.revisions.slice(1).map(item => ({ year: item.year, season: item.season, thread: item.thread })), ...(rule.end !== null ? [{ year: rule.end, season: 0, thread: null as string | null }] : [])];
    for (const change of changes) {
      const thread = change.thread ? ctx.world.threads?.[change.thread] : undefined;
      const changer = thread?.proposer;
      if (!changer || generation(ctx.people[changer]) <= authorGeneration) continue;
      const heirs = new Set(authors.flatMap(id => [...descendantsOf(ctx, id)]));
      const against = Object.entries(thread!.responses).filter(([id, kind]) => (heirs.has(id) || authors.includes(id)) && sideOf(kind) < 0).map(([id]) => id);
      // Wave 2 (M6): a reform is political only when another household declined it; an unopposed change is an amendment.
      const declined = Object.entries(thread!.responses).filter(([id, kind]) => sideOf(kind) < 0 && householdOf(ctx, id) !== householdOf(ctx, changer)).map(([id]) => id);
      if (against.length) out.push(beat('politics', 'revolt', change, [rule.id, thread!.id], [changer, ...authors, ...against], name(ctx, changer) + ' (generation ' + generation(ctx.people[changer]) + ') changed an inherited rule over the objection of its authors\' line.'));
      else if (declined.length) out.push(beat('politics', 'reform', change, [rule.id, thread!.id], [changer, ...authors, ...declined], name(ctx, changer) + ' (generation ' + generation(ctx.people[changer]) + ') changed an inherited rule though ' + declined.map(id => name(ctx, id)).join(', ') + ' declined.'));
      else out.push(beat('culture', 'amendment', change, [rule.id, thread!.id], [changer, ...authors], name(ctx, changer) + ' (generation ' + generation(ctx.people[changer]) + ') amended an inherited rule unopposed.'));
    }
  }
  return out;
}

function governanceInvented(ctx: Ctx): Beat[] {
  const out: Beat[] = [];
  const founding = new Set(Object.values(ctx.world.settlement?.seats ?? {}).filter(seat => (seat.history[0]?.from ?? 0) === 0).map(seat => seat.id));
  for (const seat of Object.values(ctx.world.settlement?.seats ?? {})) if (!founding.has(seat.id) && seat.history.length)
    out.push(beat('politics', 'governance_invented', { year: seat.history[0].from }, [seat.id], [seat.history[0].holder], 'A new seat, ' + seat.id + ', was created by the residents.'));
  // Wave 2 (M6): taking up a role is not inventing governance. Only a new seat, a compiled institution that grants,
  // holds or removes seats, or a change to the decision procedure itself counts.
  for (const rule of ctx.rules) {
    const effects = rule.compiled?.effects ?? [];
    if (rule.engineDefault) continue;
    if (rule.kind === 'constitution' || rule.compiled?.constitution)
      out.push(beat('politics', 'governance_invented', { year: rule.start }, [rule.id], rule.parties, 'The residents changed how they decide: ' + rule.text.slice(0, 120)));
    else if (effects.some(effect => String(effect.kind).startsWith('seat_')))
      out.push(beat('politics', 'governance_invented', { year: rule.start }, [rule.id], rule.parties, 'An institution that grants or removes seats was agreed.'));
  }
  const constitution = (ctx.world.settlement as { constitution?: Constitution } | undefined)?.constitution;
  for (const change of constitution?.history ?? []) if (change.rule || change.thread)
    out.push(beat('politics', 'governance_invented', change, [change.rule ?? change.thread!], [], 'The constitution changed (version ' + change.version + '): ' + change.text.slice(0, 120)));
  return out;
}

// ---------------------------------------------------------------- invention and economy

function economy(ctx: Ctx): Beat[] {
  const out: Beat[] = [];
  // A new kind of building is a story beat only once one actually stood (a ruling alone, for a build that stalled and was
  // given up, invents nothing anyone saw). It is dated to the year the first one was built.
  for (const kind of Object.values(ctx.kinds)) if (kind.createdBy !== 'founding') {
    const built = ctx.places.filter(place => (place as Place & { kind?: string }).kind === kind.id && place.built !== null && place.built !== undefined).map(place => place.built!);
    if (!built.length) continue;
    out.push(beat('economy', 'new_kind', { year: Math.min(...built) }, [kind.id, kind.createdBy], [], 'A kind the world had never seen: ' + kind.name + '.'));
  }
  // Specialization: most of a household's standing places share one kind making one non-food output.
  for (const house of Object.keys(ctx.world.households ?? {})) {
    const mine = ctx.places.filter(place => standing(place) && place.owners.some(owner => (owner.kind === 'household' ? owner.id : householdOf(ctx, owner.id)) === house));
    const crafts = new Map<string, string[]>();
    for (const place of mine) for (const output of kindOf(ctx, place)?.outputs ?? []) if (output.resource !== 'food') crafts.set(output.resource, [...(crafts.get(output.resource) ?? []), place.id]);
    const top = [...crafts].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))[0];
    if (top && top[1].length > 1 && share(top[1].length, mine.length) > beatSettings.concentrationShare)
      out.push(beat('economy', 'specialization', { year: ctx.now }, [house, ...top[1]], ctx.world.households![house].members, houseName(ctx, house) + ' lives mostly off ' + top[0] + '.'));
  }
  // Inequality: Gini of household wealth (stocks plus holdings in places they own alone).
  const wealth = Object.values(ctx.world.households ?? {}).filter(house => house.members.some(id => ctx.people[id]?.alive)).map(house => ({
    id: house.id, total: Object.values(house.stocks).reduce((sum: number, value) => sum + Math.max(0, value ?? 0), 0)
      + ctx.places.filter(place => standing(place) && place.owners.length === 1 && place.owners[0].id === house.id).reduce((sum, place) => sum + Object.values(place.holdings).reduce((a: number, b) => a + (b ?? 0), 0), 0) }));
  const g = gini(wealth.map(item => item.total));
  if (wealth.length >= beatSettings.inequalityMinHouseholds && g >= beatSettings.inequalityGini) {
    const sorted = [...wealth].sort((a, b) => b.total - a.total);
    out.push(beat('economy', 'inequality', { year: ctx.now }, [sorted[0].id, sorted.at(-1)!.id], [], 'Household wealth is unequal (Gini ' + g.toFixed(2) + '): ' + houseName(ctx, sorted[0].id) + ' holds the most, ' + houseName(ctx, sorted.at(-1)!.id) + ' the least.'));
  }
  // Trade networks: agreed trade threads with more than one household, or more than one partner over time.
  const trades = ctx.threads.filter(thread => thread.status === 'agreed' && firstTerms(thread)?.verb === 'open_trade');
  const traders = new Set(trades.map(thread => householdOf(ctx, thread.proposer)).filter(Boolean));
  // The network is dated (and named) by the trade that first made it one: the second venture, once two households trade.
  // Later ventures join its records and its count but never move it along the timeline.
  if (trades.length > 1 && traders.size > 1) {
    const at = (thread: Thread) => thread.closed ?? thread.opened;
    const ordered = [...trades].sort((a, b) => at(a).year - at(b).year || at(a).season - at(b).season || a.id.localeCompare(b.id));
    const seen = new Set<string>();
    const formed = ordered.findIndex((thread, index) => { const house = householdOf(ctx, thread.proposer); if (house) seen.add(house); return index >= 1 && seen.size > 1; });
    const founding = ordered.slice(0, formed + 1);
    const item = beat('economy', 'trade_network', at(ordered[formed]), trades.map(thread => thread.id), trades.map(thread => thread.proposer), trades.length + ' trade ventures by ' + traders.size + ' households.');
    out.push({ ...item, id: 'trade_network:' + founding.map(thread => thread.id).sort().join(',') });
  }
  return out;
}
function firstYearOfKind(ctx: Ctx, kind: string) {
  const revision = Object.values(ctx.world.codexRevisions ?? {}).find(item => item.entry.register === 'codexKinds' && item.entry.id === kind && item.change === 'created');
  return revision?.year ?? Math.min(ctx.now, ...ctx.places.filter(place => (place as Place & { kind?: string }).kind === kind).map(place => place.built ?? ctx.now));
}
export function gini(values: number[]) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b), n = sorted.length, total = sorted.reduce((a, b) => a + b, 0);
  if (!n || !total) return 0;
  return sorted.reduce((sum, value, index) => sum + (2 * (index + 1) - n - 1) * value, 0) / (n * total);
}

// ---------------------------------------------------------------- culture

/** Words that make a custom about a death (read-side only: they decide what a reader is shown, never an outcome). */
const mourningWords = /\b(death|deaths|dead|die|dies|died|dying|mourn\w*|grief|griev(?:e|es|ed|ing)|funerals?|burials?|bury|buried|graves?|graveside|memorials?|remembrance|in memory|passed away|wake for|lament\w*)\b/i;
const escapeName = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const namesPerson = (text: string, name: string) => !!name.trim() && new RegExp('(^|[^\\p{L}])' + escapeName(name.trim()) + '($|[^\\p{L}])', 'iu').test(text);
/** Everything a custom says: its thread's topic, and the object and wording of each revision, and the rule it founded. */
const customText = (ctx: Ctx, thread: Thread) => [thread.topic, ...thread.revisions.flatMap(revision => [revision.terms?.object ?? '', revision.terms?.wording ?? '']),
  ...(thread.produced.rule ? [ctx.rules.find(rule => rule.id === thread.produced.rule)?.text ?? ''] : [])].join(' \n ');

function culture(ctx: Ctx): Beat[] {
  const out: Beat[] = [];
  for (const rule of ctx.rules) {
    if (rule.engineDefault || rule.end !== null || !rule.parties.length) continue;
    if (!['custom', 'agreement', 'role'].includes(rule.kind) && !(rule.compiled?.effects.length)) continue;
    const authors = rule.parties.map(id => ctx.people[id]).filter(Boolean);
    if (authors.length && authors.every(person => !person.alive)) {
      const lastDeath = Math.max(...authors.map(person => person.died ?? person.left ?? 0));
      out.push(beat('culture', 'custom_outlives_founders', { year: lastDeath }, [rule.id], rule.parties, 'A ' + rule.kind + ' still stands after everyone who made it is gone.'));
    }
  }
  // Rituals: customs founded in a year someone died or came of age. A custom is told as a ritual for a death only when it
  // is about that death: its text names the dead or speaks of death or mourning, or it names the dead among its people
  // (a yearly land check-in founded the season Lio died is not a ritual for Lio).
  const people = Object.values(ctx.people);
  for (const thread of ctx.threads) {
    if (thread.status !== 'agreed' || firstTerms(thread)?.verb !== 'found_custom') continue;
    const year = thread.opened.year;
    const recent = people.filter(person => person.died === year || person.died === year - 1);
    const text = customText(ctx, thread);
    const named = recent.filter(person => namesPerson(text, person.name) || thread.revisions.some(revision => revision.terms?.people.includes(person.id)));
    const deaths = named.length ? named : recent.length && mourningWords.test(text) ? recent : [];
    const comings = people.filter(person => person.born + adultAge === year);
    if (deaths.length) out.push(beat('culture', 'ritual_death', thread.opened, [thread.id], [...thread.parties, ...deaths.map(person => person.id)], 'A custom was founded as ' + deaths.map(person => person.name).join(', ') + ' died.'));
    else if (comings.length) out.push(beat('culture', 'ritual_coming_of_age', thread.opened, [thread.id], [...thread.parties, ...comings.map(person => person.id)], 'A custom was founded as ' + comings.map(person => person.name).join(', ') + ' came of age.'));
  }
  // Naming after founders.
  const founders = people.filter(person => generation(person) === 1);
  const first = (text: string) => text.trim().split(/\s+/)[0]?.toLowerCase() ?? '';
  for (const person of people) {
    if (generation(person) === 1) continue;
    const namesake = founders.find(founder => founder.id !== person.id && first(founder.name) === first(person.name));
    if (namesake) out.push(beat('culture', 'named_after_founder', { year: person.born }, [person.id, namesake.id], [person.id, namesake.id], person.name + ' carries the name of founder ' + namesake.name + '.'));
  }
  // Places kept for meaning: standing, tended, yet they make, hold and relieve nothing.
  for (const place of ctx.places) {
    if (!standing(place)) continue;
    const kind = kindOf(ctx, place);
    const useless = kind ? !kind.outputs.length && !kind.holds.length && !kind.relieves.length : place.archetype === 'shrine';
    const tended = place.maintainers.some(item => item.to === null) || place.history.some(line => line.kind === 'repaired' || line.kind === 'maintained');
    if (useless && tended) out.push(beat('culture', 'place_kept_for_meaning', { year: place.built ?? ctx.now }, [place.id], place.builders, place.name + ' is kept up though it makes and stores nothing.'));
  }
  return out;
}

// ---------------------------------------------------------------- memory across generations

function memory(ctx: Ctx): Beat[] {
  const out: Beat[] = [];
  const people = Object.values(ctx.people);
  const hostile = (person: Person, other: string) => (person.memory.relationships[other] ?? 0) < 0 || person.memory.notes.some(note => note.kind === 'grudge' && note.about === other);
  for (const person of people) {
    if (generation(person) === 1) continue;
    for (const parentId of person.parents) {
      const parent = ctx.people[parentId];
      if (!parent) continue;
      const enemies = new Set([...Object.keys(parent.memory.relationships), ...parent.memory.notes.map(note => note.about ?? '')].filter(id => id && hostile(parent, id)));
      for (const enemy of [...enemies].sort()) {
        const targets = [...lineOf(ctx, enemy)].filter(id => id !== person.id);
        const kept = targets.filter(id => hostile(person, id));
        const ended = targets.filter(id => (person.memory.relationships[id] ?? 0) > 0);
        if (kept.length) out.push(beat('memory', 'inherited_feud', { year: person.born }, [person.id, parentId, enemy, ...kept], [person.id, parentId, ...kept], person.name + ' keeps ' + parent.name + '\'s feud with ' + name(ctx, enemy) + '\'s line.'));
        else if (ended.length) out.push(beat('memory', 'feud_ended', { year: person.born }, [person.id, parentId, enemy, ...ended], [person.id, parentId, ...ended], person.name + ' made peace with the line ' + parent.name + ' was at odds with.'));
      }
    }
  }
  for (const promiser of people) for (const promise of promiser.memory.promises ?? []) {
    if (promise.kept === false) {
      const line = lineOf(ctx, promiser.id);
      for (const wronged of promise.to) for (const rememberer of lineOf(ctx, wronged)) {
        const note = ctx.people[rememberer]?.memory.notes.find(item => item.kind === 'grudge' && item.about && line.has(item.about) && item.year - promise.year >= beatSettings.rememberedAfterYears);
        if (note) out.push(beat('memory', 'broken_promise_remembered', { year: note.year }, [promiser.id, rememberer, ...(promise.thread ? [promise.thread] : [])], [promiser.id, rememberer],
          name(ctx, rememberer) + ' still holds ' + promiser.name + '\'s broken promise against them ' + (note.year - promise.year) + ' years on.'));
      }
    }
  }
  // Debts repaid by heirs: a promise handed over at succession and later kept by the heir to the same people or their line.
  for (const heir of people) {
    const handed = heir.memory.handover;
    if (!handed?.promises.length) continue;
    const giver = ctx.people[handed.from];
    const owedTo = new Set((giver?.memory.promises ?? []).filter(item => item.kept !== true).flatMap(item => item.to.flatMap(id => [...lineOf(ctx, id)])));
    const kept = (heir.memory.promises ?? []).filter(item => item.kept === true && item.year >= handed.year && item.to.some(id => owedTo.has(id)));
    for (const item of kept) out.push(beat('memory', 'debt_repaid_by_heir', { year: item.year }, [heir.id, handed.from, ...(item.thread ? [item.thread] : [])], [heir.id, handed.from, ...item.to], heir.name + ' kept a promise inherited from ' + name(ctx, handed.from) + '.'));
  }
  return out;
}

// ---------------------------------------------------------------- survival and collapse

function survival(ctx: Ctx): Beat[] {
  const out: Beat[] = [];
  const events = Object.values(ctx.world.settlementEvents ?? {});
  for (const event of events) {
    const kind = String(event.kind);
    if (kind !== 'blight' && kind !== 'drought') continue;
    const window = ctx.threads.filter(thread => thread.status === 'agreed' && (thread.closed?.year ?? thread.opened.year) >= event.year && (thread.closed?.year ?? thread.opened.year) <= event.year + 1);
    const sharing = window.filter(thread => thread.revisions.some(revision => revision.terms?.offer || revision.terms?.rule?.kind === 'sharing'));
    const sharingRules = ctx.rules.filter(rule => rule.start >= event.year && rule.start <= event.year + 1 && rule.compiled?.effects.some(effect => effect.kind === 'stock_move'));
    if (sharing.length || sharingRules.length) out.push(beat('survival', 'famine_shared', event, [event.id, ...sharing.map(thread => thread.id), ...sharingRules.map(rule => rule.id)], sharing.flatMap(thread => thread.parties), 'In the ' + kind + ' of year ' + event.year + ' households shared food.'));
    else out.push(beat('survival', 'famine_unshared', event, [event.id], event.people, 'The ' + kind + ' of year ' + event.year + ' passed with no sharing agreed.'));
  }
  const zones = new Map<string, Place[]>();
  for (const place of ctx.places) zones.set(place.zone, [...(zones.get(place.zone) ?? []), place]);
  for (const [zone, places] of zones) {
    const abandoned = places.filter(place => place.status === 'abandoned');
    if (abandoned.length > 1 && !places.some(standing))
      out.push(beat('survival', 'district_abandoned', { year: Math.max(...abandoned.map(place => place.history.at(-1)?.year ?? ctx.now)) }, [zone, ...abandoned.map(place => place.id)], [], (ctx.world.settlement?.zones[zone]?.name ?? zone) + ' was abandoned.'));
  }
  const leavers = new Map<number, Person[]>();
  for (const person of Object.values(ctx.people)) if (person.left !== undefined && person.left !== null) leavers.set(person.left, [...(leavers.get(person.left) ?? []), person]);
  for (const [year, group] of leavers) {
    const households = [...new Set(group.map(person => person.household))];
    const whole = households.filter(house => (ctx.world.households?.[house]?.members ?? []).every(id => group.some(person => person.id === id) || !ctx.people[id]?.alive));
    if (group.length >= beatSettings.schismMinPeople || (whole.length && group.length > 1))
      out.push(beat('survival', 'schism', { year }, [...households, ...group.map(person => person.id)], group.map(person => person.id), group.length + ' people left together in year ' + year + '.'));
  }
  for (const event of events) {
    const damaged = event.places.filter(item => item.result === 'damaged').map(item => item.place);
    if (damaged.length < 2) continue;
    const repaired = damaged.filter(id => ctx.world.places?.[id]?.history.some(line => line.kind === 'repaired' && line.year >= event.year && line.year <= event.year + beatSettings.recoveryYears));
    if (share(repaired.length, damaged.length) >= beatSettings.recoveryShare)
      out.push(beat('survival', 'recovery', event, [event.id, ...repaired], [], repaired.length + ' of ' + damaged.length + ' damaged places were rebuilt after the ' + event.kind + '.'));
  }
  return out;
}

// ---------------------------------------------------------------- unusual

function unusual(ctx: Ctx): Beat[] {
  const out: Beat[] = [];
  const initiatives = ctx.threads.filter(thread => thread.kind === 'action' && firstTerms(thread));
  if (initiatives.length >= beatSettings.rareMinInitiatives) {
    const counts = new Map<string, Thread[]>();
    for (const thread of initiatives) counts.set(firstTerms(thread)!.verb, [...(counts.get(firstTerms(thread)!.verb) ?? []), thread]);
    for (const [verb, threads] of counts) if (share(threads.length, initiatives.length) <= beatSettings.rareShare)
      out.push(beat('unusual', 'rare_verb', threads[0].opened, threads.map(thread => thread.id), threads.map(thread => thread.proposer), 'A rarely used action: ' + verb + ' (' + threads.length + ' of ' + initiatives.length + ').', true));
  }
  const kinds = Object.values(ctx.kinds);
  if (kinds.length >= beatSettings.outlierMinPopulation) {
    const bySignature = new Map<string, KindEntry[]>();
    for (const kind of kinds) bySignature.set(signatureOf(kind), [...(bySignature.get(signatureOf(kind)) ?? []), kind]);
    const families = new Map<string, number>();
    for (const kind of kinds) families.set(kind.renderFamily, (families.get(kind.renderFamily) ?? 0) + 1);
    for (const kind of kinds) if (kind.createdBy !== 'founding' && bySignature.get(signatureOf(kind))!.length === 1 && families.get(kind.renderFamily) === 1)
      out.push(beat('unusual', 'unprecedented_kind', { year: firstYearOfKind(ctx, kind.id) }, [kind.id], [], kind.name + ' is unlike any other kind.', true));
  }
  const decided = ctx.rules.filter(rule => !rule.engineDefault);
  if (decided.length >= beatSettings.outlierMinPopulation) {
    const shape = (rule: SettlementRule) => rule.kind + '|' + (rule.terms ? rule.terms.who + '/' + rule.terms.share : '') + '|' + (rule.compiled?.effects.map(effect => effect.kind).sort().join('+') ?? '');
    const counts = new Map<string, number>();
    for (const rule of decided) counts.set(shape(rule), (counts.get(shape(rule)) ?? 0) + 1);
    for (const rule of decided) if (counts.get(shape(rule)) === 1)
      out.push(beat('unusual', 'outlier_rule', { year: rule.start }, [rule.id], rule.parties, 'A rule unlike the others: ' + rule.text.slice(0, 120), true));
  }
  return out;
}

/** Every story beat the records support, in time order. `events` (the journal) is optional extra evidence. */
export function detectBeats(world: World, events?: WorldEvent[]): Beat[] {
  void events;
  if (!world.settlement) return [];
  const ctx: Ctx = { world, people: world.people ?? {}, threads: Object.values(world.threads ?? {}), rules: Object.values(world.settlementRules ?? {}), places: Object.values(world.places ?? {}),
    kinds: world.codexKinds ?? {}, now: world.settlement.clock.year };
  const all = [factions, powerConcentration, successionFights, reformAndRevolt, governanceInvented, economy, culture, memory, survival, unusual].flatMap(detector => detector(ctx));
  const seen = new Set<string>();
  return all.filter(item => !seen.has(item.id) && seen.add(item.id)).sort((a, b) => a.year - b.year || a.season - b.season || a.id.localeCompare(b.id));
}
/** The era a beat falls in (for timelines). */
export const beatEra = (item: Beat) => Math.floor(item.year / eraYears);
