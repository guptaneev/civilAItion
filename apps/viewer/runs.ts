import type { Run } from '../../packages/contracts/index.ts';

/**
 * Which save the viewer opens first: the one this tab last had open (if it still exists), else the newest
 * settlement-v1 run, else the fixture demo, else the newest save of any kind. A legacy save never wins over a
 * settlement run unless the tab had it open.
 */
export function defaultSave(saves: Pick<Run, 'id' | 'engine' | 'created'>[], stored?: string | null, demo?: string | null) {
  if (stored && saves.some(run => run.id === stored)) return stored;
  const settlements = saves.filter(run => run.engine === 'settlement-v1').sort((a, b) => Date.parse(b.created) - Date.parse(a.created));
  const newest = settlements.find(run => run.id !== demo) ?? settlements[0];
  return newest?.id ?? (demo && saves.some(run => run.id === demo) ? demo : null) ?? saves[0]?.id ?? '';
}
