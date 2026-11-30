import type { World } from '../contracts/index.ts';
import type { ActionTerms, Owner, Place, SeatId, SettlementRule } from '../contracts/settlement.ts';
import { seedNumber } from '../scenarios/index.ts';
import {
  describeRule, describeTerms, eraOf, feedback, householdName, line, nameOf, order, ownerless, ownersHouseholds, remember, round2, seatHolders, seatOrder, st, successionRuleId,
  uniqueId, w, wake, when, zeros,
} from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import { seasonsPerYear } from './settlement-laws.ts';
import { threadMessage } from './settlement-threads.ts';
import { guessArchetype, rulingKey } from './settlement-world.ts';

// Stream C (rules, institutions, governance): what happens when an action is agreed. Builds and other physical
// verbs become projects awaiting a world ruling; rules, agreements, customs, roles, seats, claims, moves and teaching
// are recorded as the residents agreed them.

function owner(world: World, person: string): Owner { return { kind: 'household', id: world.people![person].household }; }
function placePosition(world: World, zoneId: string, index: number): [number, number] {
  const zone = st(world).zones[zoneId];
  const angle = index * 2.399963 + (seedNumber(world.seed + ':place:' + zoneId) % 628) / 100;
  const radius = 1.6 + 1.3 * Math.sqrt(index);
  return [round2(zone.center[0] + Math.cos(angle) * radius), round2(zone.center[1] + Math.sin(angle) * radius)];
}
function ruleText(world: World, terms: ActionTerms) {
  return terms.rule ? describeRule(world, terms.rule) : terms.object;
}
export function execute(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const threads = thread ? [thread] : [];
  const links = [...threads];
  const placeId = terms.place;
  const people = terms.people;
  switch (terms.verb) {
    case 'build': case 'repair': case 'repurpose': case 'explore': case 'open_trade': case 'other': {
      const project = 'project:' + ctx.number + ':' + (Object.keys(world.settlementProjects ?? {}).filter(id => id.startsWith('project:' + ctx.number + ':')).length + 1);
      const key = rulingKey(world, terms);
      let place = placeId;
      if (terms.verb === 'build') {
        const zone = terms.zone!;
        const index = Object.values(world.places ?? {}).filter(item => item.zone === zone).length;
        place = 'place:' + ctx.number + ':' + (Object.keys(world.places ?? {}).filter(id => id.startsWith('place:' + ctx.number + ':')).length + 1);
        // HARDCODED E14 -> world: an unmatched build becomes a 'workshop'.
        const archetype = guessArchetype(terms.object) ?? 'workshop';
        const newPlace: Place = {
          id: place, name: terms.object.replace(/^(a|an|the)\s+/i, '').replace(/^./, char => char.toUpperCase()), purpose: terms.object, archetype, zone,
          position: placePosition(world, zone, index), capacity: 0, condition: 0, status: 'planned', exposure: st(world).zones[zone].exposure,
          // HARDCODED O1 -> residents: owners are every builder's household (law fallback when terms are silent: the sponsor's household).
          owners: [...new Map(people.map(id => [world.people![id].household, owner(world, id)])).values()], builders: [...people],
          maintainers: [], access: null, holdings: {}, yield: {}, built: null, project, history: [],
        };
        ctx.journal.emit({ category: 'work', title: 'Planned: ' + newPlace.name, detail: describeTerms(world, terms), person: sponsor, subject: place, links: [place, project, ...threads] }, draft => {
          draft.places![place!] = newPlace;
          line(draft, place!, { kind: 'planned', text: 'Planned by ' + people.map(id => nameOf(draft, id)).join(' and ') + (thread ? ' after a thread' : ' as a solo decision'), threads, project });
        });
        if (terms.rule) setRule(ctx, sponsor, { ...terms, place }, thread, 'set');
      }
      ctx.journal.emit({ category: 'work', title: 'Awaiting a world ruling: ' + terms.object, detail: 'Cache key ' + key, person: sponsor, subject: project, links: [project, ...(place ? [place] : []), ...threads] }, draft => {
        draft.settlementProjects![project] = { id: project, verb: terms.verb, object: terms.object, sponsor, people: [...people], terms, thread, status: 'awaiting_ruling', key,
          ruling: null, rejections: 0, place: place ?? null, remaining: 0, started: null, finished: null, roll: null, outcome: null };
        if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, project, ...(place ? { place } : {}) };
      });
      return;
    }
    case 'abandon': {
      ctx.journal.emit({ category: 'work', title: 'Abandoned: ' + world.places![placeId!].name, detail: describeTerms(world, terms), person: sponsor, subject: placeId!, links: [placeId!, ...links],
        moment: { kind: 'abandon', record: placeId!, people: people.map(id => ({ id, part: 'party' as const })) } }, draft => {
        const target = draft.places![placeId!];
        target.status = 'abandoned';
        target.maintainers = target.maintainers.map(item => item.to === null ? { ...item, to: st(draft).clock.year } : item);
        line(draft, placeId!, { kind: 'abandoned', text: 'Abandoned by decision of ' + people.map(id => nameOf(draft, id)).join(' and '), threads });
      });
      return;
    }
    case 'set_rule': case 'change_rule': setRule(ctx, sponsor, terms, thread, terms.verb === 'set_rule' ? 'set' : 'change'); return;
    case 'form_agreement': case 'amend_agreement': case 'end_agreement': case 'found_custom': {
      // PLUMBING A13: customs and agreements are deduplicated by exact text.
      const existing = Object.values(world.settlementRules ?? {}).find(rule => rule.kind !== 'access' && rule.end === null && rule.text === terms.object);
      const id = existing?.id ?? 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
      ctx.journal.emit({ category: 'agreement', title: (terms.verb === 'found_custom' ? 'Custom founded: ' : 'Agreement ' + terms.verb.split('_')[0] + 'ed: ') + terms.object, detail: describeTerms(world, terms), person: sponsor, subject: id, links: [id, ...links] }, draft => {
        const prior = draft.settlementRules![id];
        draft.settlementRules![id] = prior ? { ...prior, end: terms.verb === 'end_agreement' ? st(draft).clock.year : prior.end,
          revisions: [...prior.revisions, { ...when(draft), thread, text: terms.object }] } : {
          id, kind: terms.verb === 'found_custom' ? 'custom' : 'agreement', text: terms.object, terms: terms.rule, parties: [...people], places: placeId ? [placeId] : [], zone: terms.zone,
          start: st(draft).clock.year, end: terms.verb === 'end_agreement' ? st(draft).clock.year : null, thread, revisions: [{ ...when(draft), thread, text: terms.object }] };
        if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
      });
      return;
    }
    case 'take_role': case 'hand_over_role': case 'refuse_role': {
      const role = terms.object.trim().toLowerCase();
      if (seatRole(ctx, sponsor, terms, thread)) return;
      const keeper = terms.verb === 'take_role' ? sponsor : terms.verb === 'hand_over_role' ? people.find(id => id !== sponsor) : undefined;
      // HARDCODED A8 -> residents: a keeper is found by keeping words (Stream B/C: an explicit keeper field).
      if (placeId && keeper && /\b(maint\w*|upkeep|keep\w*|care\w*|tend\w*|steward\w*|warden)\b/.test(role)) takeUpkeep(ctx, placeId, keeper, thread);
      ctx.journal.emit({ category: 'agreement', title: nameOf(world, sponsor) + ' · ' + terms.verb.replaceAll('_', ' ') + ': ' + role, detail: describeTerms(world, terms), person: sponsor, links }, draft => {
        const gain = terms.verb === 'take_role' ? [sponsor] : terms.verb === 'hand_over_role' ? people.filter(id => id !== sponsor) : [];
        for (const id of gain) draft.people![id].roles = [...new Set([...draft.people![id].roles, role])];
        if (terms.verb !== 'take_role') draft.people![sponsor].roles = draft.people![sponsor].roles.filter(item => item !== role);
      });
      return;
    }
    case 'teach': {
      // HARDCODED P9 -> world: teaching gives the learner the teacher's level - 1 at once (schools may change it).
      const skill = terms.object.trim().toLowerCase().replace(/^(how to|the)\s+/, '').slice(0, 40);
      const level = world.people![sponsor].skills[skill]?.level ?? 0;
      if (!level) { feedback(ctx, sponsor, 'You cannot teach ' + skill + ': you do not hold that skill.', links); return; }
      for (const learner of people.filter(id => id !== sponsor)) {
        ctx.journal.emit({ category: 'work', title: nameOf(world, learner) + ' learned ' + skill + ' from ' + nameOf(world, sponsor), detail: 'Year ' + st(world).clock.year, person: learner, links,
          moment: { kind: 'teaching', record: learner, people: [{ id: sponsor, part: 'speaker' }, { id: learner, part: 'subject' }] } }, draft => {
          const person = draft.people![learner];
          const current = person.skills[skill]?.level ?? 0;
          person.skills[skill] = { level: Math.max(current, level - 1, 1), teacher: sponsor, year: st(draft).clock.year };
          remember(person, 'Learned ' + skill + ' from ' + nameOf(draft, sponsor) + ' in year ' + st(draft).clock.year);
        });
      }
      return;
    }
    case 'move_household': moveHousehold(ctx, sponsor, terms, thread); return;
    case 'claim': {
      if (placeId) { claimPlace(ctx, sponsor, terms, thread); return; }
      const zone = terms.zone!;
      const houses = [...new Set(people.map(id => world.people![id].household))];
      const id = 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
      ctx.journal.emit({ category: 'agreement', title: 'Land claimed: ' + st(world).zones[zone].name, detail: describeTerms(world, terms), person: sponsor, subject: id, links: [id, ...links] }, draft => {
        st(draft).zones[zone].claimedBy = [...new Set([...st(draft).zones[zone].claimedBy, ...houses])];
        draft.settlementRules![id] = { id, kind: 'ownership', text: terms.object, terms: { kind: 'ownership', who: 'named', households: houses, share: 'all' }, parties: [...people],
          places: [], zone, start: st(draft).clock.year, end: null, thread, revisions: [{ ...when(draft), thread, text: terms.object }] };
        if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
      });
      return;
    }
  }
}
function setRule(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null, mode: 'set' | 'change') {
  const world = w(ctx);
  if (terms.rule?.kind === 'succession') {
    const text = describeRule(world, terms.rule);
    ctx.journal.emit({ category: 'agreement', title: 'Succession rule ' + (mode === 'set' ? 'set' : 'changed'), detail: text, person: sponsor, subject: successionRuleId, links: [successionRuleId, ...(thread ? [thread] : [])] }, draft => {
      const prior = draft.settlementRules![successionRuleId];
      draft.settlementRules![successionRuleId] = { ...prior, terms: terms.rule, text, thread, engineDefault: false, parties: [...new Set([...prior.parties, ...terms.people])],
        revisions: [...prior.revisions, { ...when(draft), thread, text }] };
      if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: successionRuleId };
    });
    return;
  }
  const placeId = terms.place!;
  const place = world.places![placeId];
  const prior = place.access ? world.settlementRules?.[place.access] : undefined;
  const id = prior?.id ?? 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
  const text = ruleText(world, terms);
  const threads = thread ? [thread] : [];
  const changed = !!prior;
  ctx.journal.emit({ category: 'agreement', title: (changed ? 'Rule changed at ' : 'Rule set at ') + place.name, detail: text, person: sponsor, subject: id, links: [id, placeId, ...threads] }, draft => {
    const rule: SettlementRule = prior ? { ...draft.settlementRules![id], kind: terms.rule!.kind, terms: terms.rule, text,
      parties: [...new Set([...prior.parties, ...terms.people])], revisions: [...prior.revisions, { ...when(draft), thread, text }] } : {
      id, kind: terms.rule!.kind, text, terms: terms.rule, parties: [...terms.people], places: [placeId], zone: place.zone, start: st(draft).clock.year, end: null, thread,
      revisions: [{ ...when(draft), thread, text }] };
    draft.settlementRules![id] = rule;
    draft.places![placeId].access = id;
    const now = draft.minute;
    const shortage = Object.values(draft.households ?? {}).some(house => house.unmet > 0)
      || draft.places![placeId].history.some(entry => entry.kind === 'denied' && entry.year * seasonsPerYear + entry.season >= now - seasonsPerYear);
    line(draft, placeId, { kind: 'rule', text: (changed || mode === 'change' ? 'Access rule changed' : 'Access rule set') + ': ' + text + (changed && shortage ? ' (after a shortage)' : ''), threads, rule: id });
    if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
  });
}

