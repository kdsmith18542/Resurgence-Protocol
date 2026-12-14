export const CONTRACTS: Record<number, {
  ResurgeToken: string;
  RewardDistributor: string;
  StakingPoolManager: string;
  ResurgenceGovernance: string;
  ResurgenceTimelockController: string;
  CrossChainSender: string;
  CrossChainReceiver: string;
  NonEvmStakingPool: string;
  LegacyClaimRegistry?: string;
  DormancyRewardController?: string;
  SP1DormancyVerifier?: string;
  SP1DormancyVerifierV2?: string;
  ResurgeVesting?: string;
  ResurgeStakingPool?: string;
}> = {
  137: {
    ResurgeToken: process.env.NEXT_PUBLIC_RESURGE_TOKEN_ADDRESS || '',
    RewardDistributor: process.env.NEXT_PUBLIC_REWARD_DISTRIBUTOR_ADDRESS || '',
    StakingPoolManager: process.env.NEXT_PUBLIC_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: process.env.NEXT_PUBLIC_GOVERNANCE_ADDRESS || '',
    ResurgenceTimelockController: process.env.NEXT_PUBLIC_TIMELOCK_ADDRESS || '',
    CrossChainSender: process.env.NEXT_PUBLIC_POLYGON_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: process.env.NEXT_PUBLIC_LEGACY_CLAIM_REGISTRY_ADDRESS || '',
  },
  80002: {
    ResurgeToken: process.env.NEXT_PUBLIC_AMOY_RESURGE_TOKEN_ADDRESS || process.env.NEXT_PUBLIC_RESURGE_TOKEN_ADDRESS || '',
    RewardDistributor: process.env.NEXT_PUBLIC_AMOY_REWARD_DISTRIBUTOR_ADDRESS || process.env.NEXT_PUBLIC_REWARD_DISTRIBUTOR_ADDRESS || '',
    StakingPoolManager: process.env.NEXT_PUBLIC_AMOY_STAKING_POOL_MANAGER_ADDRESS || process.env.NEXT_PUBLIC_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: process.env.NEXT_PUBLIC_AMOY_GOVERNANCE_ADDRESS || process.env.NEXT_PUBLIC_GOVERNANCE_ADDRESS || '',
    ResurgenceTimelockController: process.env.NEXT_PUBLIC_AMOY_TIMELOCK_ADDRESS || process.env.NEXT_PUBLIC_TIMELOCK_ADDRESS || '',
    CrossChainSender: process.env.NEXT_PUBLIC_AMOY_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: process.env.NEXT_PUBLIC_LEGACY_CLAIM_REGISTRY_ADDRESS || '',
  },
  31337: {
    ResurgeToken: process.env.NEXT_PUBLIC_RESURGE_TOKEN_ADDRESS || '0xe7f1725E7734CE288F8367e1Bb143E90bb3F0512',
    RewardDistributor: process.env.NEXT_PUBLIC_REWARD_DISTRIBUTOR_ADDRESS || '0xDc64a140Aa3E981100a9becA4E685f962f0cF6C9',
    StakingPoolManager: process.env.NEXT_PUBLIC_STAKING_POOL_MANAGER_ADDRESS || '0x2279B7A0a67DB372996a5FaB50D91eAA73d2eBe6',
    ResurgenceGovernance: process.env.NEXT_PUBLIC_GOVERNANCE_ADDRESS || '0xA51c1fc2f0D1a1b8494Ed1FE312d7C3a78Ed91C0',
    ResurgenceTimelockController: process.env.NEXT_PUBLIC_TIMELOCK_ADDRESS || '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0',
    CrossChainSender: '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: process.env.NEXT_PUBLIC_LEGACY_CLAIM_REGISTRY_ADDRESS || '',
  },
  42161: {
    ResurgeToken: process.env.NEXT_PUBLIC_ARBITRUM_RESURGE_TOKEN_ADDRESS || process.env.NEXT_PUBLIC_RESURGE_TOKEN_ADDRESS || '',
    RewardDistributor: process.env.NEXT_PUBLIC_ARBITRUM_REWARD_DISTRIBUTOR_ADDRESS || process.env.NEXT_PUBLIC_REWARD_DISTRIBUTOR_ADDRESS || '',
    StakingPoolManager: process.env.NEXT_PUBLIC_ARBITRUM_STAKING_POOL_MANAGER_ADDRESS || process.env.NEXT_PUBLIC_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: process.env.NEXT_PUBLIC_ARBITRUM_GOVERNANCE_ADDRESS || process.env.NEXT_PUBLIC_GOVERNANCE_ADDRESS || '',
    ResurgenceTimelockController: process.env.NEXT_PUBLIC_ARBITRUM_TIMELOCK_ADDRESS || process.env.NEXT_PUBLIC_TIMELOCK_ADDRESS || '',
    CrossChainSender: '',
    CrossChainReceiver: process.env.NEXT_PUBLIC_ARBITRUM_CROSS_CHAIN_RECEIVER_ADDRESS || '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: process.env.NEXT_PUBLIC_LEGACY_CLAIM_REGISTRY_ADDRESS || '',
  },
  421614: {
    // Fresh hub (2026-12-13). These are testnet rehearsals; mainnet 42161 stays env-only.
    ResurgeToken: process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_RESURGE_TOKEN_ADDRESS || process.env.NEXT_PUBLIC_RESURGE_TOKEN_ADDRESS || '0x235dc81977E6293e0F4a5A57E7f52bE064c9397c',
    RewardDistributor: process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_REWARD_DISTRIBUTOR_ADDRESS || process.env.NEXT_PUBLIC_REWARD_DISTRIBUTOR_ADDRESS || '0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8',
    StakingPoolManager: process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_STAKING_POOL_MANAGER_ADDRESS || process.env.NEXT_PUBLIC_STAKING_POOL_MANAGER_ADDRESS || '0x94016FA59457705fEBeEDf2D2872d6ea14216417',
    ResurgenceGovernance: process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_GOVERNANCE_ADDRESS || process.env.NEXT_PUBLIC_GOVERNANCE_ADDRESS || '0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3',
    ResurgenceTimelockController: process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_TIMELOCK_ADDRESS || process.env.NEXT_PUBLIC_TIMELOCK_ADDRESS || '0xe404D4A415b956804383b0252C56C4aC8Fd7792B',
    CrossChainSender: '',
    CrossChainReceiver: process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_CROSS_CHAIN_RECEIVER_ADDRESS || '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_NON_EVM_POOL_ADDRESS || process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '0x82EC59470C18b2293A6F6Ea4A296626Cd07435EC',
    LegacyClaimRegistry: process.env.NEXT_PUBLIC_LEGACY_CLAIM_REGISTRY_ADDRESS || '0x6fa40E3c126cF2D4d10a4ce46c9093378539303E',
    DormancyRewardController: process.env.NEXT_PUBLIC_DORMANCY_REWARD_CONTROLLER_ADDRESS || '0x381866a63B43918B968ddF2F659abbe9c72919aB',
    SP1DormancyVerifier: process.env.NEXT_PUBLIC_SP1_DORMANCY_VERIFIER_ADDRESS || '0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F',
    SP1DormancyVerifierV2: process.env.NEXT_PUBLIC_SP1_DORMANCY_VERIFIER_V2_ADDRESS || '0x22C9ba523096F232ed5bC7130B240f461F90FD6E',
    ResurgeVesting: process.env.NEXT_PUBLIC_RESURGE_VESTING_ADDRESS || '0xC72576ba6f4B3032B9D5ed613026dDBd4781f291',
    ResurgeStakingPool: process.env.NEXT_PUBLIC_RESURGE_STAKING_POOL_ADDRESS || '0xe0bD7c128E875fdE3B6c72C1cdC8f194feeF6018',
  },
  10: {
    ResurgeToken: process.env.NEXT_PUBLIC_OPTIMISM_RESURGE_TOKEN_ADDRESS || process.env.NEXT_PUBLIC_RESURGE_TOKEN_ADDRESS || '',
    RewardDistributor: process.env.NEXT_PUBLIC_OPTIMISM_REWARD_DISTRIBUTOR_ADDRESS || process.env.NEXT_PUBLIC_REWARD_DISTRIBUTOR_ADDRESS || '',
    StakingPoolManager: process.env.NEXT_PUBLIC_OPTIMISM_STAKING_POOL_MANAGER_ADDRESS || process.env.NEXT_PUBLIC_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: process.env.NEXT_PUBLIC_OPTIMISM_GOVERNANCE_ADDRESS || process.env.NEXT_PUBLIC_GOVERNANCE_ADDRESS || '',
    ResurgenceTimelockController: process.env.NEXT_PUBLIC_OPTIMISM_TIMELOCK_ADDRESS || process.env.NEXT_PUBLIC_TIMELOCK_ADDRESS || '',
    CrossChainSender: process.env.NEXT_PUBLIC_OPTIMISM_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: process.env.NEXT_PUBLIC_LEGACY_CLAIM_REGISTRY_ADDRESS || '',
  },
  // Tier 1 spoke chains (StakingPoolManager + CrossChainSender; hub contracts empty)
  56: {
    ResurgeToken: '',
    RewardDistributor: '',
    StakingPoolManager: process.env.NEXT_PUBLIC_BSC_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: '',
    ResurgenceTimelockController: '',
    CrossChainSender: process.env.NEXT_PUBLIC_BSC_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: '',
  },
  97: {
    ResurgeToken: '',
    RewardDistributor: '',
    StakingPoolManager: process.env.NEXT_PUBLIC_BSC_TESTNET_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: '',
    ResurgenceTimelockController: '',
    CrossChainSender: process.env.NEXT_PUBLIC_BSC_TESTNET_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: '',
  },
  8453: {
    ResurgeToken: '',
    RewardDistributor: '',
    StakingPoolManager: process.env.NEXT_PUBLIC_BASE_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: '',
    ResurgenceTimelockController: '',
    CrossChainSender: process.env.NEXT_PUBLIC_BASE_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: '',
  },
  84532: {
    ResurgeToken: '',
    RewardDistributor: '',
    StakingPoolManager: process.env.NEXT_PUBLIC_BASE_SEPOLIA_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: '',
    ResurgenceTimelockController: '',
    CrossChainSender: process.env.NEXT_PUBLIC_BASE_SEPOLIA_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
  },
  // Tier 2 spoke chains
  1: {
    ResurgeToken: '',
    RewardDistributor: '',
    StakingPoolManager: process.env.NEXT_PUBLIC_ETHEREUM_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: '',
    ResurgenceTimelockController: '',
    CrossChainSender: process.env.NEXT_PUBLIC_ETHEREUM_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: '',
  },
  11155111: {
    ResurgeToken: '',
    RewardDistributor: '',
    StakingPoolManager: process.env.NEXT_PUBLIC_SEPOLIA_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: '',
    ResurgenceTimelockController: '',
    CrossChainSender: process.env.NEXT_PUBLIC_SEPOLIA_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: '',
  },
  43114: {
    ResurgeToken: '',
    RewardDistributor: '',
    StakingPoolManager: process.env.NEXT_PUBLIC_AVALANCHE_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: '',
    ResurgenceTimelockController: '',
    CrossChainSender: process.env.NEXT_PUBLIC_AVALANCHE_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: '',
  },
  43113: {
    ResurgeToken: '',
    RewardDistributor: '',
    StakingPoolManager: process.env.NEXT_PUBLIC_AVALANCHE_FUJI_STAKING_POOL_MANAGER_ADDRESS || '',
    ResurgenceGovernance: '',
    ResurgenceTimelockController: '',
    CrossChainSender: process.env.NEXT_PUBLIC_AVALANCHE_FUJI_CROSS_CHAIN_SENDER_ADDRESS || '',
    CrossChainReceiver: '',
    NonEvmStakingPool: process.env.NEXT_PUBLIC_NON_EVM_POOL_ADDRESS || '',
    LegacyClaimRegistry: '',
  },
};

