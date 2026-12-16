import type { World } from '../contracts/index.ts';
import type { ActionTerms, Owner, Ownership, Place, SeatId, SettlementProject, SettlementRule } from '../contracts/settlement.ts';
import { seedNumber } from '../scenarios/index.ts';
import {
  countFallback, describeRule, personOr, placeOr, zoneOr, describeTerms, eraOf, feedback, isAdult, sameWording, successionDefaultReason, householdName, line, nameOf, order, outsidersHere, ownerless, ownersHouseholds, remember, round2, seatHolders, seatOrder, st, successionRuleId,
  tradeCounterparty, uniqueId, w, wake, when,
} from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import { handoverPromiseCap, legacyRoleWords, reaffirmSimilarity, moveFallbackResources, placeLayout, plannedRenderFamily, seasonsPerYear, seatCap, shareFraction } from './settlement-laws.ts';
import { confirmCompiled, nextSeatId, requestCompile } from './settlement-compiler.ts';
import { amendTarget, namedRule, dropUnresolved, threadMessage } from './settlement-threads.ts';
import { guessArchetype, repairProblem, rulingKey, skillOf, wave7, wave9, wave13, wave14, wave16 } from './settlement-world.ts';
import { actingOffice, jointVerbs, pledgingHouses } from './settlement-society-view.ts';

// Stream C (rules, institutions, governance): what happens when an action is agreed. Builds and other physical
// verbs become projects awaiting a world ruling; rules, agreements, customs, roles, seats, claims, moves and teaching
// are recorded as the residents agreed them.

function owner(world: World, person: string): Owner { return { kind: 'household', id: world.people![person].household }; }
const ownerHousehold = (world: World, item: Owner) => item.kind === 'household' ? item.id : world.people?.[item.id]?.household;
/**
 * Owners, keeper and output shares of a finished project, read from the agreed terms (rows O1, O2, O4). Law fallback
 * when the terms are silent (or name no one who exists): the sponsor's household owns, the sponsor keeps, and the
 * output is split evenly among the owner households.
 */
export function ownershipFromTerms(world: World, project: Pick<SettlementProject, 'sponsor' | 'terms'> & Partial<Pick<SettlementProject, 'pledges' | 'office'>>): Ownership {
  const terms = project.terms;
  const exists = (item: Owner) => item.kind === 'household' ? !!world.households?.[item.id] : !!world.people?.[item.id];
  const named = (terms.owners ?? []).filter(exists);
  const sponsorHouse = world.people?.[project.sponsor]?.household;
  // LAW J4 (wave 13, profile v15): silent terms of joint work -> the households that pledged to it own it with the
  // sponsor's; silent terms of work proposed in an office -> every household owns it. Before v15 neither applies.
  const office = wave13(world) && !!(project.office ?? actingOffice(world, project.sponsor, terms.office));
  const pledged = pledgingHouses(world, project.pledges);
  const fallback = office ? Object.keys(world.households ?? {}).filter(id => world.households![id].members.some(member => world.people?.[member]?.alive)).sort()
    : [...new Set([...(sponsorHouse ? [sponsorHouse] : []), ...pledged])];
  // LAW O1: silent terms -> the sponsor's household owns.
  const owners: Owner[] = named.length ? [...new Map(named.map(item => [item.kind + ':' + item.id, { kind: item.kind, id: item.id }])).values()]
    : fallback.map(id => ({ kind: 'household' as const, id }));
  // LAW O2: silent terms -> the sponsor keeps.
  const keeperId = terms.keeper && world.people?.[terms.keeper]?.alive ? terms.keeper : world.people?.[project.sponsor] ? project.sponsor : null;
  const keeper = keeperId ? { household: world.people![keeperId].household, person: keeperId } : null;
  const houses = [...new Set(owners.map(item => ownerHousehold(world, item)).filter((id): id is string => !!id))];
  // LAW O4: silent terms -> an even split among owner households; named parts are normalized to fractions.
  const parts = (terms.shares ?? []).filter(item => houses.includes(item.household) && item.parts > 0);
  const total = parts.reduce((sum, item) => sum + item.parts, 0);
  const shares = !houses.length ? null : total > 0
    ? Object.fromEntries(houses.map(house => [house, round2(parts.filter(item => item.household === house).reduce((sum, item) => sum + item.parts, 0) / total)]))
    : Object.fromEntries(houses.map(house => [house, round2(1 / houses.length)]));
  return { owners, keeper, shares };
}
/** LAW G7: competing claimants are ordered by the run's seed (per claim), never by seat order. */
export function claimOrder(world: World, people: Iterable<string>, salt: string) {
  return [...new Set(people)].sort((a, b) => seedNumber(world.seed + ':claim:' + salt + ':' + a) - seedNumber(world.seed + ':claim:' + salt + ':' + b) || a.localeCompare(b));
}
/** Plain-language wording to compile, when the terms carry one (rules, customs, agreements, institutions). */
const wordingOf = (terms: ActionTerms) => terms.wording?.trim() || null;
const sameRuleTerms = (a: SettlementRule['terms'], b: SettlementRule['terms']) =>
  JSON.stringify(a ? { ...a, households: [...a.households].sort() } : null) === JSON.stringify(b ? { ...b, households: [...b.households].sort() } : null);
