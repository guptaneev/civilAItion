import { planModel } from '../../packages/agency/claude-plan.ts';
import type { PlanOptions } from '../../packages/agency/claude-plan.ts';
import type { SettlementModels } from '../../packages/contracts/settlement.ts';

const purposes = ['resident', 'reply', 'world', 'narrator'] as const;
/**
 * The models a study names per purpose: `--models resident=sonnet,world=haiku,narrator=haiku`, over the environment
 * (CIVIL_MODEL_RESIDENT, CIVIL_MODEL_REPLY, CIVIL_MODEL_WORLD, CIVIL_MODEL_NARRATOR). Claude aliases become full ids.
 */
export function parseModels(text: string | undefined, env: NodeJS.ProcessEnv = process.env): Partial<SettlementModels> {
  const models: Partial<SettlementModels> = {};
  for (const purpose of purposes) { const named = env['CIVIL_MODEL_' + purpose.toUpperCase()]?.trim(); if (named) models[purpose] = planModel(named) ?? named; }
  for (const entry of (text ?? '').split(',').map(item => item.trim()).filter(Boolean)) {
    const [purpose, name] = entry.split('=').map(item => item.trim());
    if (!purposes.includes(purpose as typeof purposes[number]) || !name) throw new Error('--models takes purpose=model pairs: resident, reply, world or narrator.');
    models[purpose as typeof purposes[number]] = planModel(name) ?? name;
  }
  return models;
}
export const usesPlan = (models: Partial<SettlementModels>) => Object.values(models).some(name => !!name && !!planModel(name));
/** Whether every purpose is on a Claude model, so a study needs no OpenAI key. */
export const onlyPlan = (models: Partial<SettlementModels>) => (['resident', 'world', 'narrator'] as const).every(purpose => !!models[purpose] && !!planModel(models[purpose]!)) && (!models.reply || !!planModel(models.reply));
/** Plan settings for a study: the call log sits beside the database; CIVIL_PLAN_CONCURRENCY sets the calls in flight (default 4). */
export const planFromEnvironment = (database: string | undefined): PlanOptions => ({ parallel: Number(process.env.CIVIL_PLAN_CONCURRENCY) || undefined,
  log: database && database !== ':memory:' ? database.replace(/\.sqlite$/, '') + '.plan.jsonl' : undefined });
