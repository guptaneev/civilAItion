import { chronicleParticipants, chronicleSteps } from '../contracts/chronicle.ts';
import { residents } from '../contracts/residents.ts';
import type { Chronicle, ChronicleHousehold, ChroniclePractice, ChronicleResource, ChronicleStep, EmergentSetup, Resident, WorldEvent } from '../contracts/index.ts';
import { seedNumber } from '../scenarios/index.ts';

export const councilRounds = 5;
const resources = ['food', 'water', 'material'] as const;
const round = (amount: number) => Math.round(amount * 1e6) / 1e6;
const unit = (amount: number) => Math.max(0, Math.min(1, amount));

export function refreshReserves(c: Chronicle) {
  const households = Object.values(c.society!.households);
  for (const resource of resources) c.reserves[resource] = round(households.reduce((sum, home) => sum + home.stocks[resource], 0));
}

export function practiceProblem(c: Chronicle, terms: ChroniclePractice['terms']) {
  const workers = terms.workers.map(worker => worker.resident);
  const participants = chronicleParticipants(terms, c.settings.society);
  for (const step of chronicleSteps(terms)) {
    if (step.kind === 'maintain') {
      const asset = c.infrastructure[step.target];
      if (!asset || asset.condition <= 0) return 'The facility is unavailable. A ruined facility needs a fresh build.';
      if (asset.owners?.length && !asset.owners.some(owner => workers.includes(owner))) return 'Include a facility co-owner in the maintenance agreement.';
    }
    if (step.kind === 'transmit' && !c.practices[step.target]?.effectiveYears) return 'Choose a practice with a measured result to transmit.';
    if (step.kind === 'exchange' && (step.from === step.to || !participants.includes(step.from) || !participants.includes(step.to) ||
        (c.settings.society === 'v3' && !workers.some(id => id === step.from || id === step.to)) ||
        (step.receive === null ? step.payment !== 0 : step.payment <= 0 || step.receive === step.give))) {
      return 'An exchange needs two participating households and valid terms. Use null and zero for an uncompensated transfer.';
    }
  }
  return null;
}