const movingPeople = (world: World, sponsor: string, terms: ActionTerms) => [sponsor, ...terms.people.filter(id => id !== sponsor && world.people?.[id]?.alive && world.people[id].household === world.people![sponsor].household)];
/** Moving: a household changes zone, people join another household, or someone without a seat starts a household of their own. */
function moveHousehold(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const links = thread ? [thread] : [];
  const from = world.people![sponsor].household;
  const target = terms.rule?.households.find(id => id !== from && world.households?.[id]);
  const movers = movingPeople(world, sponsor, terms);
  if (target) {
    ctx.journal.emit({ category: 'work', title: movers.map(id => nameOf(world, id)).join(' and ') + ' joined ' + householdName(world, target), detail: describeTerms(world, terms), person: sponsor, links,
      moment: { kind: 'arrival', record: sponsor, people: movers.map(id => ({ id, part: 'newcomer' as const })) } }, draft => {
      for (const id of movers) {
        const old = draft.households![draft.people![id].household];
        old.members = old.members.filter(member => member !== id);
        draft.households![target].members = [...draft.households![target].members, id];
        draft.people![id].household = target;
        remember(draft.people![id], 'Joined ' + draft.households![target].name + ' in year ' + st(draft).clock.year);
      }
    });
    householdEmptied(ctx, from);
    return;
  }
  if (world.people![sponsor].seat || movers.length === world.households![from].members.filter(id => world.people![id]?.alive).length) {
    ctx.journal.emit({ category: 'work', title: householdName(world, from) + ' moved', detail: describeTerms(world, terms), person: sponsor, links }, draft => {
      draft.households![from].zone = terms.zone!;
    });
    return;
  }
  const house = uniqueId('h-' + sponsor, new Set(Object.keys(world.households ?? {})));
  ctx.journal.emit({ category: 'work', title: nameOf(world, sponsor) + ' started a household', detail: describeTerms(world, terms), person: sponsor, subject: house, links,
    moment: { kind: 'arrival', record: sponsor, people: movers.map(id => ({ id, part: 'newcomer' as const })) } }, draft => {
    // HARDCODED E6 -> residents: a new household starts with 2 food (the movers' terms should decide what it takes).
    draft.households![house] = { id: house, name: nameOf(draft, sponsor) + '’s household', members: [...movers], stocks: { ...zeros(), food: 2 }, home: null, zone: terms.zone!, unmet: 0, shortSeasons: 0 };
    for (const id of movers) {
      const old = draft.households![draft.people![id].household];
      old.members = old.members.filter(member => member !== id);
      draft.people![id].household = house;
    }
  });
}
/** A household with nobody left: its places have no living owners until residents claim them. */
export function householdEmptied(ctx: Ctx, house: string) {
  const world = w(ctx);
  const record = world.households?.[house];
  if (!record || record.members.some(id => world.people?.[id]?.alive)) return;
  const orphaned = Object.values(world.places ?? {}).filter(place => place.status !== 'abandoned' && ownersHouseholds(place).includes(house) && ownerless(world, place));
  if (!orphaned.length) return;
  ctx.journal.emit({ category: 'world', title: record.name + ' has no one left', detail: orphaned.map(place => place.name).join(', ') + ' now have no living owner.', subject: house, links: orphaned.map(place => place.id) }, draft => {
    for (const place of orphaned) {
      const target = draft.places![place.id];
      target.maintainers = target.maintainers.map(item => item.to === null && item.by.id === house ? { ...item, to: st(draft).clock.year } : item);
      line(draft, place.id, { kind: 'lapsed', text: 'No one is left in ' + record.name + '; the place has no living owner', threads: [] });
      for (const holder of seatHolders(draft)) wake(draft, holder, place.name + ' has no living owner. Residents may claim it (claim with its place id).', place.id, null, 'inheritance');
    }
  });
}
function claimPlace(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const placeId = terms.place!;
  const houses = [...new Set(terms.people.map(id => world.people![id].household))];
  const id = 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
  ctx.journal.emit({ category: 'agreement', title: 'Claimed: ' + world.places![placeId].name, detail: describeTerms(world, terms), person: sponsor, subject: placeId, links: [placeId, id, ...(thread ? [thread] : [])] }, draft => {
    const place = draft.places![placeId];
    place.owners = houses.map(house => ({ kind: 'household' as const, id: house }));
    draft.settlementRules![id] = { id, kind: 'ownership', text: terms.object, terms: { kind: 'ownership', who: 'named', households: houses, share: 'all' }, parties: [...terms.people],
      places: [placeId], zone: place.zone, start: st(draft).clock.year, end: null, thread, revisions: [{ ...when(draft), thread, text: terms.object }] };
    line(draft, placeId, { kind: 'claimed', text: 'Claimed by ' + houses.map(house => householdName(draft, house)).join(' and '), threads: thread ? [thread] : [], rule: id });
    if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
  });
}
/** Taking on the upkeep of a place: the keeper's household maintains it under the agreement that gave the role. */
function takeUpkeep(ctx: Ctx, placeId: string, keeper: string, thread: string | null) {
  const world = w(ctx);
  ctx.journal.emit({ category: 'agreement', title: nameOf(world, keeper) + ' keeps ' + world.places![placeId].name, detail: 'Upkeep responsibility', person: keeper, subject: placeId, links: [placeId, ...(thread ? [thread] : [])] }, draft => {
    const place = draft.places![placeId];
    const year = st(draft).clock.year;
    place.maintainers = [...place.maintainers.map(item => item.to === null ? { ...item, to: year } : item),
      { by: { kind: 'household' as const, id: draft.people![keeper].household }, agreement: thread, from: year, to: null, person: keeper }];
    line(draft, placeId, { kind: 'maintained', text: 'Upkeep taken on by ' + nameOf(draft, keeper), threads: thread ? [thread] : [] });
  });
}
/** Naming an heir, handing a seat over, refusing to be heir, or taking a vacant seat. Returns false for other roles. */
function seatRole(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const role = terms.object.toLowerCase();
  // HARDCODED A9 -> residents: heir, successor and seat roles are detected by words (Stream B/C: explicit fields).
  const heirWords = /\b(heir|successor|succession|inherit\w*)\b/.test(role), seatWords = /\bseat\b/.test(role);
  if (!heirWords && !seatWords) return false;
  // Seat ids are open (`seat-N`); a named seat counts only if it exists.
  const mentioned = /seat-[a-z0-9]+(?:-[a-z0-9]+)*/.exec(role)?.[0];
  const named: SeatId | undefined = mentioned && st(world).seats[mentioned] ? mentioned : undefined;
  const own = world.people![sponsor].seat;
  const other = terms.people.find(id => id !== sponsor && world.people?.[id]?.alive);
  if (terms.verb === 'refuse_role') {
    const seats = seatOrder(world).filter(seat => st(world).seats[seat].heir === sponsor);
    if (!seats.length) return false;
    ctx.journal.emit({ category: 'agreement', title: nameOf(world, sponsor) + ' refused to be heir', detail: seats.join(', '), person: sponsor, links: thread ? [thread] : [] }, draft => {
      for (const seat of seats) { st(draft).seats[seat].heir = null; wake(draft, st(draft).seats[seat].holder, nameOf(draft, sponsor) + ' refused to be your heir.', seat, null, 'succession'); }
    });
    return true;
  }
  if (terms.verb === 'hand_over_role' && own && other) {
    if (heirWords) nameHeir(ctx, own, other, thread);
    else succeed(ctx, own, other, 'handed over by ' + nameOf(world, sponsor), thread);
    return true;
  }
  if (terms.verb === 'take_role' && seatWords) {
    const seat = named && !st(world).seats[named].holder ? named : seatOrder(world).find(item => !st(world).seats[item].holder);
    const taker = own ? other : sponsor;
    if (!seat || !taker || world.people![taker].seat) { feedback(ctx, sponsor, 'There is no vacant seat to take (or the person already holds one).', thread ? [thread] : []); return true; }
    succeed(ctx, seat, taker, 'chosen by the residents', thread);
    return true;
  }
  return false;
}
export function nameHeir(ctx: Ctx, seat: SeatId, heir: string, thread: string | null) {
  const world = w(ctx);
  const holder = st(world).seats[seat].holder;
  if (heir === holder || !world.people?.[heir]?.alive) return;
  ctx.journal.emit({ category: 'agreement', title: nameOf(world, heir) + ' named heir to ' + (holder ? nameOf(world, holder) : seat), detail: seat, person: holder ?? undefined, subject: seat, links: [heir, ...(thread ? [thread] : [])] }, draft => {
    st(draft).seats[seat].heir = heir;
    remember(draft.people![heir], 'Named heir to ' + seat + ' in year ' + st(draft).clock.year);
  });
}
/**
 * A seat passes to a new holder. The new holder inherits the outgoing holder's open and parked threads (and with them the
 * open matters), receives the handover words, and is woken to decide for themselves.
 */
