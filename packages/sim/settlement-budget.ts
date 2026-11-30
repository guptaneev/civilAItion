import { defaultSettlementSpendCap } from '../contracts/limits.ts';
import { eraYears } from '../contracts/settlement.ts';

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
  const config = { eras, envelope: 3_500_000, reserve: Math.round(3_000_000 * Math.max(.25, scale)), reserveCap: 750_000, exempt: Math.round(1_000_000 * Math.max(.25, scale)),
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
