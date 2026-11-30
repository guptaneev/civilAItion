import { createHash } from 'node:crypto';
import { materials, residents, versions } from '../contracts/index.ts';
import type { Actor, ChronicleHousehold, EmergentSetup, EngineProfile, Lot, Material, Point, Resident, Rule, Site, Variant, World, WorldPolicy } from '../contracts/index.ts';
import { chronicleYearMinutes } from '../contracts/limits.ts';

export const mechanics = { dayStart: 360, horizon: 4320, speed: 1.6, pocketCapacity: 14, drying: 120, spoilThreshold: 230, needInterval: 360, planInterval: 360, inboxDelay: 1, labor: { reed_cover: 36, dry_platform: 48, wattle_trial: 28 }, maxScenes: 360 } as const;
export const materialInfo: Record<Material, { label: string; color: string; properties: string }> = {
  food: { label: 'Food', color: '#c08b49', properties: 'Consumable. Prolonged exposure to rain spoils it.' },
  water: { label: 'Water', color: '#76a8cf', properties: 'Consumable. Available at the river landing.' },
  wood: { label: 'Wood', color: '#a97f5b', properties: 'Rigid structural support.' },
  reeds: { label: 'Reeds', color: '#a9aa57', properties: 'Light, flexible and moderately permeable.' },
  clay: { label: 'Clay', color: '#c37865', properties: 'Malleable binding and sealing material.' },
};
const names = ['Ari', 'Bryn', 'Cato', 'Dara'];
const colors = ['#8be2ba', '#baa7f7', '#f3ba76', '#8abaf4'];