function placePosition(world: World, zoneId: string, index: number): [number, number] {
  const zone = st(world).zones[zoneId];
  const angle = index * placeLayout.angle + (seedNumber(world.seed + ':place:' + zoneId) % placeLayout.offsets) / placeLayout.offsetScale;
  const radius = placeLayout.radius + placeLayout.step * Math.sqrt(index);
  return [round2(zone.center[0] + Math.cos(angle) * radius), round2(zone.center[1] + Math.sin(angle) * radius)];
}
function ruleText(world: World, terms: ActionTerms) {
  return terms.rule ? describeRule(world, terms.rule) : terms.object;
}
/**
 * J1, J4 (wave 13, profile v15): what joint work carries from its agreed thread: the households' pledges and the office it
 * was proposed in. Nothing before v15, for verbs that take no pledges, or for a solo decision.
 */
function jointOf(world: World, sponsor: string, terms: ActionTerms, thread: string | null): Partial<Pick<SettlementProject, 'pledges' | 'office'>> {
  // LAW J1: only work that is paid for and built carries pledges.
  if (!wave13(world) || !jointVerbs.includes(terms.verb)) return {};
  const record = thread ? world.threads?.[thread] : undefined;
  const office = record?.office ?? actingOffice(world, sponsor, terms.office);
  return { ...(record?.pledges && Object.keys(record.pledges).length ? { pledges: structuredClone(record.pledges) } : {}), ...(office ? { office } : {}) };
}
/**
 * A20 (Plumbing, wave 16, profile v18): agreed terms are carried out with the people still here. A thread can stay open for
 * seasons; whoever it names who has since died or left, and a keeper or heir who has, is left out when it is carried out
 * (the sponsor is kept), with a fact for the sponsor. A place or zone that no longer resolves leaves nothing to do: the
 * sponsor is told and nothing is done. Before v18 the terms were carried out as agreed (crash guards read the gone as absent).
 */
