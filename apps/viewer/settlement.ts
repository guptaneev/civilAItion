import { founderProfileSchema, seatIds, settlementSetupSchema } from '../../packages/contracts/settlement.ts';
import type { FounderProfile, HazardLevel, HistoryLine, SeatId, SettlementModels, SettlementSetup } from '../../packages/contracts/settlement.ts';
import { defaultSettlementSpendCap, settlementSpendCap } from '../../packages/contracts/limits.ts';

// Pure helpers for the settlement-v1 viewer: the founder editor's draft, and history formatting.

export type SettlementDraft = {
  years: number; hazard: HazardLevel; script: NonNullable<SettlementSetup['script']>;
  /** The live per-run hard stop, in dollars (the setup stores microdollars). */
  spendDollars: number;
  /** Model per purpose for live runs; a blank purpose uses the server default. */
  models: Record<typeof modelPurposes[number], string>;
  /** Optional era narrator (one call per completed era). */
  narrator?: boolean;
  founders: FounderProfile[];
  /** Terrain preset id ('' = the engine default). */
  terrain?: string;
  /** A one-line terrain description for the world to write the terrain from (sent only when the setup contract accepts it). */
  terrainPrompt?: string;
  /** Behavior profile (id@version, '' = default). */
  profile?: string;
  /** Starter scenario the draft came from, if any. */
  scenario?: string;
};
export const defaultSpendCap = settlementSpendCap;
/** The default cap for a horizon ($25 a century, scaled for extended runs), in dollars. */
export const defaultSpendDollars = (years: number) => defaultSettlementSpendCap(years) / 1_000_000;
export const modelPurposes = ['resident', 'world', 'narrator'] as const satisfies readonly (keyof SettlementModels)[];

export function draftFrom(founders: FounderProfile[], template?: SettlementSetup): SettlementDraft {
  return {
    years: template?.years ?? 25, hazard: template?.hazard ?? 'normal', script: template?.script ?? 'grain-store',
    spendDollars: (template?.spendCap ?? defaultSettlementSpendCap(template?.years ?? 25)) / 1_000_000,
    narrator: template?.narrator ?? false,
    models: { resident: template?.models?.resident ?? '', world: template?.models?.world ?? '', narrator: template?.models?.narrator ?? '' },
    founders: structuredClone(template?.founders ?? founders),
    terrain: template?.terrain ?? '', terrainPrompt: (template as { terrainPrompt?: string } | undefined)?.terrainPrompt ?? '',
    profile: template?.profile ? template.profile.id + '@' + template.profile.version : '', scenario: template?.scenario ?? '',
  };
}
/** Whether the setup contract has a field yet (fields other streams add land at different times). */
export const setupAccepts = (field: string) => Object.hasOwn(settlementSetupSchema.shape, field);
export const founderAccepts = (field: string) => Object.hasOwn(founderProfileSchema.shape, field);
/** Traits as the editor shows them: one "name: description" per line. */
export const traitsText = (traits: Record<string, string> | undefined) => Object.entries(traits ?? {}).map(([name, text]) => name + ': ' + text).join('\n');
export function parseTraits(text: string): Record<string, string> {
  const traits: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf(':');
    const name = (at < 0 ? '' : line.slice(0, at)).trim(), description = (at < 0 ? line : line.slice(at + 1)).trim();
    if (name && description) traits[name.slice(0, 40)] = description.slice(0, 160);
  }
  return traits;
}

const trimmed = (values: string[]) => values.map(value => value.trim()).filter(Boolean);
/** Drops blank rows the editor leaves behind and trims text, so the result can be checked by the contract schema. */
export function cleanFounder(founder: FounderProfile): FounderProfile {
  const traits = (founder as FounderProfile & { traits?: Record<string, string> }).traits;
  return {
    ...(traits && Object.keys(traits).length && founderAccepts('traits') ? { traits } : {}),
    name: founder.name.trim(), age: founder.age, values: trimmed(founder.values), temperament: founder.temperament.trim(),
    skills: founder.skills.map(skill => ({ ...skill, name: skill.name.trim() })).filter(skill => skill.name),
    relationships: founder.relationships.map(({ note, ...relationship }) => note?.trim() ? { ...relationship, note: note.trim() } : relationship),
    household: {
      name: founder.household.name.trim(),
      members: founder.household.members.map(member => ({ ...member, name: member.name.trim() })).filter(member => member.name),
    },
    stocks: Object.fromEntries(Object.entries(founder.stocks).filter(([, amount]) => Number.isFinite(amount))),
  };
}

