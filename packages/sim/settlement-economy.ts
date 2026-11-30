import type { World } from '../contracts/index.ts';
import type { CallResult, Household, Place, Stock, Stocks, WorldRuling, WorldTurn } from '../contracts/settlement.ts';
import {
  clamp, householdName, line, ownersHouseholds, placeOwnerVoices, remember, round2, seasonName, seatHolderOf, st, w, wake, when, zeros,
} from './settlement-core.ts';
import type { Ctx } from './settlement-core.ts';
import {
  destroyBelowCondition, eventsPerTurn, maxBatchSeasons, seasonsPerYear, shareFraction, trustLimit, trustStep,
} from './settlement-laws.ts';
import { newPerson, yearEnd } from './settlement-people.ts';
import { businessItems, callable, governBusiness, recordPacing, reopen, standingAccepts, staleThreads } from './settlement-threads.ts';
import { adjustOdds, capacityFactor, damageChance, effectAmount, outcomeOf, roll, validateRuling } from './settlement-world.ts';
import { narrationDue, recordNarration, worldTurnDue } from './settlement.ts';

// Stream A (codex and economy): world rulings and what they cost, finished projects, world turns and events,
// deposits and withdrawals under the access rules, and the season itself (production, upkeep, wear). Today the
// economy is a fixed table (six stocks, forage, harvest, timber regrowth); Stream A replaces the rows tagged
// `HARDCODED ... -> world` with the world-written codex.

// HARDCODED E2 -> world: forage per member per season (spring to winter), never depleting.
const forage = [.8, 1.3, 1.5, .4];
// HARDCODED E5 -> world: food a household can keep before it spoils (two seasons per member plus a little); surplus goes to stores it owns.
/** Food a household can keep before it spoils: two seasons per member plus a little. Surplus goes to stores it owns. */
export const keepLimit = (members: number) => members * 2 + 2;
// HARDCODED E3 -> world: field harvest multipliers by season.
const harvest = [.5, 1, 2, 0];
// HARDCODED E6 -> world (scenario setting): every founding household's starting stocks.
export const defaultStocks: Stocks = { food: 8, timber: 6, stone: 2, reeds: 3, clay: 2, tools: 1 };