function termsAtExecution(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string): ActionTerms | null {
  const world = w(ctx);
  // PLUMBING A20: a build makes its own place; any other agreed verb needs the place it names to exist still.
  const missing = terms.place && terms.verb !== 'build' && !placeOr(world, terms.place) ? 'there is no place ' + terms.place
    : terms.zone && !zoneOr(world, terms.zone) ? 'there is no zone ' + terms.zone : null;
  if (missing) { feedback(ctx, sponsor, 'Thread ' + thread + ' was agreed, but ' + missing + ', so nothing was done.', [thread]); return null; }
  const { terms: kept, facts } = dropUnresolved(world, sponsor, terms);
  if (facts.length) feedback(ctx, sponsor, 'When thread ' + thread + ' was agreed, these were left out of it: ' + facts.join('; ') + '.', [thread]);
  return kept;
}
export function execute(ctx: Ctx, sponsor: string, agreed: ActionTerms, thread: string | null) {
  // An agreed confirmation of a compiled rule puts the rule in force; it is not a new action.
  if (thread && confirmCompiled(ctx, thread)) return;
  // PLUMBING A20 (wave 16, profile v18): an agreed thread is carried out with the people still here.
  const terms = thread && wave16(w(ctx)) ? termsAtExecution(ctx, sponsor, agreed, thread) : agreed;
  if (!terms) return;
  const world = w(ctx);
  const threads = thread ? [thread] : [];
  const links = [...threads];
  const placeId = terms.place;
  const people = terms.people;
  // P9 (world): teaching is a project the world rules on (per skill: how long, what level a learner reaches); only someone who holds the skill can teach it.
  if (terms.verb === 'teach') {
    const skill = skillOf(terms.object);
    // PLUMBING V7 (wave 14, profile v16): the resident's own words are quoted.
    if (!world.people![sponsor].skills[skill]?.level) { feedback(ctx, sponsor, 'You cannot teach ' + (wave14(world) ? '"' + skill + '"' : skill) + ': you do not hold that skill.', links); return; }
    if (!people.some(id => id !== sponsor)) { feedback(ctx, sponsor, 'Name who learns ' + skill + '.', links); return; }
  }
  // E12 (residents): a trade with another household is an exchange on the agreed terms, applied as agreed (no world ruling).
  // A trade with outsiders needs outsiders the world brought; the world then rules on what the exchange yields.
  if (terms.verb === 'open_trade') {
    const counterparty = tradeCounterparty(world, sponsor, terms);
    if (counterparty) { householdTrade(ctx, sponsor, counterparty, terms, thread); return; }
    if (!outsidersHere(world, terms.zone).length) { feedback(ctx, sponsor, 'No outsiders are here to trade with any more.', links); return; }
  }
  // PLUMBING E34 (profile v9): checked again when an agreed repair is carried out (another repair may have started meanwhile).
  const unrepairable = terms.verb === 'repair' && placeId ? repairProblem(world, placeId) : null;
  if (unrepairable) { feedback(ctx, sponsor, 'The agreed repair was not started: ' + unrepairable, links); return; }
  switch (terms.verb) {
    case 'build': case 'repair': case 'repurpose': case 'explore': case 'open_trade': case 'teach': {
      const project = 'project:' + ctx.number + ':' + (Object.keys(world.settlementProjects ?? {}).filter(id => id.startsWith('project:' + ctx.number + ':')).length + 1);
      const key = rulingKey(world, terms);
      // Teaching happens among people, not at a place (a school's effect comes through its compiled teaching speed).
      let place = terms.verb === 'teach' ? null : placeId;
      if (terms.verb === 'build') {
        const zone = terms.zone!;
        // Crash guard: a build on a zone that does not resolve plans nothing (it used to throw placing the site).
        if (!zoneOr(world, zone)) { feedback(ctx, sponsor, 'The agreed build was not started: there is no zone ' + zone + '.', links); return; }
        const index = Object.values(world.places ?? {}).filter(item => item.zone === zone).length;
        place = 'place:' + ctx.number + ':' + (Object.keys(world.places ?? {}).filter(id => id.startsWith('place:' + ctx.number + ':')).length + 1);
        // E14 (world): the codex kind decides; until the ruling, an unknown object is drawn with a placeholder family (plumbing).
        const archetype = guessArchetype(terms.object, world) ?? plannedRenderFamily;
        const newPlace: Place = {
          id: place, name: terms.object.replace(/^(a|an|the)\s+/i, '').replace(/^./, char => char.toUpperCase()), purpose: terms.object, archetype, zone,
          position: placePosition(world, zone, index), capacity: 0, condition: 0, status: 'planned', exposure: st(world).zones[zone].exposure,
          // O1 (residents; LAW fallback in ownershipFromTerms): the build terms name the owners.
          owners: ownershipFromTerms(world, { sponsor, terms, ...jointOf(world, sponsor, terms, thread) }).owners, builders: [...people],
          maintainers: [], access: null, holdings: {}, yield: {}, built: null, project, history: [],
        };
        ctx.journal.emit({ category: 'work', title: 'Planned: ' + newPlace.name, detail: describeTerms(world, terms), person: sponsor, subject: place, links: [place, project, ...threads] }, draft => {
          draft.places![place!] = newPlace;
          // H3: owners, keeper and shares are decided here from the terms; silent fields are the Law fallback (counted).
          countFallback(draft, 'O1', !terms.owners?.length);
          countFallback(draft, 'O2', !terms.keeper);
          countFallback(draft, 'O6', !terms.shares?.length);
          line(draft, place!, { kind: 'planned', text: 'Planned by ' + people.map(id => nameOf(draft, id)).join(' and ') + (thread ? ' after a thread' : ' as a solo decision'), threads, project });
        });
        if (terms.rule) setRule(ctx, sponsor, { ...terms, place }, thread, 'set');
      }
      ctx.journal.emit({ category: 'work', title: 'Awaiting a world ruling: ' + terms.object, detail: 'Cache key ' + key, person: sponsor, subject: project, links: [project, ...(place ? [place] : []), ...threads] }, draft => {
        draft.settlementProjects![project] = { id: project, verb: terms.verb, object: terms.object, sponsor, people: [...people], terms, thread, status: 'awaiting_ruling', key,
          ruling: null, rejections: 0, place: place ?? null, remaining: 0, started: null, finished: null, roll: null, outcome: null, ...jointOf(world, sponsor, terms, thread) };
        if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, project, ...(place ? { place } : {}) };
      });
      return;
    }
    case 'abandon': {
      // Crash guard: abandoning a place that does not resolve changes nothing.
      if (!placeOr(world, placeId)) { feedback(ctx, sponsor, 'There is no place ' + placeId + ' to abandon.', links); return; }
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
    // M4 (wave 2): `other` is a social act (a council, an exile, a feast): the parties agreed it in a thread, and it is
    // recorded as an agreement the world compiles into what the engine may enforce (stocks, seats, access, teaching
    // speed, or a constitutional change). It never goes to a physical ruling.
    // PLUMBING K8: `other` is routed to the compiler as an agreement.
    case 'other':
    case 'form_agreement': case 'amend_agreement': case 'end_agreement': case 'found_custom': {
      // PLUMBING A13: customs and agreements are deduplicated by exact text.
      const wording = wordingOf(terms);
      // PLUMBING A21 (wave 17, profile v19): a rule named by its id is that rule; without new wording its words stand.
      const named = namedRule(world, terms);
      const text = wording ?? named?.text ?? terms.object;
      // PLUMBING A16 (profile v9): an amendment amends the agreement it concerns (amendTarget), not a new rule.
      const target = amendTarget(world, terms);
      // PLUMBING A18 (profile v11): wordings are compared normalized (case, quotes, punctuation and articles do not make a new rule).
      const same = (a: string, b: string) => wave9(world) ? sameWording(a, b) : a === b;
      const existing = named ?? target?.rule ?? Object.values(world.settlementRules ?? {}).find(rule => rule.kind !== 'access' && rule.end === null && (same(rule.text, terms.object) || same(rule.text, text)));
      const id = existing?.id ?? 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
      const ending = terms.verb === 'end_agreement';
      // Item 5: the same text again is a reaffirmation, never a change. A16 (v9): so is an amendment whose words mostly match it.
      if (existing && !ending && (same(existing.text, text) || !!target && target.similarity >= reaffirmSimilarity)) {
        ctx.journal.emit({ category: 'agreement', title: 'Reaffirmed: ' + existing.text, detail: describeTerms(world, terms), person: sponsor, subject: id, links: [id, ...links] }, draft => {
          draft.settlementRules![id].parties = [...new Set([...draft.settlementRules![id].parties, ...people])];
          if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
        });
        return;
      }
      ctx.journal.emit({ category: 'agreement', title: (terms.verb === 'found_custom' ? 'Custom founded: ' : terms.verb === 'other' ? 'Agreed: ' : 'Agreement ' + terms.verb.split('_')[0] + 'ed: ') + text, detail: describeTerms(world, terms), person: sponsor, subject: id, links: [id, ...links] }, draft => {
        const prior = draft.settlementRules![id];
        draft.settlementRules![id] = prior ? { ...prior, text: ending ? prior.text : text, end: ending ? st(draft).clock.year : prior.end, parties: [...new Set([...prior.parties, ...people])],
          revisions: [...prior.revisions, { ...when(draft), thread, text }] } : {
          id, kind: terms.verb === 'found_custom' ? 'custom' : 'agreement', text, terms: terms.rule, parties: [...people], places: placeId ? [placeId] : [], zone: terms.zone,
          start: st(draft).clock.year, end: ending ? st(draft).clock.year : null, thread, revisions: [{ ...when(draft), thread, text }] };
        // Customs and agreements are compiled by the world; what they enforce takes effect once every party accepts.
        if (!ending) requestCompile(draft, id, sponsor, text, thread);
        if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
      });
      return;
    }
    case 'take_role': case 'hand_over_role': case 'refuse_role': {
      const role = terms.object.trim().toLowerCase();
      if (seatRole(ctx, sponsor, terms, thread)) return;
      // A8 (residents): the terms name the keeper. Only terms that predate the field fall back to keeping words (legacyRoleWords, transitional).
      if (terms.keeper !== undefined) { if (placeId && terms.keeper && world.people?.[terms.keeper]?.alive) takeUpkeep(ctx, placeId, terms.keeper, thread); }
      else {
        const keeper = terms.verb === 'take_role' ? sponsor : terms.verb === 'hand_over_role' ? people.find(id => id !== sponsor) : undefined;
        if (placeId && keeper && legacyRoleWords.keeper.test(role)) takeUpkeep(ctx, placeId, keeper, thread);
      }
      ctx.journal.emit({ category: 'agreement', title: nameOf(world, sponsor) + ' · ' + terms.verb.replaceAll('_', ' ') + ': ' + role, detail: describeTerms(world, terms), person: sponsor, links }, draft => {
        const gain = terms.verb === 'take_role' ? [sponsor] : terms.verb === 'hand_over_role' ? people.filter(id => id !== sponsor) : [];
        for (const id of gain) draft.people![id].roles = [...new Set([...draft.people![id].roles, role])];
        if (terms.verb !== 'take_role') draft.people![sponsor].roles = draft.people![sponsor].roles.filter(item => item !== role);
      });
      return;
    }
    case 'move_household': moveHousehold(ctx, sponsor, terms, thread); return;
    case 'claim': {
      if (placeId) { claimPlace(ctx, sponsor, terms, thread); return; }
      const zone = terms.zone!;
      // Crash guard: a claim on a zone that does not resolve writes no rule.
      if (!zoneOr(world, zone)) { feedback(ctx, sponsor, 'The claim names no zone that exists.', links); return; }
      const houses = [...new Set(people.filter(id => world.people?.[id]).map(id => world.people![id].household))];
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
    const current = world.settlementRules![successionRuleId];
    // Item 5: the same succession terms again are a reaffirmation, never a change (the world default becomes the residents' own rule).
    if (!current.engineDefault && sameRuleTerms(current.terms, terms.rule)) {
      ctx.journal.emit({ category: 'agreement', title: 'Succession rule reaffirmed', detail: text, person: sponsor, subject: successionRuleId, links: [successionRuleId, ...(thread ? [thread] : [])] }, draft => {
        draft.settlementRules![successionRuleId].parties = [...new Set([...draft.settlementRules![successionRuleId].parties, ...terms.people])];
        if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: successionRuleId };
      });
      return;
    }
    ctx.journal.emit({ category: 'agreement', title: 'Succession rule ' + (mode === 'set' ? 'set' : 'changed'), detail: text, person: sponsor, subject: successionRuleId, links: [successionRuleId, ...(thread ? [thread] : [])] }, draft => {
      const prior = draft.settlementRules![successionRuleId];
      draft.settlementRules![successionRuleId] = { ...prior, terms: terms.rule, text, thread, engineDefault: false, parties: [...new Set([...prior.parties, ...terms.people])],
        revisions: [...prior.revisions, { ...when(draft), thread, text }] };
      if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: successionRuleId };
    });
    return;
  }
  const placeId = terms.place!;
  const place = world.places?.[placeId];
  // Crash guard: a rule for a place that does not resolve is not set.
  if (!place) { feedback(ctx, sponsor, 'There is no place ' + placeId + ' for that rule.', thread ? [thread] : []); return; }
  const prior = place.access ? world.settlementRules?.[place.access] : undefined;
  const id = prior?.id ?? 'rule:' + ctx.number + ':' + (Object.keys(world.settlementRules ?? {}).length + 1);
  const wording = wordingOf(terms);
  const text = wording ?? ruleText(world, terms);
  const threads = thread ? [thread] : [];
  const changed = !!prior;
  // PLUMBING A18 (profile v11): the same terms in the same words (compared normalized) reaffirm the rule.
  if (prior && prior.end === null && sameRuleTerms(prior.terms, terms.rule) && (wave9(world) ? sameWording(prior.text, text) : prior.text === text)) {
    ctx.journal.emit({ category: 'agreement', title: 'Rule reaffirmed at ' + place.name, detail: text, person: sponsor, subject: id, links: [id, placeId, ...threads] }, draft => {
      draft.settlementRules![id].parties = [...new Set([...draft.settlementRules![id].parties, ...terms.people])];
      if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
    });
    return;
  }
  ctx.journal.emit({ category: 'agreement', title: (changed ? 'Rule changed at ' : 'Rule set at ') + place.name, detail: text, person: sponsor, subject: id, links: [id, placeId, ...threads] }, draft => {
    const rule: SettlementRule = prior ? { ...draft.settlementRules![id], kind: terms.rule!.kind, terms: terms.rule, text,
      parties: [...new Set([...prior.parties, ...terms.people])], revisions: [...prior.revisions, { ...when(draft), thread, text }] } : {
      id, kind: terms.rule!.kind, text, terms: terms.rule, parties: [...terms.people], places: [placeId], zone: place.zone, start: st(draft).clock.year, end: null, thread,
      revisions: [{ ...when(draft), thread, text }] };
    draft.settlementRules![id] = rule;
    draft.places![placeId].access = id;
    if (wording) requestCompile(draft, id, sponsor, wording, thread);
    const now = draft.minute;
    const shortage = Object.values(draft.households ?? {}).some(house => house.unmet > 0)
      || draft.places![placeId].history.some(entry => entry.kind === 'denied' && entry.year * seasonsPerYear + entry.season >= now - seasonsPerYear);
    line(draft, placeId, { kind: 'rule', text: (changed || mode === 'change' ? 'Access rule changed' : 'Access rule set') + ': ' + text + (changed && shortage ? ' (after a shortage)' : ''), threads, rule: id });
    if (thread) draft.threads![thread].produced = { ...draft.threads![thread].produced, rule: id };
  });
}