export function buildSettlementSetup(draft: SettlementDraft, mode: 'scripted' | 'live'): SettlementSetup {
  const [profileId, profileVersion] = (draft.profile ?? '').split('@');
  const prompt = draft.terrainPrompt?.trim();
  return {
    years: draft.years, hazard: draft.hazard, founders: draft.founders.map(cleanFounder),
    ...(draft.terrain ? { terrain: draft.terrain } : {}),
    ...(prompt && mode === 'live' && setupAccepts('terrainPrompt') ? { terrainPrompt: prompt.slice(0, 200) } : {}),
    ...(profileId && profileVersion ? { profile: { id: profileId, version: profileVersion } } : {}),
    ...(draft.scenario ? { scenario: draft.scenario } : {}),
    ...(mode === 'scripted' ? { script: draft.script } : { spendCap: Math.round(draft.spendDollars * 1_000_000), ...chosenModels(draft.models), ...(draft.narrator ? { narrator: true } : {}) }),
  };
}

function chosenModels(models: SettlementDraft['models'] | undefined): { models?: Partial<SettlementModels> } {
  const chosen = Object.fromEntries(Object.entries(models ?? {}).map(([purpose, model]) => [purpose, model.trim()]).filter(([, model]) => model));
  return Object.keys(chosen).length ? { models: chosen } : {};
}

export type SetupCheck = { ok: true; setup: SettlementSetup } | { ok: false; issues: string[] };
export function checkSettlementSetup(setup: SettlementSetup): SetupCheck {
  const parsed = settlementSetupSchema.safeParse(setup);
  if (parsed.success) return { ok: true, setup: parsed.data };
  return { ok: false, issues: parsed.error.issues.map(issue => {
    const [first, index, ...rest] = issue.path;
    const where = first === 'founders' && typeof index === 'number'
      ? (setup.founders[index]?.name.trim() || 'Founder ' + (index + 1)) + (rest.length ? ' · ' + rest.join(' ') : '')
      : issue.path.join(' ');
    return (where ? where + ': ' : '') + issue.message;
  }) };
}

/** Sets one relationship row (one per other seat); a zero score with no note removes the row. */
export function setRelationship(founder: FounderProfile, seat: SeatId, score: number, note?: string): FounderProfile {
  const others = founder.relationships.filter(relationship => relationship.seat !== seat);
  const keep = score !== 0 || !!note;
  const row = note ? { seat, score, note } : { seat, score };
  const relationships = keep ? [...others, row].sort((a, b) => (seatIds as readonly string[]).indexOf(a.seat) - (seatIds as readonly string[]).indexOf(b.seat)) : others;
  return { ...founder, relationships };
}

// ---------------------------------------------------------------- history formatting

/** Seasons are 0-based in the engine clock; the viewer shows them 1-based. */
export const whenLabel = (year: number, season?: number) => 'Year ' + year + (season === undefined ? '' : ' · season ' + (season + 1));
/** "62% success, rolled success", the format the API doc asks for. Null when the line has no odds. */
export function oddsLabel(line: Pick<HistoryLine, 'odds' | 'rolled'>) {
  if (!line.odds && !line.rolled) return null;
  return [line.odds && line.odds.success + '% success', line.rolled && 'rolled ' + line.rolled].filter(Boolean).join(', ');
}
export const conditionLabel = (condition: number) => Math.round(condition * 100) + '% condition';
export const ownerLabel = (owner: { kind: string; id: string }) => owner.id + (owner.kind === 'household' ? ' (household)' : '');

// ---------------------------------------------------------------- custom scenarios saved in this browser

/** A custom scenario as the player saved it: the editor draft under a name. Stored locally only; never sent to a model as text. */
export type SavedScenario = { name: string; saved: string; draft: SettlementDraft };
const scenarioSlot = 'civil:custom-scenarios';
export const savedScenarios = {
  list(): SavedScenario[] {
    try { const raw = JSON.parse(localStorage.getItem(scenarioSlot) ?? '[]'); return Array.isArray(raw) ? raw.filter(item => item && typeof item.name === 'string' && item.draft) : []; }
    catch { return []; }
  },
  save(name: string, draft: SettlementDraft) {
    const list = savedScenarios.list().filter(item => item.name !== name);
    try { localStorage.setItem(scenarioSlot, JSON.stringify([{ name, saved: new Date().toISOString(), draft }, ...list].slice(0, 20))); return true; } catch { return false; }
  },
  remove(name: string) { try { localStorage.setItem(scenarioSlot, JSON.stringify(savedScenarios.list().filter(item => item.name !== name))); } catch { /* Nothing stored. */ } },
};
