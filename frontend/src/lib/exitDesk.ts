/**
 * Exit desk launch values, mirrored from docs/exit-desk-launch-values.md and
 * scripts/exitDesk/params.arbitrum.js for display only. The desk is not deployed yet;
 * once it is, the page should read these from the contract (quoteFee, quotePrice).
 */
export const EXIT_DESK = {
  /** Sale price per token, in US cents (paid in native USDC). */
  priceCents: 1,
  /** Fee for the first token in a sale, in US cents. */
  firstFeeCents: 300,
  /** Fee for each further token in the same sale, in US cents. */
  extraFeeCents: 100,
  /** The same fees when paid in ETH. */
  firstFeeEth: 0.002,
  extraFeeEth: 0.0007,
  /** No vote can raise either fee above this, in US cents. */
  feeCapCents: 1000,
  maxTokensPerSale: 25,
  maxLotsPerTokenPerDay: 500,
} as const;

export function quoteSale(count: number) {
  const n = Math.max(0, Math.min(EXIT_DESK.maxTokensPerSale, Math.floor(count)));
  if (n === 0) return { n, receivedCents: 0, feeCents: 0, netCents: 0, feeEth: 0 };
  const receivedCents = n * EXIT_DESK.priceCents;
  const feeCents = EXIT_DESK.firstFeeCents + EXIT_DESK.extraFeeCents * (n - 1);
  const feeEth = EXIT_DESK.firstFeeEth + EXIT_DESK.extraFeeEth * (n - 1);
  return { n, receivedCents, feeCents, netCents: feeCents - receivedCents, feeEth };
}

export function formatCents(cents: number) {
  return `$${(cents / 100).toFixed(2)}`;
}
