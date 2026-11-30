import { defaultSettlementSpendCap } from '../contracts/limits.ts';
import { eraYears } from '../contracts/settlement.ts';
import type { BudgetNote, Governor } from '../contracts/settlement.ts';

// Dollar budget for a settlement-v1 run (all amounts in microdollars). Envelopes are flat per
// 25-year era so later generations get as much as the founders. Unspent dollars carry forward,
// an era may borrow up to 25% of the next era's envelope, contested threads and settlement-
// threatening events can draw on a crisis reserve (capped per crisis), and succession and the
// narrator use an exempt pool. Thrift mode starts when an era has spent 80% of what it has.

export type BudgetConfig = { eras: number; envelope: number; reserve: number; reserveCap: number; exempt: number; hardStop: number; borrow: number; thriftAt: number; headroom: number };
export type Spend = Record<string, { spend: number; calls: number }>;
export type Category = { kind: 'normal' } | { kind: 'crisis'; id: string } | { kind: 'exempt' };
export type Decision = { ok: true; bucket: string; pool: 'era' | 'borrowed' | 'reserve' | 'exempt' | 'headroom' } | { ok: false; reason: string };

export function budgetConfig(years: number, spendCap = defaultSettlementSpendCap(years)): BudgetConfig {
  const eras = Math.max(1, Math.ceil(years / eraYears));
  const scale = Math.min(3, years / 100);
  // Plan v3 section 6: $4.25 per era envelope ($17 a century), a $2 crisis reserve, a $1 exempt pool, under the $25 hard stop.
  // The envelopes pay for every adult's yearly review (the people line, G2) on top of seat business: 12 to 20 resident calls a year.
  const config = { eras, envelope: 4_250_000, reserve: Math.round(2_000_000 * Math.max(.25, scale)), reserveCap: 750_000, exempt: Math.round(1_000_000 * Math.max(.25, scale)),
    hardStop: spendCap, borrow: .25, thriftAt: .8, headroom: 0 };
  // Raising the cap above the default hard stop adds spendable headroom once envelopes and reserve are empty.
  config.headroom = Math.max(0, spendCap - Math.max(defaultSettlementSpendCap(years), allocated(config)));
  return config;
}
export const allocated = (config: Pick<BudgetConfig, 'eras' | 'envelope' | 'reserve' | 'exempt'>) => config.eras * config.envelope + config.reserve + config.exempt;
const sum = (spend: Spend, test: (bucket: string) => boolean) => Object.entries(spend).filter(([bucket]) => test(bucket)).reduce((total, [, item]) => total + item.spend, 0);
const eraSpend = (spend: Spend, era: number) => sum(spend, bucket => bucket === 'era-' + era || bucket === 'borrowed-' + era);

/** What era `era` may spend: its envelope plus whatever earlier eras left (or minus what they borrowed). */
export function eraStatus(config: BudgetConfig, spend: Spend, era: number) {
  const clamped = Math.min(era, config.eras - 1);
  let carry = 0;
  for (let index = 0; index < clamped; index++) carry += config.envelope - eraSpend(spend, index);
  const available = config.envelope + carry;
  const spent = eraSpend(spend, clamped);
  const borrowable = clamped < config.eras - 1 ? config.envelope * config.borrow : 0;
  return { era: clamped, available, spent, remaining: available - spent, borrowable, thrift: spent >= config.thriftAt * available };
}
export function planCall(config: BudgetConfig, spend: Spend, era: number, category: Category, estimate: number): Decision {
  const total = sum(spend, () => true);
  if (total + estimate > config.hardStop) return { ok: false, reason: 'The run’s dollar cap is reached.' };
  const status = eraStatus(config, spend, era);
  if (category.kind === 'exempt' && sum(spend, bucket => bucket === 'exempt') + estimate <= config.exempt) return { ok: true, bucket: 'exempt', pool: 'exempt' };
  if (status.remaining >= estimate) return { ok: true, bucket: 'era-' + status.era, pool: 'era' };
  if (status.remaining + status.borrowable >= estimate) return { ok: true, bucket: 'borrowed-' + status.era, pool: 'borrowed' };
  if (category.kind === 'crisis') {
    const reserveUsed = sum(spend, bucket => bucket.startsWith('reserve:'));
    const crisisUsed = sum(spend, bucket => bucket === 'reserve:' + category.id);
    if (reserveUsed + estimate <= config.reserve && crisisUsed + estimate <= config.reserveCap) return { ok: true, bucket: 'reserve:' + category.id, pool: 'reserve' };
  }
  if (sum(spend, bucket => bucket === 'headroom') + estimate <= config.headroom) return { ok: true, bucket: 'headroom', pool: 'headroom' };
  return { ok: false, reason: 'Era ' + status.era + '’s dollar envelope' + (category.kind === 'crisis' ? ' and the crisis reserve are' : ' is') + ' spent. Raise the run’s dollar cap to resume.' };
}

