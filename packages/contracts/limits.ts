export const requestLimits = {
  run: 10000, installation: 5000, defaultRun: 250, spend: 5_000_000,
  maxInstallation: 20_000, maxSpend: 100_000_000,
} as const;
export const maxSceneRevision = 2400;
export const chronicleYearMinutes = 365 * 1440;
/** Ledger purposes counted against a run's non-resident allowance (shared by the store and the provider shapes). */
export const nonResidentPurposes = ['referee', 'event', 'rule', 'audit', 'world', 'narrator'] as const;
/** Default settlement-v1 hard stop per run, in microdollars ($20). */
export const settlementSpendCap = 20_000_000;
