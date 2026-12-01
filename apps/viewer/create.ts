import { forkChangeSchema, founderProfileSchema, hazardLevels } from '../../packages/contracts/settlement.ts';
import type { ForkChange, FounderProfile, HazardLevel, Scenario, SettlementSetup } from '../../packages/contracts/settlement.ts';
import { checkSettlementSetup, cleanFounder, parseTraits, traitsText } from './settlement.ts';

// Pure helpers for the visitor "Start your own" page (`#/create`): cost and time estimates, the founder form's checks
// (the server's own founder and setup schemas, plus the visitor form's shape), and the setup it sends. No key here.

// ---------------------------------------------------------------- estimates

/**
 * The engine's measured figures for a century on gpt-5.4-mini with hybrid reasoning (the default for new live runs):
 * about $12 to $18 and 35 to 45 minutes. Shorter horizons scale by years. These are estimates, not quotes.
 */
export const perCentury = { dollars: { low: 12, high: 18 }, minutes: { low: 35, high: 45 } } as const;
/** One world call (the founding, and a described terrain): its reserve is about $0.05 at most; most cost about $0.02. */
export const worldCall = { low: 0.01, high: 0.05 } as const;
export const horizons = [25, 50, 100] as const;
export type Horizon = typeof horizons[number];
export type Range = { low: number; high: number };
export type Estimate = { years: number; dollars: Range; minutes: Range; terrain: Range | null };

/** Cost and time for a run of `years` (plus the founding call, and a described terrain's call when there is one). */
export function estimateRun(years: number, options: { describedTerrain?: boolean; founding?: boolean } = {}): Estimate {
  const share = Math.max(0, years) / 100;
  const terrain = options.describedTerrain ? { ...worldCall } : null;
  const calls = (options.founding === false ? 0 : 1) + (terrain ? 1 : 0);
  return {
    years,
    dollars: { low: round2(perCentury.dollars.low * share + worldCall.low * calls), high: round2(perCentury.dollars.high * share + worldCall.high * calls) },
    minutes: { low: Math.round(perCentury.minutes.low * share), high: Math.round(perCentury.minutes.high * share) },
    terrain,
  };
}
/** About how many years a dollar cap pays for (at the high and the low per-year cost), never more than the horizon. */
export function yearsCovered(capDollars: number, horizon: number): Range {
  const spare = Math.max(0, capDollars - worldCall.high);
  const at = (perCenturyDollars: number) => Math.min(horizon, Math.floor(spare / (perCenturyDollars / 100)));
  return { low: at(perCentury.dollars.high), high: at(perCentury.dollars.low) };
}
const round2 = (value: number) => Math.round(value * 100) / 100;
export const money = (dollars: number) => '$' + dollars.toFixed(2);
export const moneyRange = ({ low, high }: Range) => low === high ? money(low) : money(low) + '–' + money(high);
/** "about 9–11 minutes", "about 1 hour 10 minutes" style, for an estimate range. */
export function durationRange({ low, high }: Range) {
  if (high < 1) return 'under a minute';
  if (high < 90) return 'about ' + (low === high ? String(high) : low + '–' + high) + ' minutes';
  const hours = (minutes: number) => Math.round(minutes / 6) / 10;
  return 'about ' + hours(low) + '–' + hours(high) + ' hours';
}

// ---------------------------------------------------------------- the cap

export type CapLimits = { defaultDollars: number; maxDollars: number; minDollars: number };
/** The server's public limits from the session (`spend`), else the local defaults. */
export function capLimits(spend?: { spendCap: number; maxSpendCap: number } | null): CapLimits {
  if (!spend) return { defaultDollars: 2, maxDollars: 100, minDollars: 0.1 };
  return { defaultDollars: spend.spendCap / 1e6, maxDollars: spend.maxSpendCap / 1e6, minDollars: 0.1 };
}
export function capIssue(dollars: number, limits: CapLimits): string | null {
  if (!Number.isFinite(dollars)) return 'Enter a dollar amount.';
  if (dollars < limits.minDollars) return 'Choose a cap of at least ' + money(limits.minDollars) + '.';
  if (dollars > limits.maxDollars) return 'This server allows a cap of at most ' + money(limits.maxDollars) + '.';
  return null;
}
/** A suggested raised cap: enough for the rest of the horizon at the high estimate, within the server's maximum. */
export function suggestedRaise(current: number, yearsLeft: number, limits: CapLimits) {
  const need = current + (perCentury.dollars.high / 100) * Math.max(1, yearsLeft);
  return Math.min(limits.maxDollars, Math.max(current + 1, Math.ceil(need)));
}

