// Hub subgraph (Arbitrum Sepolia / Arbitrum One)
const HUB_SUBGRAPH_URL = process.env.NEXT_PUBLIC_SUBGRAPH_URL;

// Per-chain subgraph URLs for spoke chains
const SPOKE_SUBGRAPH_URLS: Record<number, string | undefined> = {
  80002:  process.env.NEXT_PUBLIC_AMOY_SUBGRAPH_URL,
  97:     process.env.NEXT_PUBLIC_BSC_TESTNET_SUBGRAPH_URL,
  84532:  process.env.NEXT_PUBLIC_BASE_SEPOLIA_SUBGRAPH_URL,
  56:     process.env.NEXT_PUBLIC_BSC_SUBGRAPH_URL,
  8453:   process.env.NEXT_PUBLIC_BASE_SUBGRAPH_URL,
  137:    process.env.NEXT_PUBLIC_POLYGON_SUBGRAPH_URL,
};

export function getSubgraphUrl(chainId?: number): string | null {
  if (chainId && chainId in SPOKE_SUBGRAPH_URLS) {
    return SPOKE_SUBGRAPH_URLS[chainId] || null;
  }
  if (HUB_SUBGRAPH_URL) return HUB_SUBGRAPH_URL;
  if (typeof window !== 'undefined') return '/api/subgraph?demo=1';
  return 'http://localhost:3000/api/subgraph?demo=1';
}

interface SubgraphResponse<T> {
  data?: T;
  errors?: Array<{ message: string }>;
}

/**
 * A subgraph that is unreachable fails fast, but one that has accepted the
 * connection and stopped responding would otherwise leave the promise pending
 * forever, so every caller's loading state spins with no way out. Bound it.
 */
const SUBGRAPH_TIMEOUT_MS = 10_000;

