import type { Journal } from './journal.ts';
import type { World } from '../contracts/index.ts';

export function storageLimit(world: World, site: string) {
  return world.sites[site].storage + Object.values(world.projects)
    .filter(project => project.site === site && project.stage === 'completed')
    .reduce((sum, project) => sum + (project.experiment?.storage?.observed ?? 0), 0);
}

// Growth accrues at scenario clock boundaries and joins the next already scheduled scene.
export function recoverResources(journal: Journal, previousMinute: number) {
  const { minute, sites, lots } = journal.world;
  for (const lot of Object.values(lots)) {
    const recovery = lot.recovery;
    if (!recovery) continue;
    const ticks = Math.floor(minute / recovery.interval) - Math.floor(previousMinute / recovery.interval);
    const occupied = Object.values(journal.world.lots).filter(other => other.site === lot.site)
      .reduce((sum, other) => sum + other.quantity, 0);
    const reserved = Object.values(journal.world.projects).filter(project => project.stage === 'working')
      .flatMap(project => project.reserved).filter(item => item.lot && lots[item.lot]?.site === lot.site)
      .reduce((sum, item) => sum + item.quantity, 0);
    const quantity = Math.min(ticks * recovery.quantity, recovery.capacity - lot.quantity, storageLimit(journal.world, lot.site) - occupied - reserved);
    if (quantity <= 0) continue;
    journal.emit({ category: 'world', title: 'Local stock regenerated', detail: sites[lot.site].name + ' regained ' + quantity + ' ' + lot.material + '.',
      subject: lot.id }, draft => {
      draft.lots[lot.id].quantity += quantity;
      const recovered = draft.totals.recovered ??= {};
      recovered[lot.material] = (recovered[lot.material] ?? 0) + quantity;
    });
  }
}