// ---------------------------------------------------------------- the key

/** The shape the server accepts (it says the same in its own words when it refuses). Never logged or stored. */
export const keyShape = /^sk-[A-Za-z0-9_-]{8,500}$/;
export const keyLooksRight = (text: string) => keyShape.test(text.trim());

// ---------------------------------------------------------------- founders

/** The form's shape: two values, one or two skills; the rest is the server's founder schema. */
export const formLimits = { values: 2, skillsMin: 1, skillsMax: 2, members: 6 } as const;
export const scenarioNames: Record<string, string> = { riverbank: 'River Bend', 'terraced-bank': 'Terraced Bank', 'divided-founders': 'Divided Founders' };
export const scenarioName = (scenario: Pick<Scenario, 'id' | 'title'>) => scenarioNames[scenario.id] ?? scenario.title;

const fieldNames: Record<string, string> = { name: 'Name', age: 'Age', values: 'Values', temperament: 'Temperament', skills: 'Skills', household: 'Household', traits: 'Traits', relationships: 'Relationships', stocks: 'Starting stocks', members: 'Household members' };
type Issue = { code: string; path: PropertyKey[]; minimum?: unknown; maximum?: unknown; origin?: unknown; message: string };
/** A schema issue as a visitor reads it ("Age must be between 16 and 80", "Skill 2 needs a name"). */
function friendly(issue: Issue): string {
  const path = issue.path.map(String);
  const [field, index, sub] = path;
  if (field === 'age') return 'Age must be a whole number from 16 to 80.';
  if (field === 'values') return issue.code === 'too_big' && index === undefined ? 'Choose at most 4 values.' : 'Value ' + (Number(index) + 1) + (issue.code === 'too_big' ? ' is too long (80 characters at most).' : ' is empty.');
  if (field === 'skills' && sub === 'level') return 'Skill ' + (Number(index) + 1) + ' level must be from 1 to 5.';
  if (field === 'skills' && sub === 'name') return 'Skill ' + (Number(index) + 1) + (issue.code === 'too_big' ? ' name is too long (40 characters at most).' : ' needs a name.');
  if (field === 'household' && index === 'name') return issue.code === 'too_big' ? 'Household name is too long.' : 'Household needs a name.';
  if (field === 'household' && index === 'members') {
    const member = path[3] === 'age' ? ' age must be from 0 to 80.' : issue.code === 'too_big' ? ' name is too long.' : ' needs a name.';
    return path[2] === undefined ? 'At most 6 household members.' : 'Member ' + (Number(path[2]) + 1) + member;
  }
  if (field === 'name') return issue.code === 'too_big' ? 'Name is too long (40 characters at most).' : 'Every founder needs a name.';
  if (field === 'temperament') return 'Temperament is too long (120 characters at most).';
  if (field === 'traits') return 'Each trait needs a short name and a description (one per line, "trait: how they are").';
  return (fieldNames[field] ?? field ?? 'Founder') + ': ' + issue.message;
}

/** What is wrong with one founder for this form, in the visitor's words (empty when it is fine). Uses the server's schema. */
export function founderIssues(founder: FounderProfile): string[] {
  const issues: string[] = [];
  const clean = cleanFounder(founder);
  if (clean.values.length > formLimits.values) issues.push('Choose at most ' + formLimits.values + ' values.');
  if (clean.skills.length < formLimits.skillsMin) issues.push('Give at least one skill.');
  if (clean.skills.length > formLimits.skillsMax) issues.push('Choose at most ' + formLimits.skillsMax + ' skills.');
  const names = clean.skills.map(skill => skill.name.toLowerCase());
  if (new Set(names).size !== names.length) issues.push('Each skill appears once.');
  const parsed = founderProfileSchema.safeParse(clean);
  if (!parsed.success) for (const issue of parsed.error.issues) { const text = friendly(issue as Issue); if (!issues.includes(text)) issues.push(text); }
  return issues;
}