/**
 * E12 (residents): an agreed trade between two households. The sponsor's household gives its `offer` (a share of what it
 * holds of one resource) and receives its `want` (a share of what the other household holds), as both sides agreed.
 */
function householdTrade(ctx: Ctx, sponsor: string, counterparty: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const home = world.people![sponsor].household;
  const portion = (house: string, side: ActionTerms['offer'] | undefined) => side && world.codexResources?.[side.stock]
    ? { stock: side.stock, amount: round2(Math.max(0, world.households![house].stocks[side.stock] ?? 0) * shareFraction[side.share]) } : null;
  const give = portion(home, terms.offer), get = portion(counterparty, terms.want);
  const text = householdName(world, home) + ' gave ' + (give ? give.amount + ' ' + give.stock : 'nothing') + '; ' + householdName(world, counterparty) + ' gave ' + (get ? get.amount + ' ' + get.stock : 'nothing');
  ctx.journal.emit({ category: 'agreement', title: 'Trade: ' + householdName(world, home) + ' and ' + householdName(world, counterparty), detail: text, person: sponsor, subject: counterparty, links: thread ? [thread] : [] }, draft => {
    const from = draft.households![home], to = draft.households![counterparty];
    if (give) { from.stocks[give.stock] = round2((from.stocks[give.stock] ?? 0) - give.amount); to.stocks[give.stock] = round2((to.stocks[give.stock] ?? 0) + give.amount); }
    if (get) { to.stocks[get.stock] = round2((to.stocks[get.stock] ?? 0) - get.amount); from.stocks[get.stock] = round2((from.stocks[get.stock] ?? 0) + get.amount); }
    for (const id of terms.people) if (draft.people?.[id]?.alive) remember(draft.people[id], 'Traded in year ' + st(draft).clock.year + ': ' + text);
  });
}
/**
 * Who moves: the sponsor and the people named who live in their household. From profile v11 (P13) also, wherever they live,
 * the sponsor's partner (when they hold no seat) and the young children (under coming of age) of the sponsor or that partner.
 */
