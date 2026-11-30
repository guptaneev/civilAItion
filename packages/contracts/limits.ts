export const requestLimits = {
  run: 10000, installation: 5000, defaultRun: 250, spend: 5_000_000,
  maxInstallation: 20_000, maxSpend: 100_000_000,
} as const;
export const maxSceneRevision = 2400;
export const chronicleYearMinutes = 365 * 1440;
/** Ledger purposes counted against a run's non-resident allowance (shared by the store and the provider shapes). */
export const nonResidentPurposes = ['referee', 'event', 'rule', 'audit', 'world', 'narrator'] as const;
/** Default settlement-v1 hard stop per run, in microdollars ($25). Envelopes allocate $18, leaving $7 of headroom. */
export const settlementSpendCap = 25_000_000;
/** Default hard stop for a horizon: $25 a century, scaled up for extended (up to 300-year) runs, within the installation maximum. */
export const defaultSettlementSpendCap = (years: number) => Math.min(requestLimits.maxSpend, Math.round(settlementSpendCap * Math.max(1, years / 100)));