export function succeed(ctx: Ctx, seat: SeatId, heir: string, reason: string, thread: string | null) {
  const world = w(ctx);
  const outgoing = st(world).seats[seat].holder;
  const handover = st(world).seats[seat].handover;
  const out = outgoing ? world.people![outgoing] : undefined;
  const handoverThread = outgoing ? 'thread:' + ctx.number + ':h-' + seat : null;
  ctx.journal.emit({ category: 'agreement', title: nameOf(world, heir) + ' holds ' + seat, detail: (out ? 'After ' + out.name + ': ' : '') + reason, person: heir, subject: seat,
    links: [heir, ...(outgoing ? [outgoing] : []), ...(thread ? [thread] : []), ...(handoverThread ? [handoverThread] : [])],
    moment: { kind: 'succession', record: seat, people: [...(outgoing ? [{ id: outgoing, part: 'outgoing' as const }] : []), { id: heir, part: 'heir' as const }] } }, draft => {
    const s = st(draft);
    const year = s.clock.year;
    const record = s.seats[seat];
    record.history = [...record.history.map(item => item.to === null ? { ...item, to: year } : item), { holder: heir, from: year, to: null, reason }];
    record.holder = heir;
    record.heir = null;
    record.handover = null;
    if (outgoing && draft.people![outgoing]) draft.people![outgoing].seat = null;
    const next = draft.people![heir];
    const oldSeat = next.seat;
    if (oldSeat && oldSeat !== seat) s.seats[oldSeat].holder = null;
    next.seat = seat;
    s.demography = { births: 0, deaths: 0, departures: 0, successions: 0, comingOfAge: 0, ...s.demography };
    s.demography.successions++;
    if (out) {
      const matters = out.memory.openMatters;
      next.memory.openMatters = [...new Set([...next.memory.openMatters, ...matters])];
      next.memory.handover = { from: outgoing!, seat, year, message: handover?.message ?? '', promises: [...(handover?.promises ?? []), ...(out.memory.promises ?? []).filter(item => item.kept === null).map(item => item.text)].slice(0, 8),
        openMatters: matters, values: out.values };
      for (const item of Object.values(draft.threads ?? {})) {
        if (!['open', 'parked'].includes(item.status) || !item.parties.includes(outgoing!)) continue;
        item.parties = order(draft, [...new Set(item.parties.map(id => id === outgoing ? heir : id))]);
        item.awaiting = item.awaiting.map(id => id === outgoing ? heir : id).filter((id, index, all) => all.indexOf(id) === index);
        if (item.responses[outgoing!]) { item.responses[heir] = item.responses[outgoing!]; delete item.responses[outgoing!]; }
        if (item.proposer === outgoing) item.proposer = heir;
      }
      if (handoverThread && (handover?.message || matters.length)) {
        draft.threads![handoverThread] = { id: handoverThread, topic: 'Handover of ' + seat, kind: 'talk', tier: 'contested', status: 'agreed', proposer: outgoing!, parties: [outgoing!, heir], awaiting: [],
          responses: { [outgoing!]: 'accept', [heir]: 'accept' }, revisions: [{ n: 1, by: outgoing!, terms: null, ...when(draft) }], rounds: 1, reopenings: { era: eraOf(year), count: 0 }, reopen: [],
          places: [], opened: when(draft), closed: when(draft), charge: 0, recent: [], messageCount: 0, produced: {} };
      }
    }
    wake(draft, heir, 'You now hold ' + seat + (out ? ' after ' + out.name + '. Read their handover; the inherited places, rules and open matters are yours to decide on.' : '.'), seat, null, 'succession', true);
  });
  if (handoverThread && w(ctx).threads?.[handoverThread]) {
    const message = handover?.message || 'No words were left.';
    threadMessage(ctx, handoverThread, outgoing!, 'say', message + (out?.memory.openMatters.length ? ' Open matters: ' + out.memory.openMatters.join(', ') + '.' : ''));
  }
}