const movingPeople = (world: World, sponsor: string, terms: ActionTerms) => {
  const home = world.people![sponsor].household;
  const partner = world.people![sponsor].agency?.partner ?? null;
  // PLUMBING P13 (profile v11): a couple founds a household together, with their young children, from wherever they live.
  const family = (id: string) => wave9(world) && (id === partner && !world.people![id].seat
    || !isAdult(world, world.people![id]) && world.people![id].parents.some(parent => parent === sponsor || parent === partner));
  return [sponsor, ...terms.people.filter(id => id !== sponsor && world.people?.[id]?.alive && (world.people[id].household === home || family(id)))];
};
/**
 * E6 (residents): what movers take from the household they leave. Their terms decide (`offer`: some / most / all of one
 * resource the old household holds); only silent terms fall back to the Law: their per-head share of `moveFallbackResources`.
 */
export function moverTakings(world: World, from: string, movers: string[], terms: ActionTerms): Record<string, number> {
  const old = world.households![from];
  const offer = terms.offer;
  if (offer) return world.codexResources?.[offer.stock] ? { [offer.stock]: round2(Math.max(0, old.stocks[offer.stock] ?? 0) * shareFraction[offer.share]) } : {};
  const living = old.members.filter(id => world.people?.[id]?.alive).length;
  // LAW E6: silent terms -> a per-head share of the fallback resources.
  return Object.fromEntries(moveFallbackResources.map(id => [id, living ? round2(Math.max(0, old.stocks[id] ?? 0) * Math.min(movers.length, living) / living) : 0]));
}
const carry = (draft: World, from: string, to: string, takings: Record<string, number>) => {
  for (const [id, amount] of Object.entries(takings)) {
    draft.households![from].stocks[id] = round2((draft.households![from].stocks[id] ?? 0) - amount);
    draft.households![to].stocks[id] = round2((draft.households![to].stocks[id] ?? 0) + amount);
  }
};
const describeTakings = (takings: Record<string, number>) => Object.entries(takings).filter(([, amount]) => amount > 0).map(([id, amount]) => amount + ' ' + id).join(', ') || 'nothing';
/** Moving: a household changes zone, people join another household, or someone without a seat starts a household of their own. */
function moveHousehold(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const links = thread ? [thread] : [];
  const from = world.people![sponsor].household;
  const target = terms.rule?.households.find(id => id !== from && world.households?.[id]);
  const movers = movingPeople(world, sponsor, terms);
  const takings = moverTakings(world, from, movers, terms);
  if (target) {
    ctx.journal.emit({ category: 'work', title: movers.map(id => nameOf(world, id)).join(' and ') + ' joined ' + householdName(world, target), detail: describeTerms(world, terms) + '; they brought ' + describeTakings(takings), person: sponsor, links,
      moment: { kind: 'arrival', record: sponsor, people: movers.map(id => ({ id, part: 'newcomer' as const })) } }, draft => {
      for (const id of movers) {
        const old = draft.households![draft.people![id].household];
        old.members = old.members.filter(member => member !== id);
        draft.households![target].members = [...draft.households![target].members, id];
        draft.people![id].household = target;
        remember(draft.people![id], 'Joined ' + draft.households![target].name + ' in year ' + st(draft).clock.year);
        // PLUMBING P13 (profile v11): leaving by one's own move restarts the old household's crowding clock.
        if (old.crowdedSince !== undefined) old.crowdedSince = null;
      }
      carry(draft, from, target, takings);
    });
    for (const id of new Set([from, ...movers.map(mover => world.people![mover].household)])) householdEmptied(ctx, id);
    return;
  }
  const v11 = wave9(world);
  // PLUMBING P13 (profile v11): only the movers from the sponsor's own household decide whether the household moves whole.
  const homeMovers = v11 ? movers.filter(id => world.people![id].household === from) : movers;
  const others = movers.filter(id => !homeMovers.includes(id));
  if (world.people![sponsor].seat || homeMovers.length === world.households![from].members.filter(id => world.people![id]?.alive).length) {
    ctx.journal.emit({ category: 'work', title: householdName(world, from) + ' moved', detail: describeTerms(world, terms) + (others.length ? '; ' + others.map(id => nameOf(world, id)).join(' and ') + ' joined it' : ''), person: sponsor, links }, draft => {
      draft.households![from].zone = terms.zone!;
      for (const id of others) {
        const old = draft.households![draft.people![id].household];
        old.members = old.members.filter(member => member !== id);
        draft.households![from].members = [...draft.households![from].members, id];
        draft.people![id].household = from;
        // PLUMBING P13: leaving by one's own move restarts the old household's crowding clock (the Law's split waits on the residents).
        if (old.crowdedSince !== undefined) old.crowdedSince = null;
      }
    });
    for (const id of new Set(others.map(other => world.people![other].household))) householdEmptied(ctx, id);
    return;
  }
  const house = uniqueId('h-' + sponsor, new Set(Object.keys(world.households ?? {})));
  ctx.journal.emit({ category: 'work', title: nameOf(world, sponsor) + ' started a household', detail: describeTerms(world, terms) + '; they took ' + describeTakings(takings), person: sponsor, subject: house, links,
    moment: { kind: 'arrival', record: sponsor, people: movers.map(id => ({ id, part: 'newcomer' as const })) } }, draft => {
    // E6 (residents): a new household holds every codex resource at zero plus what the movers took; it has no shelter until it builds or is offered one.
    const stocks = Object.fromEntries(Object.keys(draft.codexResources ?? {}).sort().map(id => [id, 0]));
    draft.households![house] = { id: house, name: nameOf(draft, sponsor) + '’s household', members: [...movers], stocks, home: null, zone: terms.zone!, unmet: 0, shortSeasons: 0,
      ...(v11 ? { founded: { year: st(draft).clock.year, by: 'residents' as const, from }, crowdedSince: null } : {}) };
    for (const id of movers) {
      const old = draft.households![draft.people![id].household];
      old.members = old.members.filter(member => member !== id);
      draft.people![id].household = house;
      // PLUMBING P13: leaving by one's own move restarts the old household's crowding clock.
      if (v11 && old.crowdedSince !== undefined) old.crowdedSince = null;
    }
    carry(draft, from, house, takings);
    // P13 (fallback tally, profile v11): a household the residents founded themselves.
    if (v11) countFallback(draft, 'P13', false);
  });
  if (v11) for (const id of new Set(others.map(other => world.people![other].household))) householdEmptied(ctx, id);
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
  // A claim whose place no longer resolves (or never did) settles nothing: the sponsor is told, and no rule is written.
  if (!world.places?.[placeId]) { feedback(ctx, sponsor, 'The claim on ' + placeId + ' names no place that exists.', thread ? [thread] : []); return; }
  // Only living or recorded people name households; an id that no longer resolves (a person gone since the thread opened) is skipped.
  const named = terms.people.filter(id => world.people?.[id]);
  const houses = [...new Set((named.length ? named : [sponsor]).map(id => world.people![id].household))];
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
  // Crash guard: nothing to keep, or nobody to keep it, when an id does not resolve.
  if (!placeOr(world, placeId) || !personOr(world, keeper)) return;
  ctx.journal.emit({ category: 'agreement', title: nameOf(world, keeper) + ' keeps ' + world.places![placeId].name, detail: 'Upkeep responsibility', person: keeper, subject: placeId, links: [placeId, ...(thread ? [thread] : [])] }, draft => {
    const place = draft.places![placeId];
    const year = st(draft).clock.year;
    place.maintainers = [...place.maintainers.map(item => item.to === null ? { ...item, to: year } : item),
      { by: { kind: 'household' as const, id: draft.people![keeper].household }, agreement: thread, from: year, to: null, person: keeper }];
    line(draft, placeId, { kind: 'maintained', text: 'Upkeep taken on by ' + nameOf(draft, keeper), threads: thread ? [thread] : [] });
  });
}
/**
 * Naming an heir, handing a seat over, refusing to be heir, taking a vacant seat, or creating a new seat. Returns false
 * for other roles. A9 (residents): the terms' `heir` and `seat` fields say what the role is about; only terms that
 * predate the fields fall back to the role's words (legacyRoleWords, transitional).
 */