export function digest(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    return '{' + Object.entries(value).filter(([, item]) => item !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => JSON.stringify(key) + ':' + canonical(item)).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
export function seedNumber(seed: string) { return Number.parseInt(digest(seed).slice(0, 8), 16); }

function startingHouseholds(seed: string, profiles: EmergentSetup['residents']) {
  return Object.fromEntries(residents.map(id => {
    const access = Object.fromEntries((['food', 'water', 'material'] as const).map(resource => [resource,
      (72 + seedNumber(seed + ':access:' + resource + ':' + id) % 53) / 100,
    ])) as ChronicleHousehold['access'];
    const profile = profiles[id];
    const stocks = { food: profile?.possessions?.food ?? 2, water: profile?.possessions?.water ?? 2,
      material: ['wood', 'reeds', 'clay'].some(key => Object.hasOwn(profile?.possessions ?? {}, key))
        ? (profile?.possessions?.wood ?? 0) + (profile?.possessions?.reeds ?? 0) + (profile?.possessions?.clay ?? 0) : 2 };
    const skills = { food: 1, water: 1, material: 1, ...profile?.proficiencies };
    return [id, { population: 1, stocks, access, skills, unmet: 0, shortage: 0 }];
  })) as Record<Resident, ChronicleHousehold>;
}

export function initialWorld(seed: string, variant: Variant = 'riverbank', policy: WorldPolicy = 'selective', rules: Rule[] = [], engine?: EngineProfile, setup?: EmergentSetup): World {
  const terrain = variant === 'terraced' ? 1.26 : 1;
  const makeSite = (id: string, name: string, point: Point, capacity: number, storage: number, exposure: number, description: string): Site =>
    ({ id, name, point: [point[0] * terrain, point[1], point[2]], capacity, storage, exposure, description });
  const sites = Object.fromEntries([
    makeSite('bank', 'Reed bank', [-17, 0, 8], 3, 28, 3, 'Reeds grow along the inside bend. Low ground.'),
    makeSite('cache', 'Food cache', [-9, 0.1, -3], 3, 70, 3, 'A communal stockpile on the exposed riverbank.'),
    makeSite('ridge', 'High ground', [7, 1.4, -12], 3, variant === 'terraced' ? 55 : 20, 0, 'Dry ground above the river. Limited storage bays.'),
    makeSite('workyard', 'Workyard', [1, 0.25, 2], 4, 42, 3, 'Level ground for assemblies and small trials.'),
    makeSite('grove', 'Wood grove', [17, 0.65, -6], 3, 50, 2, 'Elevated grove with structural timber.'),
    makeSite('landing', 'Water point', [15, 0.05, 10], 3, 85, 3, 'An accessible river landing with water.'),
    makeSite('clay', 'Clay bank', [-2, 0.05, 13], 3, 40, 3, 'Soft clay beside the shallow river edge.'),
  ].map(site => [site.id, site]));
  const paths = [
    ['bank', 'cache'], ['cache', 'ridge'], ['cache', 'workyard'], ['ridge', 'grove'], ['ridge', 'workyard'],
    ['workyard', 'grove'], ['workyard', 'clay'], ['clay', 'bank'], ['clay', 'landing'], ['grove', 'landing'],
  ].map(([from, to]) => {
    const a = sites[from].point, b = sites[to].point;
    const points: Point[] = [a, [(a[0] + b[0]) / 2 + 0.7, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2 - 0.6], b];
    const length = points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i][0], p[1] - points[i][1], p[2] - points[i][2]), 0);
    return { from, to, points, minutes: Math.ceil(length / mechanics.speed) };
  });
  const initial = { food: 60, water: 76, wood: 24, reeds: 18, clay: 16 };
  const lots: Record<string, Lot> = {};
  const origins = { food: 'cache', water: 'landing', wood: 'grove', reeds: 'bank', clay: 'clay' };
  for (const material of materials) {
    const site = origins[material], id = site + ':' + material;
    lots[id] = { id, site, material, quantity: initial[material] - (material === 'food' || material === 'water' ? 8 : 0), owner: variant === 'terraced' && material === 'wood' ? 'dara' : null, coverage: 0, wet: 0 };
  }
  if (engine && setup?.ecology === 'renewable-v1') {
    lots['grove:forage'] = { id: 'grove:forage', site: 'grove', material: 'food', quantity: 8,
      owner: null, coverage: 0, wet: 0, recovery: { capacity: 8, interval: 360, quantity: 2 } };
    lots['landing:water'].recovery = { capacity: lots['landing:water'].quantity, interval: 90, quantity: 6 };
    initial.food += lots['grove:forage'].quantity;
  }
  const spawn = ['cache', 'bank', 'ridge', 'workyard'];
  const actors = Object.fromEntries(residents.map((id, i): [string, Actor] => [id, {
    ...(engine ? { condition: { wetMinutes: 0, shelter: null } } : {}), id, name: names[i], color: colors[i], site: spawn[i], slot: 0, route: null, work: null,
    carrying: { food: 2, water: 2 }, needs: { food: 0, water: 0 }, facts: [], priorities: [], intention: null,
    opportunities: 0, trust: {}, recipes: [],
  }])) as World['actors'];
  if (engine && setup) for (const id of residents) {
    const profile = setup.residents[id];
    if (!profile) continue;
    const actor = actors[id];
    actor.background = profile;
    actor.trust = { ...profile.relationships };
    for (const material of materials) {
      const quantity = profile.possessions?.[material];
      if (quantity === undefined) continue;
      initial[material] += quantity - (actor.carrying[material] ?? 0);
      actor.carrying[material] = quantity;
    }
  }
  const pressure = seed === 'river-042' ? 118 : 100 + seedNumber(seed) % 100;
  const schedule: World['schedule'] = [
    { minute: 0, kind: 'review', text: 'Initial observations' },
    { minute: Math.max(36, pressure - 68), kind: 'warning', text: 'Low clouds gather near exposed sites.' },
    { minute: pressure, kind: 'rain', text: 'Rain reaches the riverbank.' },
    { minute: pressure + 210, kind: 'clear', text: 'The rain clears.' },
    { minute: mechanics.needInterval, kind: 'needs', text: 'Food and water needs come due.' },
    ...(engine ? [] : [{ minute: mechanics.planInterval - 60, kind: 'review' as const, text: 'Routine planning window' }]),
  ];
  if (variant === 'continuity') schedule.push({ minute: 150, kind: 'absence', text: 'Bryn is temporarily unavailable.' }, { minute: 360, kind: 'return', text: 'Bryn is available again.' });
  if (engine && setup?.experiment?.environment === 'variable-weather') {
    for (let day = 1; day < setup.days; day++) {
      const weather = seedNumber(seed + ':weather:' + day);
      if (weather % 3 === 0) continue;
      const start = day * 1440 + 180 + weather % 620;
      schedule.push({ minute: start - 75, kind: 'warning', text: 'A new weather front approaches.' },
        { minute: start, kind: 'rain', text: 'Rain from the new front reaches exposed sites.' },
        { minute: start + 60 + weather % 180, kind: 'clear', text: 'The front passes.' });
    }
  }
  if (engine && setup?.experiment?.interruptions) {
    for (let day = 2; day < setup.days; day += 3) {
      const incident = seedNumber(seed + ':availability:' + day);
      const actor = residents[incident % residents.length];
      const minute = day * 1440 + 240 + incident % 480;
      schedule.push({ minute, actor, kind: 'absence', text: actors[actor].name + ' becomes temporarily unavailable.' },
        { minute: minute + 120 + incident % 240, actor, kind: 'return', text: actors[actor].name + ' is available again.' });
    }
  }
  const zeros = { food: 0, water: 0, wood: 0, reeds: 0, clay: 0 };
  const chronicle: World['chronicle'] = engine && setup?.chronicle ? {
    settings: setup.chronicle, year: 0, generation: 0, population: 4, interimReviews: 0, reserves: { food: 8, water: 8, material: 6 },
    infrastructure: {}, practices: {}, correspondence: [], totalShortage: 0, shortageYears: 0, collapseYear: null,
  } : undefined;
  if (chronicle?.settings.society) {
    const accessSeed = chronicle.settings.society === 'v3' && variant !== 'riverbank' ? seed + ':' + variant : seed;
    chronicle.society = { households: startingHouseholds(accessSeed, setup!.residents) };
    const households = Object.values(chronicle.society.households);
    for (const resource of ['food', 'water', 'material'] as const) {
      chronicle.reserves[resource] = households.reduce((sum, house) => sum + house.stocks[resource], 0);
    }
  }
  return {
    ...(chronicle ? { chronicle } : {}),
    ...(engine && setup?.collaboration ? { collaborations: {} } : {}),
    ...(engine && setup?.collaboration === 'v2' ? { collaborationVersion: 'v2' as const } : {}),
    ...(engine && setup?.experiment ? { experiment: setup.experiment } : {}),
    ...(engine && setup?.attention ? { attention: setup.attention } : {}),
    ...(engine ? { engine, ...(setup?.reviewedProtection ? { reviewedProtection: setup.reviewedProtection } : {}) } : {}), seed, variant, policy, rules, ruleSet: digest({ mechanics, rules, versions }).slice(0, 12), versions, minute: 0,
    horizon: chronicle ? chronicle.settings.years * chronicleYearMinutes : engine && setup ? setup.days * 1440 : mechanics.horizon, sites, paths, actors, lots, messages: {}, projects: {}, agreements: {},
    receipts: {}, decisions: {}, precedents: {}, schedule: chronicle ? [] : schedule, unavailable: [], weather: 'clear', blocked: [], opportunities: [],
    totals: { initial, consumed: { ...zeros }, lost: { ...zeros }, built: { ...zeros }, unmet: 0, labor: 0, travel: 0 },
  };
}