type Effect = { title: string; detail: string; actor: Resident; audience?: Resident[]; snapshot?: NonNullable<WorldEvent['snapshot']>; subject: string };
export function advanceSociety(c: Chronicle, seed: string, year: number, effects: Map<string, Effect>) {
  const households = c.society!.households;
  const dry = seedNumber(seed + ':climate:' + Math.floor(year / 12)) % 7 === 0;
  const weather = {
    food: (.82 + seedNumber(seed + ':food:' + year) % 39 / 100) * (dry ? .7 : 1),
    water: (.85 + seedNumber(seed + ':water:' + year) % 35 / 100) * (dry ? .75 : 1),
    material: 1,
  };
  const active = Object.values(c.practices).filter(p => p.status === 'active');
  const capacity = Object.fromEntries(residents.map(id => [id, { food: 0, water: 0, housing: 0, storage: 0 }])) as
    Record<Resident, Record<'food' | 'water' | 'housing' | 'storage', number>>;
  for (const asset of Object.values(c.infrastructure)) asset.condition = round(Math.max(0, asset.condition - .035));
  for (const id of residents) {
    const home = households[id];
    const committed = active.reduce((sum, p) => sum + (p.terms.workers.find(w => w.resident === id)?.effort ?? 0), 0);
    const effort = home.population * unit(1 - committed / 100);
    const yieldRate = { food: 1.03, water: 1.12, material: .23 };
    for (const resource of resources) home.stocks[resource] += effort * yieldRate[resource] * home.access[resource] * home.skills[resource] * weather[resource];
  }

  for (const practice of active) {
    const steps = chronicleSteps(practice.terms);
    const owners = practice.terms.workers.map(worker => worker.resident);
    const shares = practice.terms.workers.map(({ resident, effort }) => ({
      resident, labor: households[resident].population * effort / (steps.length * 100),
    }));
    const labor = shares.reduce((sum, share) => sum + share.labor, 0);
    function useMaterial(amount: number) {
      const available = owners.reduce((sum, id) => sum + households[id].stocks.material, 0);
      const used = Math.min(amount, available);
      if (used > 0) for (const id of owners) households[id].stocks.material -= used * households[id].stocks.material / available;
      return used;
    }
    let effective = false;
    for (const [index, step] of steps.entries()) {
      let quantity = 0;
      let kind: NonNullable<WorldEvent['snapshot']>['kind'] = 'work';
      let description = step.kind as string;
      let actor = owners.includes(practice.offeredBy) ? practice.offeredBy : owners[0];
      let to: Resident | undefined;
      if (step.kind === 'produce') {
        const rate = { food: 2.65, water: 3, material: .9 }[step.resource] * weather[step.resource];
        for (const share of shares) {
          const home = households[share.resident];
          const produced = share.labor * rate * home.skills[step.resource] * home.access[step.resource];
          quantity += produced;
          home.stocks[step.resource] += produced;
        }
        description = 'produced ' + step.resource;
      } else if (step.kind === 'build') {
        const assetId = practice.id + ':facility:' + index;
        const existing = c.infrastructure[assetId];
        quantity = useMaterial(Math.min(labor * .68, Math.max(0, 240 - (existing?.capacity ?? 0))) * 2) / 2;
        if (round(quantity) > 0) {
          const nextCapacity = (existing?.capacity ?? 0) + quantity;
          c.infrastructure[assetId] = { purpose: step.purpose, owners, capacity: round(nextCapacity),
            condition: round(((existing?.capacity ?? 0) * (existing?.condition ?? 0) + quantity) / nextCapacity) };
        }
        description = 'added ' + step.purpose + ' capacity';
        kind = 'build';
      } else if (step.kind === 'maintain') {
        const asset = c.infrastructure[step.target];
        if (asset?.condition > 0) {
          quantity = useMaterial(Math.min((1 - asset.condition) * asset.capacity, labor * .60));
          asset.condition = round(unit(asset.condition + quantity / Math.max(asset.capacity, 1e-6)));
        }
        description = 'used material for repairs';
      } else if (step.kind === 'transmit') {
        const source = c.practices[step.target];
        if (source?.effectiveYears && !source.recorded && labor >= .025) {
          source.recorded = true;
          quantity = labor;
        }
        description = 'recorded ' + (source?.terms.title ?? 'a measured practice');
        kind = 'archive';
      } else {
        actor = step.from;
        to = step.to;
        const from = households[step.from].stocks, target = households[step.to].stocks;
        if (labor > 0 && from[step.give] >= step.amount && (!step.receive || target[step.receive] >= step.payment)) {
          from[step.give] -= step.amount;
          target[step.give] += step.amount;
          if (step.receive) {
            target[step.receive] -= step.payment;
            from[step.receive] += step.payment;
          }
          quantity = step.amount;
        }
        description = 'delivered ' + step.give + (step.receive ? ' for ' + step.payment + ' ' + step.receive : '');
        kind = 'exchange';
      }
      const key = practice.id + ':' + index;
      const moved = round(quantity);
      if (moved > 0) {
        effective = true;
        effects.set(key, { title: kind === 'archive' ? 'Knowledge recorded' : kind === 'exchange' ? 'Household exchange' : kind === 'build' ? 'Facility work' : 'Practice work',
          detail: practice.terms.title + ' · ' + description + ' · ' + moved, actor, audience: to ? [to] : owners, subject: practice.id,
          snapshot: { kind, year, practice: practice.id, ...(to ? { to } : {}), quantity: moved } });
      } else if (!effects.get(key)?.snapshot && step.kind !== 'produce') {
        const reason = step.kind === 'exchange' ? 'The agreed stocks or transport effort were unavailable.'
          : step.kind === 'transmit' ? 'The practice is already recorded or the offered effort did not cover transmission.'
            : 'The work had no feasible capacity, available material, or repair target.';
        effects.set(key, { title: 'Work made no progress', detail: practice.terms.title + ' · ' + reason,
          subject: practice.id, actor: practice.offeredBy, audience: owners });
      }
    }
    if (effective) {
      practice.effectiveYears++;
      practice.lastEffectYear = year;
    }
  }

  for (const asset of Object.values(c.infrastructure)) for (const owner of asset.owners ?? []) {
    capacity[owner][asset.purpose] += asset.capacity * asset.condition / asset.owners!.length;
  }
  let shortage = 0;
  for (const id of residents) {
    const home = households[id];
    const available = capacity[id];
    home.stocks.food += available.food * weather.food;
    home.stocks.water += available.water * weather.water;
    const served = home.population ? Math.min(1, home.stocks.food / home.population, home.stocks.water / home.population) : 1;
    home.shortage = round(1 - served);
    const unmet = home.population * (1 - served);
    home.unmet = round(home.unmet + unmet);
    shortage += unmet;
    home.stocks.food = round(Math.max(0, Math.min(2 + available.storage * 4 + home.population * .68, home.stocks.food - home.population)));
    home.stocks.water = round(Math.max(0, Math.min(1.6 + available.storage * 4 + home.population * .51, home.stocks.water - home.population)));
    home.stocks.material = round(Math.max(0, Math.min(16 + available.storage * 2 + home.population * .25, home.stocks.material)));
    const housing = 3 + available.housing * 5;
    const births = .037 * served * unit(1 - home.population / (housing * 1.8));
    home.population = round(home.population * (1 + births - .014 - .17 * (1 - served)));
  }
  if (shortage > 1e-6) {
    c.shortageYears++;
    c.totalShortage = round(c.totalShortage + shortage);
  }
  c.population = round(Object.values(households).reduce((sum, home) => sum + home.population, 0));
  refreshReserves(c);
}