export function getContractAddress(chainId: number, name: keyof typeof CONTRACTS[137]): string {
  return CONTRACTS[chainId]?.[name] || '';
}

export function isSpokeChain(chainId: number): boolean {
  const c = CONTRACTS[chainId];
  return !!c && !c.RewardDistributor && !!c.StakingPoolManager;
}

export function isHubChain(chainId: number): boolean {
  const c = CONTRACTS[chainId];
  return !!c && !!c.RewardDistributor;
}

export const SUPPORTED_CHAINS = [
  1, 11155111,        // Ethereum Mainnet, Sepolia
  10, 11155420,       // Optimism, Optimism Sepolia
  56, 97,             // BSC Mainnet, BSC Testnet
  137, 80002,         // Polygon, Amoy
  8453, 84532,        // Base, Base Sepolia
  42161, 421614,      // Arbitrum, Arbitrum Sepolia (hub)
  43114, 43113,       // Avalanche, Fuji
  31337,              // Hardhat Local
] as const;

export const CHAIN_NAMES: Record<number, string> = {
  1: 'Ethereum Mainnet',
  11155111: 'Sepolia',
  10: 'Optimism',
  11155420: 'Optimism Sepolia',
  56: 'BNB Chain',
  97: 'BSC Testnet',
  137: 'Polygon',
  80002: 'Amoy Testnet',
  8453: 'Base',
  84532: 'Base Sepolia',
  42161: 'Arbitrum One',
  421614: 'Arbitrum Sepolia',
  43114: 'Avalanche C-Chain',
  43113: 'Avalanche Fuji',
  31337: 'Hardhat Local',
};

/** Explorer base for a chain; testnet links go to Sepolia Arbiscan, not mainnet. */
export function explorerAddressUrl(chainId: number, address: string): string {
  if (!address) return '';
  if (chainId === 421614) return `https://sepolia.arbiscan.io/address/${address}`;
  if (chainId === 42161) return `https://arbiscan.io/address/${address}`;
  if (chainId === 80002) return `https://amoy.polygonscan.com/address/${address}`;
  if (chainId === 84532) return `https://sepolia.basescan.org/address/${address}`;
  if (chainId === 11155111) return `https://sepolia.etherscan.io/address/${address}`;
  return '';
}
