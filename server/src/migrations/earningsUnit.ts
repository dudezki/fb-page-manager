/**
 * Earnings were stored 100 times too high: Facebook's `microAmount` is a millionth of a cent and was read as a
 * millionth of a dollar (see facebook/earnings.ts). Every stored amount is divided by 100 once, so the figures are
 * right before each Page's next sync rewrites its last 90 days. Runs once, like every migration.
 */
export const earningsUnitMigration = `
UPDATE page_earnings SET amount = amount / 100;
UPDATE posts SET earnings = earnings / 100 WHERE earnings IS NOT NULL;
`;
