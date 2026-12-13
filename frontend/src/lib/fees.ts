// Mirrors the defaults in contracts/DeadCoinStakingPool.sol (read-only reference):
//   initialize() sets protocolFeeBps = 1000 (10%)
//   setProtocolFee() reverts when _newFeeBps > 3000 (30% cap)
// The fee is minted to the treasury on claim and only applies to dead-coin pools.
export const PROTOCOL_FEE_BPS_DEFAULT = 1000n;
export const PROTOCOL_FEE_BPS_CAP = 3000n;

/** Render basis points as a percentage string: 1000n -> "10%", 3000n -> "30%". */
export function formatBpsPercent(bps: bigint): string {
  return `${Number(bps) / 100}%`;
}
