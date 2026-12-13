export function truncateAddress(address: string): string {
  if (!address) return '';
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function formatTokenAmount(amount: bigint, decimals: number = 18): string {
  const value = Number(amount) / 10 ** decimals;
  if (value === 0) return '0';
  if (value < 0.0001) return '<0.0001';
  if (value < 1) return value.toFixed(4);
  if (value < 1000) return value.toFixed(2);
  if (value < 1000000) return `${(value / 1000).toFixed(2)}K`;
  if (value < 1000000000) return `${(value / 1000000).toFixed(2)}M`;
  return `${(value / 1000000000).toFixed(2)}B`;
}

export function formatUSD(value: number): string {
  if (value === 0) return '$0.00';
  if (value < 0.01) return '<$0.01';
  return `$${value.toFixed(2)}`;
}

/** Label to render next to every pool APR value. */
export const TOKEN_APR_LABEL = 'Token APR';

/**
 * Help text that must sit next to a rendered APR.
 * RESURGE has no listed USD price pre-launch, so an APR can only ever be a
 * RESURGE-denominated rate — never a dollar yield.
 */
export const TOKEN_APR_NOTE = 'Paid in RESURGE — not a USD yield';

/**
 * Sanity bound for a token-denominated APR. Anything above this (1e9% = 10
 * million x per year) can only come from a dust-sized pool or a mis-set reward
 * rate, so we return 0 instead of rendering a fantasy number.
 */
export const MAX_REASONABLE_APR = 1_000_000_000;

/**
 * Token-denominated APR: (rewardRatePerSecond * 86400 * 365 / totalStaked) * 100.
 *
 * Both arguments are raw on-chain units, so the result is the yearly RESURGE
 * reward rate as a percentage of the RESURGE-equivalent stake. It is NOT a USD
 * rate: RESURGE is unlisted pre-launch, so this value is never multiplied by a
 * token price anywhere in the UI.
 *
 * The division stays in integer (bigint) space until the final Number
 * conversion, so precision is not lost on large rates. Returns 0 for zero
 * stake, zero rate, and for non-finite / absurd results (e.g. a tiny
 * totalStaked making the ratio explode, or an overflowing conversion).
 */
export function formatAPR(ratePerSecond: bigint, totalStaked: bigint): number {
  if (ratePerSecond <= 0n || totalStaked <= 0n) return 0;
  const rewardsPerYear = ratePerSecond * 365n * 86400n;
  // Basis points (1 bps = 0.01%) keep the division in integer space.
  const aprBps = (rewardsPerYear * 10_000n) / totalStaked;
  const apr = Number(aprBps) / 100;
  if (!Number.isFinite(apr)) return 0;
  if (apr > MAX_REASONABLE_APR) return 0;
  return apr;
}

export function shortenProposalId(id: string): string {
  return `${id.slice(0, 10)}...${id.slice(-6)}`;
}

export function proposalStateLabel(state: number): string {
  const labels = ['Pending', 'Active', 'Canceled', 'Defeated', 'Succeeded', 'Queued', 'Expired', 'Executed'];
  return labels[state] || 'Unknown';
}