function seatRole(ctx: Ctx, sponsor: string, terms: ActionTerms, thread: string | null) {
  const world = w(ctx);
  const explicit = terms.heir !== undefined || terms.seat !== undefined;
  const role = terms.object.toLowerCase();
  const mentioned = explicit ? terms.seat ?? undefined : legacyRoleWords.seatId.exec(role)?.[0];
  const heirWords = explicit ? !!terms.heir : legacyRoleWords.heir.test(role);
  const seatWords = explicit ? !!terms.seat : legacyRoleWords.seat.test(role);
  if (!heirWords && !seatWords) return false;
  const named: SeatId | undefined = mentioned && st(world).seats[mentioned] ? mentioned : undefined;
  const own = world.people![sponsor].seat;
  const other = (explicit && terms.heir && world.people?.[terms.heir]?.alive ? terms.heir : undefined) ?? terms.people.find(id => id !== sponsor && world.people?.[id]?.alive);
  if (terms.verb === 'refuse_role') {
    const seats = seatOrder(world).filter(seat => st(world).seats[seat].heir === sponsor && (!named || seat === named));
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
    const taker = own ? other : sponsor;
    // G1, K5, K6 (residents): a seat that does not exist yet is created once the action was agreed under the constitution's
    // `seats` scope (or `petition`, for a household with no voice). The thread's decision already applied the threshold
    // (day 0: every seat holder; a petition: a majority of them). Cap: seatCap (plumbing).
    if (explicit && mentioned && !named) {
      const problem = Object.keys(st(world).seats).length >= seatCap ? 'The settlement already has ' + seatCap + ' seats.'
        : !taker || world.people![taker].seat ? 'Name who takes the new seat (someone without one).' : null;
      if (problem) { feedback(ctx, sponsor, problem, thread ? [thread] : []); return true; }
      const seat = st(world).seats[mentioned] ? nextSeatId(world) : mentioned;
      ctx.journal.emit({ category: 'agreement', title: 'New seat ' + seat, detail: describeTerms(world, terms), person: sponsor, subject: seat, links: thread ? [thread] : [] }, draft => {
        st(draft).seats[seat] = { id: seat, holder: null, heir: null, handover: null, history: [] };
      });
      succeed(ctx, seat, taker!, 'chosen by the residents', thread);
      return true;
    }
    const seat = named && !st(world).seats[named].holder ? named : seatOrder(world).find(item => !st(world).seats[item].holder);
    if (!seat || !taker || world.people![taker].seat) { feedback(ctx, sponsor, 'There is no vacant seat to take (or the person already holds one).', thread ? [thread] : []); return true; }
    succeed(ctx, seat, taker, 'chosen by the residents', thread);
    return true;
  }
  return false;
}
export function nameHeir(ctx: Ctx, seat: SeatId, heir: string, thread: string | null) {
  const world = w(ctx);
  // PLUMBING G10 (crash guard): a seat that does not exist has no heir to name.
  if (!st(world).seats[seat]) return;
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
  // PLUMBING G10 (crash guard): a seat passes only to someone who resolves, and only a seat that exists.
  if (!personOr(world, heir) || !st(world).seats[seat]) return;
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
    // G3 (Law fallback, counted): a successor the engine-default succession rule picked, versus one the residents chose.
    countFallback(draft, 'G3', reason === successionDefaultReason);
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
      next.memory.handover = { from: outgoing!, seat, year, message: handover?.message ?? '', promises: [...(handover?.promises ?? []), ...(out.memory.promises ?? []).filter(item => item.kept === null).map(item => item.text)].slice(0, handoverPromiseCap),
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