// ---------------------------------------------------------------- pacing governor

/** Consequential thread rounds a season may run once its allowance is short. */
export const consequentialPerSeason = 2;
/** Cost per resident call assumed before any call has been measured (microdollars). */
export const defaultCallCost = 6_000;

/**
 * The season's allowance of resident calls: the era's remaining dollars spread evenly over the era's remaining
 * seasons, at the measured cost per resident call (all spend divided by resident calls, so world calls are paid for
 * too). Unused allowance carries one season forward (see nextGovernor), so a busy season can borrow from a quiet one.
 */
export function seasonAllowance(config: BudgetConfig, spend: Spend, era: number, minute: number, horizon: number, costPerCall: number) {
  const status = eraStatus(config, spend, era);
  const end = status.era >= config.eras - 1 ? horizon : Math.min(horizon, (status.era + 1) * eraYears * 4);
  const seasonsLeft = Math.max(1, end - minute);
  // Never more than twice the era's even pace, so the dollars left late in an era cannot all go to one season.
  const eraSeasons = Math.max(1, end - Math.min(end, status.era * eraYears * 4));
  const ceiling = Math.max(1, Math.floor(2 * config.envelope / eraSeasons / Math.max(1, costPerCall)));
  const eraPace = Math.floor(Math.max(0, status.remaining) / seasonsLeft / Math.max(1, costPerCall));
  // A hard stop below the allocation (a small study cap) is paced too: 95% of what is left under it, over the run's remaining seasons.
  const total = Object.values(spend).reduce((sum, item) => sum + item.spend, 0);
  const runPace = Math.floor(Math.max(0, .95 * config.hardStop - total) / Math.max(1, horizon - minute) / Math.max(1, costPerCall));
  const allowance = Math.min(ceiling, eraPace, runPace);
  return { allowance, exhausted: status.remaining < costPerCall, status, seasonsLeft };
}
/** The governor for the season at `minute`: unchanged within a season, rolled (with modest carry-over) at a new one. */
export function nextGovernor(previous: Governor | undefined, note: BudgetNote | undefined, minute: number): Governor | undefined {
  if (!note || note.allowance === undefined) return previous;
  if (previous && previous.season === minute) return previous;
  const allowance = note.exhausted ? 0 : note.allowance;
  const carry = previous ? Math.max(0, Math.min(allowance, previous.allowance + previous.bank - previous.used)) : 0;
  const base: Governor = previous ?? { season: minute, allowance: 0, bank: 0, used: 0, consequential: 0, exhausted: false, seasons: 0, allowanceTotal: 0, allowanceMin: allowance, allowanceMax: allowance,
    deferrals: 0, thriftSeasons: 0, rationedSeasons: 0, exhaustedSeasons: 0, reviewsSkipped: 0, rationed: false };
  return { ...base, season: minute, allowance, bank: carry, used: 0, consequential: 0, exhausted: !!note.exhausted, rationed: false,
    seasons: base.seasons + 1, allowanceTotal: base.allowanceTotal + allowance, allowanceMin: Math.min(base.allowanceMin, allowance), allowanceMax: Math.max(base.allowanceMax, allowance),
    thriftSeasons: base.thriftSeasons + (note.thrift || note.exhausted ? 1 : 0), exhaustedSeasons: base.exhaustedSeasons + (note.exhausted ? 1 : 0) };
}