function applyRuling(ctx: Ctx, projectId: string, ruling: WorldRuling, source: 'provider' | 'scripted' | 'template') {
  const world = w(ctx);
  const project = world.settlementProjects![projectId];
  const people = project.people.map(id => world.people![id]).filter(Boolean);
  const place = project.place ? world.places![project.place] : undefined;
  const odds = adjustOdds(ruling, people, project.terms, place);
  const links = [projectId, ...(project.place ? [project.place] : []), ...(project.thread ? [project.thread] : [])];
  if (!ruling.feasible) {
    ctx.journal.emit({ category: 'ruling', title: 'Ruled infeasible: ' + project.object, detail: ruling.reason, person: project.sponsor, subject: projectId, links }, draft => {
      const record = draft.settlementProjects![projectId];
      record.status = 'infeasible';
      record.ruling = { source, ruling, adjusted: odds };
      if (record.place && draft.places![record.place].status === 'planned') {
        draft.places![record.place].status = 'abandoned';
        line(draft, record.place, { kind: 'failed', text: 'Ruled infeasible: ' + ruling.reason, threads: record.thread ? [record.thread] : [], project: projectId });
      }
      for (const id of record.people) wake(draft, id, 'The world ruled "' + record.object + '" infeasible: ' + ruling.reason, projectId, null, 'infeasible');
    });
    return;
  }
  // HARDCODED E10 -> world: a ruling's cost is paid from the builders' households (offer first); rulings are one-off, not per-kind codex entries.
  // Pay the cost from the participating households, offered stock first.
  const houses = [...new Set(people.map(person => person.household))];
  const available = (stock: Stock) => houses.reduce((sum, house) => {
    const own = world.households![house].stocks[stock];
    const offer = project.terms.offer;
    const sponsorHouse = world.people![project.sponsor].household;
    return sum + (offer && offer.stock === stock && house === sponsorHouse ? Math.floor(own * shareFraction[offer.share]) : own);
  }, 0);
  const short = ruling.cost.stocks.filter(item => available(item.stock) < item.amount);
  if (short.length) {
    ctx.journal.emit({ category: 'ruling', title: 'Stalled for want of ' + short.map(item => item.stock).join(', '), detail: project.object + ' needs ' + ruling.cost.stocks.map(item => item.amount + ' ' + item.stock).join(', ') + '.', person: project.sponsor, subject: projectId, links }, draft => {
      const record = draft.settlementProjects![projectId];
      record.status = 'stalled';
      record.ruling = { source, ruling, adjusted: odds };
      for (const id of record.people) wake(draft, id, 'Not enough ' + short.map(item => item.stock).join(' and ') + ' for "' + record.object + '".', projectId, null, 'stalled');
    });
    return;
  }
  ctx.journal.emit({ category: 'ruling', title: 'World ruling: ' + project.object, detail: ruling.seasons + ' seasons, ' + (ruling.cost.stocks.map(item => item.amount + ' ' + item.stock).join(', ') || 'no stock') + ', ' + ruling.cost.labor + ' labor; ' +
    odds.success + '% success, ' + odds.partial + '% partial, ' + odds.failure + '% failure (' + source + ')', person: project.sponsor, subject: projectId, links }, draft => {
    const record = draft.settlementProjects![projectId];
    for (const cost of ruling.cost.stocks) {
      let due = cost.amount;
      for (const house of houses) {
        const stock = draft.households![house].stocks;
        const take = Math.min(due, stock[cost.stock]);
        stock[cost.stock] = round2(stock[cost.stock] - take);
        due -= take;
      }
    }
    record.status = 'building';
    record.ruling = { source, ruling, adjusted: odds };
    record.remaining = ruling.seasons;
    record.started = when(draft);
    if (record.place) {
      const target = draft.places![record.place];
      if (target.status === 'planned') { target.status = 'building'; target.archetype = ruling.archetype; }
      line(draft, record.place, { kind: 'planned', text: 'World ruling: ' + ruling.seasons + ' seasons, ' + (ruling.cost.stocks.map(item => item.amount + ' ' + item.stock).join(', ') || 'no stock') +
        '; ' + odds.success + '% success, ' + odds.partial + '% partial, ' + odds.failure + '% failure', threads: record.thread ? [record.thread] : [], project: projectId, odds });
    }
  });
}
function resolveRulings(ctx: Ctx) {
  for (const project of Object.values(w(ctx).settlementProjects ?? {})) {
    if (project.status !== 'awaiting_ruling') continue;
    // HARDCODED E15 -> world: one cached ruling (keyed by keyword class) governs every later object of that class, same cost, odds and effects.
    const template = w(ctx).rulingTemplates?.[project.key];
    if (template) {
      ctx.journal.emit({ category: 'ruling', title: 'Ruling from cached template', detail: project.key, subject: project.id, links: [project.id] }, draft => {
        draft.rulingTemplates![project.key].uses++;
        st(draft).counters.rulingsFromTemplate++;
      });
      applyRuling(ctx, project.id, template.ruling, 'template');
      continue;
    }
    const result = Object.entries(ctx.input.rulings).find(([key]) => key === project.key)?.[1];
    if (!result?.value) {
      if (result) ctx.journal.emit({ category: 'failure', title: 'No ruling for ' + project.object, detail: result.error ?? 'The world agent did not answer.', subject: project.id }, () => undefined);
      continue;
    }
    const problems = validateRuling(w(ctx), result.value);
    if (problems.length) {
      ctx.journal.emit({ category: 'failure', title: 'Ruling rejected by the physical-effects validator', detail: problems.join(' '), subject: project.id, links: [project.id] }, draft => {
        const record = draft.settlementProjects![project.id];
        record.rejections++;
        st(draft).counters.rejectedRulings++;
        if (record.rejections >= 2) {
          record.status = 'stalled';
          wake(draft, record.sponsor, 'The world could not rule on "' + record.object + '". Try a different version.', record.id, null, 'ruling');
        }
      });
      continue;
    }
    const ruling = result.value;
    ctx.journal.emit({ category: 'ruling', title: 'Ruling cached as a template', detail: project.key, subject: project.id, links: [project.id] }, draft => {
      st(draft).counters.rulingsRequested++;
      draft.rulingTemplates![project.key] = { key: project.key, ruling, source: result.source, year: st(draft).clock.year, uses: 0 };
    });
    applyRuling(ctx, project.id, ruling, result.source);
  }
}
function finishProject(ctx: Ctx, projectId: string) {
  const world = w(ctx);
  const project = world.settlementProjects![projectId];
  const { ruling, adjusted } = project.ruling!;
  const value = roll(world.seed, projectId);
  const outcome = project.forced ?? outcomeOf(adjusted, value);
  const links = [projectId, ...(project.place ? [project.place] : []), ...(project.thread ? [project.thread] : [])];
  const scale = outcome === 'success' ? 1 : outcome === 'partial' ? .6 : 0;
  const momentKind = project.verb === 'repair' ? 'repair' as const : outcome === 'failure' && project.verb === 'build' ? 'abandon' as const : 'build' as const;
  ctx.journal.emit({ category: 'work', title: (outcome === 'success' ? 'Completed: ' : outcome === 'partial' ? 'Partly completed: ' : 'Failed: ') + project.object,
    detail: adjusted.success + '% success, rolled ' + outcome + ' (' + value + ')' + (project.forced ? ', fixed by a fork' : ''), person: project.sponsor, subject: projectId, links,
    snapshot: { kind: 'build', year: st(world).clock.year, practice: projectId },
    moment: { kind: momentKind, record: projectId, people: project.people.map(id => ({ id, part: 'builder' as const })) } }, draft => {
    const record = draft.settlementProjects![projectId];
    record.status = outcome === 'success' ? 'succeeded' : outcome === 'partial' ? 'partial' : 'failed';
    record.roll = value;
    record.outcome = outcome;
    record.finished = when(draft);
    const offer = record.terms.offer;
    const sponsorHouse = draft.people![record.sponsor].household;
    if (record.place) {
      const place = draft.places![record.place];
      const threads = record.thread ? [record.thread] : [];
      const odds = adjusted;
      if (outcome === 'failure') {
        if (record.verb === 'build') place.status = 'abandoned';
        line(draft, record.place, { kind: 'failed', text: record.verb + ' failed: ' + odds.success + '% success, rolled failure', threads, project: projectId, odds, rolled: outcome, roll: value });
      } else {
        const factor = offer ? capacityFactor[offer.share] : 1;
        if (record.verb === 'build' || record.verb === 'repurpose') {
          place.capacity = Math.round(ruling.capacity * factor * scale);
          place.condition = outcome === 'success' ? 1 : .6;
          place.archetype = ruling.archetype;
          place.status = record.verb === 'repurpose' ? 'repurposed' : 'in_use';
          if (record.verb === 'repurpose') { place.purpose = record.object; place.status = 'in_use'; }
          place.built ??= st(draft).clock.year;
          if (!place.maintainers.some(item => item.to === null)) {
            const houses = [...new Set(record.people.map(id => draft.people![id].household))];
            // HARDCODED O2 -> residents: the maintainer is the non-sponsor household, its builder the keeper (Stream C: an explicit keeper field in the terms).
            const maintainer = houses.includes(sponsorHouse) && houses.length > 1 ? houses.filter(house => house !== sponsorHouse) : houses;
            // The keeper is the builder from the maintaining household: their death lets upkeep lapse until someone takes it on.
            place.maintainers = [...place.maintainers, ...maintainer.slice(0, 1).map(house => ({ by: { kind: 'household' as const, id: house }, agreement: record.thread, from: st(draft).clock.year, to: null,
              person: record.people.find(id => draft.people![id]?.household === house) ?? null }))];
          }
        } else if (record.verb === 'repair') {
          // HARDCODED E9 -> world: a repair restores +60% (success) or +30% (partial) condition.
          place.condition = clamp(place.condition + (outcome === 'success' ? .6 : .3), 0, 1);
          if (place.status === 'damaged' && place.condition >= .4) place.status = 'in_use';
        }
        // HARDCODED E10 -> world: only capacity, condition, yield, storage and stock effects do anything; non-food yields are ignored by the season.
        for (const effect of ruling.effects) {
          const amount = effectAmount(effect) * scale * (effect.kind === 'capacity' || effect.kind === 'storage' || effect.kind === 'yield' ? factor : 1);
          if (effect.kind === 'capacity') place.capacity = Math.round(amount);
          if (effect.kind === 'condition') place.condition = clamp(place.condition + amount / 100, 0, 1);
          if (effect.kind === 'yield' && effect.stock) place.yield = { ...place.yield, [effect.stock]: round2(amount) };
          if (effect.kind === 'storage' && effect.stock) { place.holdings = { [effect.stock]: place.holdings[effect.stock as Stock] ?? 0, ...place.holdings }; place.capacity = Math.round(amount); }
          if (effect.kind === 'stock' && effect.stock) draft.households![sponsorHouse].stocks[effect.stock as Stock] = round2(draft.households![sponsorHouse].stocks[effect.stock as Stock] + amount);
        }
        // HARDCODED E11 -> world|residents: a store holds food by default and its owners' surplus is deposited automatically.
        if (place.archetype === 'store' && !Object.keys(place.holdings).length) place.holdings = { food: 0 };
        if (place.archetype === 'store' && place.status === 'in_use') for (const house of ownersHouseholds(place)) {
          const record = draft.households![house];
          depositSurplus(draft, record, [place.id], record.members.filter(id => draft.people![id]?.alive).length);
        }
        // HARDCODED E13 -> world: a field with no yield effect yields capacity / 2 food.
        if (place.archetype === 'field' && !Object.keys(place.yield).length) place.yield = { food: round2(Math.max(1, place.capacity / 2)) };
        const kind = record.verb === 'repair' ? 'repaired' as const : outcome === 'success' ? 'built' as const : 'partial' as const;
        line(draft, record.place, { kind, text: (record.verb === 'repair' ? 'Repaired' : 'Built') + ' by ' + record.people.map(id => draft.people![id].name).join(' and ') + ': ' + odds.success + '% success, rolled ' + outcome, threads, project: projectId, odds, rolled: outcome, roll: value });
      }
    // HARDCODED E12 -> residents|world: explore, trade and other placeless verbs are one-off stock effects for the sponsor, with no counterparty.
    } else if (outcome !== 'failure') {
      for (const effect of ruling.effects) if (effect.kind === 'stock' && effect.stock) {
        draft.households![sponsorHouse].stocks[effect.stock as Stock] = round2(draft.households![sponsorHouse].stocks[effect.stock as Stock] + effectAmount(effect) * scale);
      }
    }
    for (const id of record.people) {
      wake(draft, id, (outcome === 'failure' ? 'Failed: ' : 'Finished: ') + record.object + ' (' + outcome + ').', projectId, null, outcome === 'failure' ? 'failure' : 'completion');
      remember(draft.people![id], record.object + ': ' + outcome + ' in year ' + st(draft).clock.year);
    }
  });
}