// ---------------------------------------------------------------- the world draft

export type WorldDraft = {
  /** Starter scenario id, or '' for a blank world. */
  scenario: string;
  founders: FounderProfile[];
  terrainMode: 'preset' | 'describe';
  terrain: string;
  terrainPrompt: string;
  hazard: HazardLevel;
  years: Horizon;
};
export const hazardText: Record<HazardLevel, string> = { calm: 'Calm: mild weather, rare floods', normal: 'Normal: seasons bite now and then', harsh: 'Harsh: hard winters, floods and storms' };
export const hazardOrder: readonly HazardLevel[] = hazardLevels;

/** A starter's starting conditions in the form (its founders, terrain and hazard; the horizon is the visitor's to pick). */
export function draftFromScenario(scenario: Scenario, years: Horizon = 25): WorldDraft {
  const setup = scenario.setup;
  return { scenario: scenario.id, founders: structuredClone(setup.founders), terrainMode: 'preset', terrain: setup.terrain ?? '', terrainPrompt: '', hazard: setup.hazard, years };
}
/** A blank world: four seats with their households' starting stocks kept and everything personal left to fill in. */
export function blankDraft(defaults: FounderProfile[], terrain = '', years: Horizon = 25): WorldDraft {
  const founders = defaults.slice(0, 4).map(profile => ({ name: '', age: profile.age, values: [], temperament: '', skills: [{ name: '', level: 2 }], relationships: [],
    household: { name: '', members: [] }, stocks: { ...profile.stocks } }) satisfies FounderProfile);
  return { scenario: '', founders, terrainMode: 'preset', terrain, terrainPrompt: '', hazard: 'normal', years };
}
/** Edits one founder; a household still named after the founder follows a new name. */
export function editFounder(draft: WorldDraft, index: number, patch: Partial<FounderProfile>): WorldDraft {
  return { ...draft, founders: draft.founders.map((founder, n) => {
    if (n !== index) return founder;
    const next = { ...founder, ...patch };
    if (patch.name !== undefined && (!founder.household.name.trim() || founder.household.name === founder.name + "'s household")) next.household = { ...next.household, name: patch.name.trim() ? patch.name.trim() + "'s household" : '' };
    return next;
  }) };
}
export const founderTraits = (founder: FounderProfile) => traitsText(founder.traits);
export const withTraits = (text: string): Partial<FounderProfile> => {
  const traits = parseTraits(text);
  return { traits: Object.keys(traits).length ? traits : undefined };
};

/** The live setup the server is sent: the visitor's cap as the run's hard stop, the narrator on, server defaults otherwise. */
export function visitorSetup(draft: WorldDraft, capDollars: number): SettlementSetup {
  const prompt = draft.terrainPrompt.trim();
  const founders = draft.founders.map(cleanFounder).map(founder => founder.traits === undefined ? (({ traits: _traits, ...rest }) => rest)(founder) : founder);
  return {
    years: draft.years, hazard: draft.hazard, founders,
    ...(draft.terrainMode === 'describe' && prompt ? { terrainPrompt: prompt.slice(0, 200) } : draft.terrain ? { terrain: draft.terrain } : {}),
    ...(draft.scenario ? { scenario: draft.scenario } : {}),
    spendCap: Math.max(10_000, Math.min(100_000_000, Math.round(capDollars * 1e6))), narrator: true,
  };
}
/** Every issue with the draft, founder by founder, then the whole setup through the server's setup schema. */
export function draftIssues(draft: WorldDraft, capDollars: number): { founders: string[][]; world: string[] } {
  const founders = draft.founders.map(founderIssues);
  const world: string[] = [];
  if (!horizons.includes(draft.years)) world.push('Choose 25, 50 or 100 years.');
  if (draft.terrainMode === 'describe' && !draft.terrainPrompt.trim()) world.push('Describe the land in one line, or pick a terrain.');
  if (draft.terrainPrompt.trim().length > 200) world.push('Keep the land description to 200 characters.');
  const names = draft.founders.map(founder => founder.name.trim().toLowerCase()).filter(Boolean);
  if (new Set(names).size !== names.length) world.push('Give each founder a different name.');
  if (founders.every(list => !list.length)) {
    const checked = checkSettlementSetup(visitorSetup(draft, capDollars));
    if (!checked.ok) world.push(...checked.issues);
  }
  return { founders, world };
}
export const draftReady = (issues: ReturnType<typeof draftIssues>) => issues.world.length === 0 && issues.founders.every(list => list.length === 0);
/** A run label for the visitor's settlement. */
export const runLabel = (draft: WorldDraft, scenarios: Pick<Scenario, 'id' | 'title'>[]) => {
  const scenario = scenarios.find(item => item.id === draft.scenario);
  return (scenario ? scenarioName(scenario) : 'A new settlement') + ', ' + draft.years + ' years';
};