async function query<T>(queryString: string, chainId?: number): Promise<T | null> {
  const url = getSubgraphUrl(chainId);
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SUBGRAPH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: queryString }),
      signal: controller.signal,
    });
    if (!res.ok) {
      // 503 means the proxy has no upstream configured, 502 a dead graph-node.
      // Do not try to parse an HTML error page as JSON: treat it as "not indexed".
      console.error(`Subgraph HTTP ${res.status} from ${url}`);
      return null;
    }
    const json: SubgraphResponse<T> = await res.json();
    if (json.errors) {
      console.error('Subgraph errors:', json.errors);
      return null;
    }
    return json.data || null;
  } catch (err) {
    const aborted = err instanceof Error && err.name === 'AbortError';
    console.error(
      aborted
        ? `Subgraph timed out after ${SUBGRAPH_TIMEOUT_MS}ms: ${url}`
        : 'Subgraph fetch error:',
      aborted ? '' : err
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchProtocolMetrics(): Promise<{
  totalValueLocked: string;
  totalPools: string;
  totalStakers: string;
  totalProposals: string;
} | null> {
  return query(`
    {
      protocolMetrics(id: "protocol-metrics") {
        totalValueLocked
        totalPools
        totalStakers
        totalProposals
      }
    }
  `).then((d: any) => d?.protocolMetrics || null);
}

export async function fetchResurgeToken(): Promise<{
  totalSupply: string;
  totalStakedAllPools: string;
  totalRewardsDistributed: string;
} | null> {
  return query(`
    {
      resurgeToken(id: "resurge-token") {
        totalSupply
        totalStakedAllPools
        totalRewardsDistributed
      }
    }
  `).then((d: any) => d?.resurgeToken || null);
}

export interface SubgraphPool {
  id: string;
  deadCoinToken: string;
  poolAddress: string;
  rewardRatePerSecond: string;
  totalStaked: string;
  paused: boolean;
  createdAt: string;
  stakerCount: string;
}

export interface SubgraphPoolWithPosition extends SubgraphPool {
  position?: {
    stakedAmount: string;
    unclaimedRewards: string;
  };
}

/**
 * Returns `null` when the subgraph could not be reached, and `[]` only when it
 * answered with no pools. Callers that render `0`/`0.00%` for a missing row must
 * tell those apart: an unreachable indexer is not an empty pool.
 */
export async function fetchPools(chainId?: number): Promise<SubgraphPool[] | null> {
  return query(`
    {
      stakingPools(first: 100, orderBy: createdAt, orderDirection: desc) {
        id
        deadCoinToken
        poolAddress
        rewardRatePerSecond
        totalStaked
        paused
        createdAt
        stakerCount
      }
    }
  `, chainId).then((d: any) => (d?.stakingPools as SubgraphPool[] | undefined) ?? null);
}

/**
 * Returns `null` when the subgraph could not be reached, and `[]` only when it
 * answered with no pools, for the same reason as `fetchPools`.
 */
export async function fetchPoolsWithUserPosition(userAddress: string, chainId?: number): Promise<SubgraphPoolWithPosition[] | null> {
  return query(`
    {
      stakingPools(first: 100, orderBy: createdAt, orderDirection: desc) {
        id
        deadCoinToken
        poolAddress
        rewardRatePerSecond
        totalStaked
        paused
        createdAt
        stakerCount
      }
    }
  `, chainId).then(async (d: any) => {
    if (!d) return null;
    const pools: SubgraphPoolWithPosition[] = d.stakingPools || [];
    if (userAddress && pools.length > 0) {
      const poolIds = pools.map((p: any) => `"${p.id}"`).join(',');
      const posData: any = await query(`
        {
          stakingPositions(where: { user: "${userAddress.toLowerCase()}", pool_in: [${poolIds}] }) {
            pool { id }
            stakedAmount
            unclaimedRewards
          }
        }
      `, chainId);
      const positions: any[] = posData?.stakingPositions || [];
      const posMap = new Map(positions.map((p: any) => [p.pool.id, p]));
      pools.forEach((pool: SubgraphPoolWithPosition) => {
        pool.position = posMap.get(pool.id);
      });
    }
    return pools;
  });
}

/**
 * `undefined` means the indexer could not be reached, `null` means it answered
 * and has no position for this user, and an object is a real position. Callers
 * must not render the last two the same way: "unknown" is not "empty".
 */
export async function fetchUserPosition(
  userAddress: string,
  poolAddress: string
): Promise<{
  id: string;
  stakedAmount: string;
  unclaimedRewards: string;
} | null | undefined> {
  const lowerUser = userAddress.toLowerCase();
  const lowerPool = poolAddress.toLowerCase();
  return query(`
    {
      stakingPosition(id: "${lowerUser}${lowerPool.slice(2)}") {
        id
        stakedAmount
        unclaimedRewards
        pool { id }
      }
    }
  `).then((d: any) => (d ? d.stakingPosition ?? null : undefined));
}

/**
 * Returns `null` when the subgraph could not be reached, and `[]` only when it
 * answered with no events. An unreachable indexer is not an empty history.
 */
export async function fetchUserStakingHistory(userAddress: string, first: number = 20): Promise<any[] | null> {
  return query(`
    {
      stakingEvents(
        first: ${first},
        orderBy: timestamp,
        orderDirection: desc,
        where: { user: "${userAddress.toLowerCase()}" }
      ) {
        id
        type
        amount
        timestamp
        transactionHash
        pool { id deadCoinToken poolAddress }
      }
    }
  `).then((d: any) => (d ? d.stakingEvents ?? [] : null));
}

export interface SubgraphProposal {
  id: string;
  proposalId: string;
  proposer: string;
  targets: string[];
  values: string[];
  signatures: string[];
  calldatas: string[];
  description: string;
  startBlock: string;
  endBlock: string;
  forVotes: string;
  againstVotes: string;
  abstainVotes: string;
  executed: boolean;
  canceled: boolean;
  queued: boolean;
  eta: string | null;
  createdAt: string;
}

/**
 * Returns `null` when the subgraph could not be reached, and `[]` only when it
 * answered with no proposals. Callers that say "no proposals yet" must tell
 * those apart, or an indexer outage reads as an empty DAO.
 */
export async function fetchProposals(): Promise<SubgraphProposal[] | null> {
  return query(`
    {
      governanceProposals(
        first: 50,
        orderBy: createdAt,
        orderDirection: desc
      ) {
        id
        proposalId
        proposer
        description
        startBlock
        endBlock
        forVotes
        againstVotes
        abstainVotes
        executed
        canceled
        queued
        eta
        createdAt
      }
    }
  `).then((d: any) => (d ? d.governanceProposals ?? [] : null));
}

/**
 * `undefined` means the indexer could not be reached and `null` means the
 * proposal does not exist. The detail page must not call an outage "not found".
 */
export async function fetchProposal(proposalId: string): Promise<SubgraphProposal | null | undefined> {
  return query(`
    {
      governanceProposal(id: "${proposalId}") {
        id
        proposalId
        proposer
        description
        targets
        values
        signatures
        calldatas
        startBlock
        endBlock
        forVotes
        againstVotes
        abstainVotes
        executed
        canceled
        queued
        eta
        createdAt
        receipts {
          id
          voter { id }
          support
          votes
          reason
          timestamp
        }
      }
    }
  `).then((d: any) => (d ? d.governanceProposal ?? null : undefined));
}

export async function fetchUserVotes(userAddress: string): Promise<any[] | null> {
  return query(`
    {
      voteReceipts(
        first: 20,
        orderBy: timestamp,
        orderDirection: desc,
        where: { voter: "${userAddress.toLowerCase()}" }
      ) {
        id
        support
        votes
        reason
        timestamp
        proposal {
          id
          proposalId
          description
        }
      }
    }
  `).then((d: any) => (d ? d.voteReceipts ?? [] : null));
}

export async function fetchUserRewardClaims(userAddress: string, first: number = 20): Promise<any[] | null> {
  return query(`
    {
      rewardClaimEvents(
        first: ${first},
        orderBy: timestamp,
        orderDirection: desc,
        where: { user: "${userAddress.toLowerCase()}" }
      ) {
        id
        amount
        timestamp
        transactionHash
        pool { id deadCoinToken }
      }
    }
  `).then((d: any) => (d ? d.rewardClaimEvents ?? [] : null));
}

export interface SubgraphLegacyClaim {
  id: string;
  sourceChainId: string;
  sourceAddressHash: string;
  evmWallet: { id: string };
  claimType: number;
  confidenceTier: number;
  dormancySeconds: string;
  rewardAmount: string;
  status: string;
  submittedAt: string;
}

/**
 * `undefined` means the indexer could not be reached, `null` means it answered
 * and the claim does not exist. A detail page must not label an outage as
 * "not found".
 */
export async function fetchLegacyClaim(id: string): Promise<SubgraphLegacyClaim | null | undefined> {
  return query(`
    {
      legacyClaim(id: "${id.toLowerCase()}") {
        id
        sourceChainId
        sourceAddressHash
        evmWallet { id }
        claimType
        confidenceTier
        dormancySeconds
        rewardAmount
        status
        submittedAt
      }
    }
  `).then((d: any) => (d ? d.legacyClaim ?? null : undefined));
}

/**
 * Returns `null` when the subgraph could not be reached, and `[]` only when it
 * answered with no claims.
 */
export async function fetchLegacyClaims(first: number = 50): Promise<SubgraphLegacyClaim[] | null> {
  return query(`
    {
      legacyClaims(
        first: ${first},
        orderBy: submittedAt,
        orderDirection: desc
      ) {
        id
        sourceChainId
        sourceAddressHash
        evmWallet { id }
        claimType
        confidenceTier
        dormancySeconds
        rewardAmount
        status
        submittedAt
      }
    }
  `).then((d: any) => (d ? d.legacyClaims ?? [] : null));
}

export async function fetchAllUsers(first: number = 100): Promise<any[] | null> {
  return query(`
    {
      users(first: ${first}, orderBy: stakedBalance, orderDirection: desc) {
        id
        stakedBalance
        totalResurgeEarned
        rewardsClaimed
      }
    }
  `).then((d: any) => (d ? d.users ?? [] : null));
}

/**
 * `undefined` means the indexer could not be reached and `null` means it has no
 * row for this address. The dashboard shows zeros for a real new wallet, so it
 * has to be able to tell an outage apart from an empty account.
 */
export async function fetchUser(userAddress: string): Promise<{
  id: string;
  stakedBalance: string;
  totalResurgeEarned: string;
  rewardsClaimed: string;
  stakingPositions?: Array<{
    stakedAmount: string;
    unclaimedRewards: string;
    pool: { id: string; poolAddress: string; deadCoinToken: string };
  }>;
} | null | undefined> {
  return query(`
    {
      user(id: "${userAddress.toLowerCase()}") {
        id
        stakedBalance
        totalResurgeEarned
        rewardsClaimed
        stakingPositions {
          stakedAmount
          unclaimedRewards
          pool {
            id
            poolAddress
            deadCoinToken
          }
        }
      }
    }
  `).then((d: any) => (d ? d.user ?? null : undefined));
}

export interface ProtocolFeeTreasuryTotal {
  id: string;
  treasury: string;
  totalAmount: string;
  feeCount: string;
  firstPaidAt: string;
  lastPaidAt: string;
}

export interface ProtocolFeePoolTotal {
  id: string;
  totalAmount: string;
  feeCount: string;
  lastPaidAt: string;
  pool: { id: string; poolAddress: string; deadCoinToken: string };
}

export interface ProtocolFeeEventRow {
  id: string;
  amount: string;
  timestamp: string;
  blockNumber: string;
  transactionHash: string;
  treasury: string;
  pool: { id: string; poolAddress: string; deadCoinToken: string };
}

export interface ProtocolFeeConfigData {
  id: string;
  currentBps: string;
  defaultBps: string;
  updatedAt: string;
}

export interface TreasuryData {
  treasuries: ProtocolFeeTreasuryTotal[];
  pools: ProtocolFeePoolTotal[];
  events: ProtocolFeeEventRow[];
  config: ProtocolFeeConfigData | null;
}

/**
 * Treasury totals and recent protocol fee rows, aggregated by the subgraph from
 * `ProtocolFeePaid` / `ProtocolFeeUpdated`. Returns null when the subgraph URL
 * is unavailable or the query fails, so callers can fall back to an honest
 * "not indexed yet" state instead of rendering unverified numbers.
 */
export async function fetchTreasuryData(
  recentFeeCount: number = 25,
  chainId?: number
): Promise<TreasuryData | null> {
  return query(`
    {
      protocolFeeTreasuries(first: 1000, orderBy: totalAmount, orderDirection: desc) {
        id
        treasury
        totalAmount
        feeCount
        firstPaidAt
        lastPaidAt
      }
      protocolFeePools(first: 10, orderBy: totalAmount, orderDirection: desc) {
        id
        totalAmount
        feeCount
        lastPaidAt
        pool {
          id
          poolAddress
          deadCoinToken
        }
      }
      protocolFeePaidEvents(
        first: ${recentFeeCount},
        orderBy: timestamp,
        orderDirection: desc
      ) {
        id
        amount
        timestamp
        blockNumber
        transactionHash
        treasury
        pool {
          id
          poolAddress
          deadCoinToken
        }
      }
      protocolFeeConfig(id: "protocol-fee-config") {
        id
        currentBps
        defaultBps
        updatedAt
      }
    }
  `, chainId).then((d: any) => {
    if (!d) return null;
    return {
      treasuries: d.protocolFeeTreasuries || [],
      pools: d.protocolFeePools || [],
      events: d.protocolFeePaidEvents || [],
      config: d.protocolFeeConfig || null,
    } as TreasuryData;
  });
}
