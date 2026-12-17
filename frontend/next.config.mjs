// Mainnet builds must not silently fall back to the testnet hub. Since
// NEXT_PUBLIC_DEFAULT_CHAIN_ID selects the chain wagmi starts on, a build that
// targets Arbitrum One needs the Arbitrum One hub addresses (unprefixed keys
// feed only 421614 and 31337; see src/lib/contracts.ts).
const MAINNET_HUB_KEYS = [
  'NEXT_PUBLIC_ARBITRUM_RESURGE_TOKEN_ADDRESS',
  'NEXT_PUBLIC_ARBITRUM_TIMELOCK_ADDRESS',
  'NEXT_PUBLIC_ARBITRUM_REWARD_DISTRIBUTOR_ADDRESS',
  'NEXT_PUBLIC_ARBITRUM_STAKING_POOL_MANAGER_ADDRESS',
  'NEXT_PUBLIC_ARBITRUM_RESURGE_STAKING_POOL_ADDRESS',
  'NEXT_PUBLIC_ARBITRUM_GOVERNANCE_ADDRESS',
  'NEXT_PUBLIC_ARBITRUM_NON_EVM_POOL_ADDRESS',
  'NEXT_PUBLIC_ARBITRUM_LEGACY_CLAIM_REGISTRY_ADDRESS',
  'NEXT_PUBLIC_ARBITRUM_RESURGE_VESTING_ADDRESS',
  'NEXT_PUBLIC_ARBITRUM_DORMANCY_REWARD_CONTROLLER_ADDRESS',
];

if (process.env.NEXT_PUBLIC_DEFAULT_CHAIN_ID?.trim() === '42161') {
  const missing = MAINNET_HUB_KEYS.filter((key) => !process.env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Mainnet frontend build (NEXT_PUBLIC_DEFAULT_CHAIN_ID=42161) is missing required hub address variables: ` +
        `${missing.join(', ')}. Set the NEXT_PUBLIC_ARBITRUM_*_ADDRESS keys for Arbitrum One; ` +
        `the unprefixed testnet fallbacks are intentionally ignored on mainnet.`
    );
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
};

export default nextConfig;