// ---------------------------------------------------------------- fork a curated run with one founder changed

export type ForkPerson = { id: string; name: string; values: string[]; temperament: string; skills: { name: string; level: number }[] };
export type FounderEdit = { name: string; values: string[]; temperament: string; skills: { name: string; level: number }[]; traits: string };
export const founderEdit = (person: ForkPerson): FounderEdit => ({ name: person.name, values: [person.values[0] ?? '', person.values[1] ?? ''], temperament: person.temperament,
  skills: person.skills.map(skill => ({ ...skill })), traits: '' });
/**
 * The fork's `founder` change: only what differs from the person as they are at that scene. Skills they no longer have
 * are sent at level 0 (removed). Returns the issues instead when the edit would not pass the server's checks.
 */
export function founderChange(person: ForkPerson, edit: FounderEdit): { ok: true; change: Extract<ForkChange, { kind: 'founder' }> } | { ok: false; issues: string[] } {
  const issues: string[] = [];
  const name = edit.name.trim(), temperament = edit.temperament.trim();
  const values = edit.values.map(value => value.trim()).filter(Boolean);
  const skills = edit.skills.map(skill => ({ name: skill.name.trim().toLowerCase(), level: Math.round(skill.level) })).filter(skill => skill.name);
  const traits = parseTraits(edit.traits);
  if (!name) issues.push('Every founder needs a name.');
  if (name.length > 40) issues.push('Name is too long (40 characters at most).');
  if (values.length > formLimits.values) issues.push('Choose at most ' + formLimits.values + ' values.');
  if (values.some(value => value.length > 80)) issues.push('Each value is 80 characters at most.');
  if (temperament.length > 120) issues.push('Temperament is too long (120 characters at most).');
  if (skills.length < formLimits.skillsMin) issues.push('Give at least one skill.');
  const most = Math.max(formLimits.skillsMax, person.skills.length);
  if (skills.length > most) issues.push('Choose at most ' + most + ' skills.');
  if (skills.some(skill => skill.name.length > 40 || skill.level < 1 || skill.level > 5)) issues.push('Skills have a short name and a level from 1 to 5.');
  if (new Set(skills.map(skill => skill.name)).size !== skills.length) issues.push('Each skill appears once.');
  if (edit.traits.trim() && !Object.keys(traits).length) issues.push('Write traits one per line, as "trait: how they are".');
  if (issues.length) return { ok: false, issues };
  const change: Extract<ForkChange, { kind: 'founder' }> = { kind: 'founder', person: person.id };
  if (name !== person.name) change.name = name;
  if (values.join('\n') !== person.values.join('\n')) change.values = values;
  if (temperament !== person.temperament) change.temperament = temperament;
  const had = new Map(person.skills.map(skill => [skill.name.toLowerCase(), skill.level]));
  const skillChanges = [...skills.filter(skill => had.get(skill.name) !== skill.level), ...[...had.keys()].filter(skill => !skills.some(item => item.name === skill)).map(skill => ({ name: skill, level: 0 }))];
  if (skillChanges.length) change.skills = skillChanges.slice(0, 6);
  if (Object.keys(traits).length) change.traits = traits;
  const parsed = forkChangeSchema.safeParse(change);
  if (!parsed.success) return { ok: false, issues: ['This change does not pass the server’s checks.'] };
  if (Object.keys(change).length === 2) return { ok: false, issues: ['Change something about this founder first.'] };
  return { ok: true, change };
}