function worldTurn(ctx: Ctx, result: CallResult<WorldTurn> | undefined) {
  ctx.journal.emit({ category: 'world', title: 'World turn', detail: result?.value?.note || result?.error || 'The world agent considered hazards and opportunities.' }, draft => {
    st(draft).lastWorldTurn = st(draft).clock.year;
    st(draft).counters.worldTurns++;
  });
  if (!result?.value) return;
  const s = st(w(ctx));
  let allowed = eventsPerTurn(s.settings.hazard);
  for (const event of result.value.events) {
    if (allowed <= 0 || st(w(ctx)).events.used >= st(w(ctx)).events.budget) {
      ctx.journal.emit({ category: 'world', title: 'Event declined: ' + event.kind, detail: 'Over the per-turn or per-run event budget.' }, () => undefined);
      continue;
    }
    if (event.zone && !s.zones[event.zone]) { ctx.journal.emit({ category: 'world', title: 'Event declined: ' + event.kind, detail: 'Unknown zone.' }, () => undefined); continue; }
    allowed--;
    applyEvent(ctx, event);
  }
}
function applyEvent(ctx: Ctx, event: WorldTurn['events'][number]) {
  const world = w(ctx);
  const id = 'event:' + st(world).clock.year + ':' + st(world).clock.season + ':' + (st(world).events.used + 1);
  // HARDCODED W1 -> world: eight fixed event kinds (Stream A: open-ended events with EventEffects bounded by severity caps).
  const hazard = ['flood', 'blight', 'fire', 'drought', 'storm'].includes(event.kind);
  const candidates = Object.values(world.places ?? {}).filter(place => ['in_use', 'damaged', 'building'].includes(place.status) &&
    (event.zone ? place.zone === event.zone || (event.kind === 'flood' && place.exposure >= 2 && world.settlement!.zones[event.zone].exposure >= 2) : true));
  const results = hazard && ['flood', 'storm', 'fire'].includes(event.kind) ? candidates.map(place => {
    const chance = damageChance(event.kind, event.severity, place);
    const value = roll(world.seed, id + ':' + place.id);
    return { place: place.id, chance, roll: value, result: value < chance ? (place.condition < destroyBelowCondition ? 'destroyed' as const : 'damaged' as const) : 'survived' as const };
  }) : [];
  const affectedPeople = new Set<string>();
  const momentKind = event.kind === 'flood' ? 'flood' as const : event.kind === 'newcomers' ? 'arrival' as const : hazard && results.some(item => item.result !== 'survived') ? 'damage' as const : null;
  ctx.journal.emit({ category: 'world', title: event.kind.replace('_', ' ') + (event.zone ? ' on the ' + world.settlement!.zones[event.zone].name.toLowerCase() : ''), detail: event.text, subject: id, links: [id, ...results.map(item => item.place)],
    ...(momentKind ? { moment: { kind: momentKind, record: id } } : {}) }, draft => {
    const s = st(draft);
    s.events.used++;
    for (const item of results) {
      const place = draft.places![item.place];
      const owners = ownersHouseholds(place);
      for (const house of owners) for (const member of draft.households![house]?.members ?? []) affectedPeople.add(member);
      if (item.result === 'survived') {
        line(draft, item.place, { kind: 'survived', text: 'Survived the ' + event.kind + ' (' + item.chance + '% damage chance, rolled ' + item.roll + ')', threads: [], event: id });
        continue;
      }
      // HARDCODED W4 -> world: damage takes 0.2 + 0.15 x severity condition and halves holdings (per-kind vulnerability from the codex; the destroy threshold is a law).
      place.condition = round2(clamp(place.condition - (item.result === 'destroyed' ? 1 : .2 + .15 * event.severity), 0, 1));
      place.status = item.result === 'destroyed' ? 'abandoned' : 'damaged';
      for (const stock of Object.keys(place.holdings) as Stock[]) place.holdings[stock] = round2((place.holdings[stock] ?? 0) * (item.result === 'destroyed' ? 0 : .5));
      line(draft, item.place, { kind: 'damaged', text: (item.result === 'destroyed' ? 'Destroyed' : 'Damaged') + ' by the ' + event.kind + ' (' + item.chance + '% damage chance, rolled ' + item.roll + ')', threads: [], event: id });
      for (const voice of placeOwnerVoices(draft, place)) wake(draft, voice, place.name + ' was ' + item.result + ' by the ' + event.kind + '.', item.place, id, 'damage');
      // A flooded field takes part of the harvest kept beside it: all of it if the field is destroyed,
      // otherwise a third per point of severity (1 to 3). Split evenly across owner households.
      // HARDCODED W3 -> world: a flooded field carries off its owners' household food.
      if (event.kind === 'flood' && place.archetype === 'field') {
        const share = item.result === 'destroyed' ? 1 : clamp(event.severity / 3, 0, 1);
        for (const house of ownersHouseholds(place)) {
          const home = draft.households![house];
          if (home) home.stocks.food = round2(home.stocks.food * (1 - share));
        }
      }
    }
    // HARDCODED W2 -> world: blight x0.3 for 2 seasons, drought x0.5 for 4, flood x0 for 1, rich seam +2 stone x severity to all, trader +1 tool to all.
    if (event.kind === 'flood') s.modifiers = [...s.modifiers, { kind: 'flood', zone: event.zone, factor: 0, until: s.counters.seasons + 1, event: id }];
    if (event.kind === 'blight') s.modifiers = [...s.modifiers, { kind: 'blight', zone: event.zone, factor: .3, until: s.counters.seasons + 2, event: id }];
    if (event.kind === 'drought') s.modifiers = [...s.modifiers, { kind: 'drought', zone: event.zone, factor: .5, until: s.counters.seasons + 4, event: id }];
    if (event.kind === 'rich_seam') for (const house of Object.values(draft.households!)) house.stocks.stone += 2 * event.severity;
    if (event.kind === 'trader') for (const house of Object.values(draft.households!)) house.stocks.tools += 1;
    // HARDCODED W6 -> world|residents: 2 + severity newcomers aged 20/25/30, 4 food, least-exposed zone, never a seat; named 'Newcomer N' (P7).
    if (event.kind === 'newcomers') {
      const house = 'h-newcomers-' + (Object.keys(draft.households!).length + 1);
      const members: string[] = [];
      for (let index = 0; index < 2 + event.severity; index++) {
        const person = house + '-' + (index + 1);
        draft.people![person] = newPerson(person, 'Newcomer ' + (index + 1), s.clock.year - 20 - index * 5, house, null);
        affectedPeople.add(person);
        members.push(person);
      }
      const zone = event.zone && s.zones[event.zone] ? event.zone : Object.values(s.zones).sort((a, b) => a.exposure - b.exposure || b.slots - a.slots)[0].id;
      draft.households![house] = { id: house, name: 'Newcomer household', members, stocks: { ...zeros(), food: 4 }, home: null, zone, unmet: 0, shortSeasons: 0 };
    }
    draft.settlementEvents![id] = { id, kind: event.kind, zone: event.zone, severity: event.severity, text: event.text, ...when(draft), places: results, people: [] };
  });
  ctx.journal.emit({ category: 'world', title: 'Event effects recorded', detail: results.map(item => item.place + ': ' + item.result).join(', ') || 'No place was exposed.', subject: id }, draft => {
    draft.settlementEvents![id].people = [...affectedPeople];
  });
}
function modifierFor(world: World, kind: string, zone: string) {
  return st(world).modifiers.filter(item => item.kind === kind && (item.zone === null || item.zone === zone) && item.until > st(world).counters.seasons)
    .reduce((factor, item) => factor * item.factor, 1);
}
// HARDCODED E11 -> residents: surplus food beyond the keep limit goes into stores the household owns, else spoils.
function depositSurplus(draft: World, house: Household, stores: string[], members: number) {
  for (const id of stores) {
    const place = draft.places![id];
    if (!ownersHouseholds(place).includes(house.id) || !['in_use', 'damaged'].includes(place.status)) continue;
    const surplus = house.stocks.food - keepLimit(members);
    const room = place.capacity - (place.holdings.food ?? 0);
    const moved = round2(Math.max(0, Math.min(surplus, room)));
    if (moved > 0) { place.holdings.food = round2((place.holdings.food ?? 0) + moved); house.stocks.food = round2(house.stocks.food - moved); }
  }
  if (house.stocks.food > keepLimit(members)) house.stocks.food = keepLimit(members);
}
// HARDCODED O4, O7 -> residents (+ Stream C compiler): owners withdraw without limit; a rule can only say 'household X may take some/most/all of one store each season'.
function canAccess(world: World, place: Place, house: string, need: number) {
  if (ownersHouseholds(place).includes(house)) return { allowed: true, limit: Infinity };
  const rule = place.access ? world.settlementRules?.[place.access] : undefined;
  if (!rule?.terms || rule.end !== null) return { allowed: false, limit: 0 };
  const terms = rule.terms;
  const included = terms.who === 'everyone' || (terms.who === 'named' && terms.households.includes(house));
  if (!included) return { allowed: false, limit: 0 };
  return { allowed: true, limit: Math.max(0, Math.floor((place.holdings.food ?? 0) * shareFraction[terms.share] * 100) / 100), need };
}
/** One season of routine life: production, consumption, deposits, withdrawals under the rules, building, wear and upkeep. */
function advanceSeason(ctx: Ctx) {
  const world = w(ctx);
  const { year, season } = st(world).clock;
  const stores = Object.values(world.places ?? {}).filter(place => place.archetype === 'store' && ['in_use', 'damaged'].includes(place.status));
  const denials: { place: string; house: string; amount: number }[] = [];
  const shortages: string[] = [];
  const brokenPromises: { place: string; house: string; thread: string }[] = [];
  const worn: string[] = [];
  ctx.journal.emit({ category: 'world', title: 'Season: ' + seasonName(season) + ' of year ' + year, detail: 'Routine work, harvest, upkeep and withdrawals under the agreed rules.' }, draft => {
    const s = st(draft);
    for (const house of Object.values(draft.households!)) {
      const members = house.members.filter(id => draft.people![id]?.alive).length;
      const floodHome = modifierFor(draft, 'flood', house.zone);
      // HARDCODED W3 -> world: a flood at home cuts foraging to x0.7.
      let food = members * forage[season] * (floodHome === 0 ? .7 : 1) * modifierFor(draft, 'drought', house.zone);
      for (const place of Object.values(draft.places!)) {
        if (place.archetype !== 'field' || !['in_use', 'damaged'].includes(place.status) || !ownersHouseholds(place).includes(house.id)) continue;
        const yieldFood = (place.yield.food ?? 0) * harvest[season] * place.condition * (place.status === 'damaged' ? .3 : 1) *
          modifierFor(draft, 'flood', place.zone) * modifierFor(draft, 'blight', place.zone) * modifierFor(draft, 'drought', place.zone);
        // HARDCODED O6 -> residents: field output is split evenly among owner households (Stream C: shares from the build terms).
        food += yieldFood / ownersHouseholds(place).length;
      }
      house.stocks.food = round2(house.stocks.food + food - members);
      // HARDCODED E4 -> world: timber +1 per household a year; nothing else regrows.
      if (season === 3) house.stocks.timber = round2(house.stocks.timber + 1);
      // Food beyond what a household can keep goes into stores it owns, or spoils.
      depositSurplus(draft, house, stores.map(store => store.id), members);
      // LAW O5 (pending, Stream C): shortage withdrawals go in household order; the law is a seeded rotation.
      // Shortage: draw on stores under the agreed rules, first come first served (seat order).
      if (house.stocks.food < 0) {
        for (const store of stores) {
          if (house.stocks.food >= 0) break;
          const place = draft.places![store.id];
          const held = place.holdings.food ?? 0;
          if (held <= 0) continue;
          const need = -house.stocks.food;
          const access = canAccess(draft, place, house.id, need);
          const take = round2(Math.min(need, held, access.limit));
          if (take > 0) { place.holdings.food = round2(held - take); house.stocks.food = round2(house.stocks.food + take); }
          if (need - take > 0.001 && held - take > 0.001) denials.push({ place: place.id, house: house.id, amount: round2(need - take) });
        }
      }
      const wasShort = house.unmet > 0;
      house.unmet = house.stocks.food < 0 ? round2(-house.stocks.food) : 0;
      if (house.unmet > 0) { if (!wasShort) shortages.push(house.id); house.stocks.food = 0; house.shortSeasons = (house.shortSeasons ?? 0) + 1; }
    }
    // Building, wear and upkeep.
    for (const project of Object.values(draft.settlementProjects!)) if (project.status === 'building') project.remaining--;
    for (const place of Object.values(draft.places!)) {
      if (!['in_use', 'damaged'].includes(place.status)) continue;
      const maintainer = place.maintainers.find(item => item.to === null);
      // HARDCODED E8 -> world: wear = 1% + 0.4% x exposure per season, for every kind.
      const wear = .01 + .004 * place.exposure;
      let mended = 0;
      // HARDCODED E7 -> world|residents: upkeep is 1 timber a year for any place, paid automatically by the maintainer (mends 8%).
      if (maintainer && season === 3) {
        const house = draft.households![maintainer.by.id];
        if (house && house.stocks.timber >= 1 && house.members.some(id => draft.people![id]?.alive)) { house.stocks.timber = round2(house.stocks.timber - 1); mended = .08; }
        else if (!place.history.some(item => item.kind === 'lapsed' && item.year === year)) {
          line(draft, place.id, { kind: 'lapsed', text: 'Upkeep lapsed: ' + (house?.name ?? 'the maintainer') + ' had no timber to spare', threads: maintainer.agreement ? [maintainer.agreement] : [] });
          // HARDCODED O3 -> residents: an upkeep shortfall automatically becomes a broken promise with -1 trust.
          if (maintainer.agreement && !ownersHouseholds(place).every(owner => owner === maintainer.by.id)) brokenPromises.push({ place: place.id, house: maintainer.by.id, thread: maintainer.agreement });
        }
      }
      place.condition = round2(clamp(place.condition - wear + mended, 0, 1));
      if (place.condition < .4 && place.status === 'in_use') {
        place.status = 'damaged';
        line(draft, place.id, { kind: 'damaged', text: 'Worn down to ' + Math.round(place.condition * 100) + '% condition', threads: [] });
        worn.push(place.id);
      }
    }
    s.modifiers = s.modifiers.filter(item => item.until > s.counters.seasons + 1);
  });
  for (const project of Object.values(w(ctx).settlementProjects ?? {})) if (project.status === 'building' && project.remaining <= 0) finishProject(ctx, project.id);
  for (const id of worn) ctx.journal.emit({ category: 'world', title: w(ctx).places![id].name + ' is worn down', detail: 'Condition ' + Math.round(w(ctx).places![id].condition * 100) + '%.', subject: id, links: [id],
    moment: { kind: 'damage', record: id } }, draft => {
    for (const voice of placeOwnerVoices(draft, draft.places![id])) wake(draft, voice, draft.places![id].name + ' has worn down to ' + Math.round(draft.places![id].condition * 100) + '% condition.', id, null, 'damage');
  });
  for (const broken of brokenPromises) {
    const place = w(ctx).places![broken.place];
    const keeper = seatHolderOf(w(ctx), broken.house);
    ctx.journal.emit({ category: 'failure', title: 'Broken promise: upkeep of ' + place.name, detail: householdName(w(ctx), broken.house) + ' did not keep up the place as agreed.', subject: broken.place, links: [broken.place, broken.thread] }, draft => {
      for (const voice of placeOwnerVoices(draft, draft.places![broken.place])) {
        wake(draft, voice, householdName(draft, broken.house) + ' broke its promise to keep up ' + place.name + '.', broken.place, broken.thread, 'broken_promise');
        if (keeper && voice !== keeper) draft.people![voice].memory.relationships[keeper] = clamp((draft.people![voice].memory.relationships[keeper] ?? 0) - trustStep, -trustLimit, trustLimit);
      }
      if (keeper) {
        const memory = draft.people![keeper].memory;
        memory.promises = (memory.promises ?? []).map(item => item.thread === broken.thread && item.kept === null ? { ...item, kept: false } : item);
        wake(draft, keeper, 'Your household could not keep up ' + place.name + ' as it promised.', broken.place, broken.thread, 'broken_promise');
      }
    });
  }
  for (const denial of denials) {
    const place = w(ctx).places![denial.place], house = w(ctx).households![denial.house];
    const parked = Object.values(w(ctx).threads ?? {}).filter(thread => thread.status === 'parked' && thread.reopen.some(item => item.kind === 'withdrawal_denied' && item.place === denial.place)).map(thread => thread.id);
    const event = ctx.journal.emit({ category: 'failure', title: 'Withdrawal denied at ' + place.name, detail: house.name + ' needed ' + denial.amount + ' more food than the rule allows.', subject: denial.place, links: [denial.place, ...parked] }, draft => {
      line(draft, denial.place, { kind: 'denied', text: 'Withdrawal denied: ' + house.name + ' was short ' + denial.amount + ' food' + (parked.length ? '; the open matter reopens' : ''), threads: parked });
      wake(draft, seatHolderOf(draft, denial.house), 'Your household was denied ' + denial.amount + ' food at ' + place.name + '.', denial.place, null, 'denied');
      for (const voice of placeOwnerVoices(draft, draft.places![denial.place])) wake(draft, voice, house.name + ' was denied a withdrawal at ' + place.name + '.', denial.place, null, 'denied');
    });
    for (const thread of Object.values(w(ctx).threads ?? {})) {
      if (thread.status === 'parked' && thread.reopen.some(item => item.kind === 'withdrawal_denied' && item.place === denial.place)) reopen(ctx, thread.id, 'A withdrawal was denied at ' + place.name + '.', event.id);
    }
  }
  for (const house of shortages) {
    const event = ctx.journal.emit({ category: 'failure', title: 'Shortage: ' + householdName(w(ctx), house), detail: 'Short ' + w(ctx).households![house].unmet + ' food this season.', subject: house }, draft => {
      wake(draft, seatHolderOf(draft, house), 'Your household went short of food this season.', house, null, 'shortage');
    });
    for (const thread of Object.values(w(ctx).threads ?? {})) {
      if (thread.status === 'parked' && thread.reopen.some(item => item.kind === 'shortage' && item.household === house) && !thread.reopen.some(item => item.kind === 'withdrawal_denied')) reopen(ctx, thread.id, householdName(w(ctx), house) + ' went short.', event.id);
    }
  }
  for (const thread of Object.values(w(ctx).threads ?? {})) {
    if (thread.status !== 'parked') continue;
    const damaged = thread.reopen.find(item => item.kind === 'damage' && w(ctx).places?.[item.place]?.status === 'damaged' &&
      w(ctx).places![item.place].history.at(-1)?.kind === 'damaged' && w(ctx).places![item.place].history.at(-1)?.year === year && w(ctx).places![item.place].history.at(-1)?.season === season);
    if (damaged) reopen(ctx, thread.id, 'A place this matter concerns was damaged.', null);
  }
  ctx.journal.emit({ category: 'world', title: 'Season complete', detail: seasonName(season) + ' of year ' + year + ' ends.' }, draft => {
    const s = st(draft);
    s.counters.seasons++;
    s.roundsThisSeason = 0;
    s.clock = season === 3 ? { year: year + 1, season: 0 } : { year, season: season + 1 };
    draft.minute = s.clock.year * seasonsPerYear + s.clock.season;
  });
  // Births, coming of age, deaths and departures are engine rules, tied to food, housing and care, applied once a year.
  if (season === 3) yearEnd(ctx, year);
}
/** Seasons advance in batches: quiet seasons run on until someone has business or a model call is needed (at most maxBatchSeasons, a law). */
function needsCall(world: World) {
  return Object.values(world.settlementProjects ?? {}).some(project => project.status === 'awaiting_ruling' && !world.rulingTemplates?.[project.key]);
}
export function runSeason(ctx: Ctx) {
  ctx.journal.emit({ category: 'world', title: 'Season batch', detail: 'Routine seasons run without model calls until something needs a decision.' }, draft => {
    st(draft).counters.batches = (st(draft).counters.batches ?? 0) + 1;
  });
  recordPacing(ctx, governBusiness(ctx.frozen));
  const narration = narrationDue(ctx.frozen);
  if (narration) recordNarration(ctx, narration.era, ctx.input.narration);
  if (ctx.frozen.minute >= ctx.frozen.horizon) return;
  resolveRulings(ctx);
  if (worldTurnDue(ctx.frozen)) worldTurn(ctx, ctx.input.worldTurn);
  advanceSeason(ctx);
  for (let batch = 1; batch < maxBatchSeasons; batch++) {
    const world = w(ctx);
    if (world.minute >= world.horizon || worldTurnDue(world) || needsCall(world) || narrationDue(world)) break;
    // Any business (even business the governor would defer) ends the batch, so the next season is paced afresh.
    if (businessItems(world).some(item => callable(world, item.person)) || standingAccepts(world).length || staleThreads(world).length) break;
    resolveRulings(ctx);
    advanceSeason(ctx);
  }
}