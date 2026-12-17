'use client';
import { useAccount, useChainId, useReadContracts } from 'wagmi';
import { useState, useEffect, useMemo } from 'react';
import { PoolInfo } from '@/types';
import PoolCard from '@/components/PoolCard';
import StakeModal from '@/components/StakeModal';
import UnstakeModal from '@/components/UnstakeModal';
import ClaimModal from '@/components/ClaimModal';
import { LoadingSpinner } from '@/components/StateComponents';
import { useErc20Balance } from '@/hooks/useTokenData';
import { ABIS } from '@/lib/abis';
import { formatAPR } from '@/lib/utils';
import { fetchPoolsWithUserPosition, getSubgraphUrl } from '@/lib/graphql';
import { isSpokeChain, CHAIN_NAMES } from '@/lib/contracts';
import { requestWalletConnect } from '@/lib/walletPrompt';
import BeforeYouStake from '@/components/BeforeYouStake';

export default function PoolsPage() {
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const [stakePool, setStakePool] = useState<PoolInfo | null>(null);
  const [unstakePool, setUnstakePool] = useState<PoolInfo | null>(null);
  const [claimPool, setClaimPool] = useState<PoolInfo | null>(null);
  const [pools, setPools] = useState<PoolInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [indexUnavailable, setIndexUnavailable] = useState(false);

  const isSpoke = isSpokeChain(chainId);
  const subgraphAvailable = !!getSubgraphUrl(chainId);
  const chainName = CHAIN_NAMES[chainId] ?? `Chain ${chainId}`;

  useEffect(() => {
    setLoading(true);
    setPools([]);
    if (!subgraphAvailable) {
      setLoading(false);
      return;
    }
    (async () => {
      const subgraphData = await fetchPoolsWithUserPosition(address || '', chainId);
      if (subgraphData) {
        setPools(subgraphData.map(p => ({
          address: p.poolAddress,
          deadCoinAddress: p.deadCoinToken,
          deadCoinName: p.deadCoinToken.slice(0, 10),
          deadCoinSymbol: '',
          stakedAmount: BigInt(p.position?.stakedAmount || '0'),
          totalStaked: BigInt(p.totalStaked),
          rewardRate: BigInt(p.rewardRatePerSecond),
          userRewards: BigInt(p.position?.unclaimedRewards || '0'),
          tvl: Number(BigInt(p.totalStaked) / BigInt(1e18)),
          apr: formatAPR(BigInt(p.rewardRatePerSecond), BigInt(p.totalStaked)),
          stakerCount: Number(p.stakerCount || '0'),
          createdAt: p.createdAt || '',
        })));
      } else {
        // null means the indexer could not be reached. Without this flag the page
        // falls through to "no pools deployed yet", which is false - they are deployed,
        // they just cannot be read.
        setIndexUnavailable(true);
      }
      setLoading(false);
    })();
  }, [address, chainId, subgraphAvailable]);

  const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

  // For pools where the subgraph couldn't resolve deadCoinToken (bootstrapped pools),
  // fetch the actual address directly from the contract.
  const zeroDeadCoinIndices = useMemo(
    () => pools.reduce<number[]>((acc, p, i) => {
      if (p.deadCoinAddress === ZERO_ADDR) acc.push(i);
      return acc;
    }, []),
    [pools]
  );

  const { data: resolvedDeadCoins } = useReadContracts({
    contracts: zeroDeadCoinIndices.map(i => ({
      abi: ABIS.DeadCoinStakingPool,
      address: pools[i].address as `0x${string}`,
      functionName: 'deadCoin' as const,
    })),
    query: { enabled: zeroDeadCoinIndices.length > 0 },
  });

  const poolsWithResolvedDeadCoins = useMemo(() => {
    if (!resolvedDeadCoins || zeroDeadCoinIndices.length === 0) return pools;
    return pools.map((pool, i) => {
      const resolvedIdx = zeroDeadCoinIndices.indexOf(i);
      if (resolvedIdx === -1) return pool;
      const resolved = resolvedDeadCoins[resolvedIdx]?.result as string | undefined;
      if (!resolved || resolved === ZERO_ADDR) return pool;
      return { ...pool, deadCoinAddress: resolved, deadCoinName: resolved.slice(0, 10) };
    });
  }, [pools, resolvedDeadCoins, zeroDeadCoinIndices]);

  const deadCoinAddresses = useMemo(
    () => poolsWithResolvedDeadCoins
      .map(p => p.deadCoinAddress as `0x${string}`)
      .filter(a => !!a && a !== ZERO_ADDR),
    [poolsWithResolvedDeadCoins]
  );

  const { data: symbolResults } = useReadContracts({
    contracts: deadCoinAddresses.map(addr => ({
      abi: ABIS.Erc20,
      address: addr,
      functionName: 'symbol',
    })),
    query: { enabled: deadCoinAddresses.length > 0 },
  });

  const poolsWithSymbols = useMemo(() =>
    poolsWithResolvedDeadCoins.map((pool, i) => {
      const dcAddr = pool.deadCoinAddress;
      const addrIdx = dcAddr && dcAddr !== ZERO_ADDR
        ? deadCoinAddresses.indexOf(dcAddr as `0x${string}`)
        : -1;
      return {
        ...pool,
        deadCoinSymbol: addrIdx >= 0 ? ((symbolResults?.[addrIdx]?.result as string) || '???') : '???',
      };
    }),
    [poolsWithResolvedDeadCoins, deadCoinAddresses, symbolResults]
  );

  const totalTVL = useMemo(() =>
    poolsWithSymbols.reduce((sum, p) => sum + p.tvl, 0),
    [poolsWithSymbols]
  );

  const selectedDeadCoinAddress = (stakePool || unstakePool)?.deadCoinAddress as `0x${string}` | undefined;
  const { data: selectedBalance } = useErc20Balance(selectedDeadCoinAddress, address as `0x${string}`);

  // Rewards accrue every second on chain; the subgraph only stores a value on
  // claim events. Read each pool's earned() so the Claim buttons and pending
  // amounts reflect what can actually be claimed now.
  const { data: userOnChain } = useReadContracts({
    contracts: address
      ? poolsWithSymbols.flatMap((pool) => [
          {
            abi: ABIS.DeadCoinStakingPool,
            address: pool.address as `0x${string}`,
            functionName: 'userStakedAmount' as const,
            args: [address] as const,
          },
          {
            abi: ABIS.DeadCoinStakingPool,
            address: pool.address as `0x${string}`,
            functionName: 'earned' as const,
            args: [address] as const,
          },
        ])
      : [],
    query: { enabled: !!address && poolsWithSymbols.length > 0, refetchInterval: 5_000 },
  });

  const poolsWithOnChainPosition = useMemo(() => {
    if (!address || !userOnChain) return poolsWithSymbols;
    return poolsWithSymbols.map((pool, i) => {
      const staked = userOnChain[i * 2];
      const earned = userOnChain[i * 2 + 1];
      return {
        ...pool,
        stakedAmount: staked?.status === 'success' ? (staked.result as bigint) : pool.stakedAmount,
        userRewards: earned?.status === 'success' ? (earned.result as bigint) : pool.userRewards,
      };
    });
  }, [poolsWithSymbols, userOnChain, address]);

  const needWallet = (action: () => void) => () => {
    if (!isConnected) {
      requestWalletConnect();
      return;
    }
    action();
  };

  if (loading) {
    return (
      <div>
        <h1 className="text-3xl font-semibold mb-6">Stake dead tokens</h1>
        <LoadingSpinner label="Loading pools..." />
      </div>
    );
  }

  const displayPools = poolsWithOnChainPosition.length > 0 ? poolsWithOnChainPosition : [];
  // The list below already says "unavailable"; the summary cards must not contradict
  // it by presenting 0 as a measured count when the indexer never answered.
  const summaryUnknown = indexUnavailable && displayPools.length === 0;
  const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 2 });

  return (
    <div>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="eyebrow mb-1">{isSpoke ? `Spoke · ${chainName}` : `Hub · ${chainName}`}</p>
          <h1 className="text-3xl font-semibold">Stake dead tokens</h1>
          <p className="mt-1 max-w-2xl text-gray-400">
            {isSpoke
              ? `Stake dead tokens on ${chainName}. Rewards are paid on Arbitrum after a bridge claim.`
              : 'Stake tokens from failed projects and earn RESURGE. You can unstake whenever you like.'}
          </p>
        </div>
      </div>

      <div className="mb-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="card p-4">
          <p className="text-xs text-gray-500">Pools</p>
          <p className="mt-1 text-2xl font-semibold tabular">{summaryUnknown ? '—' : displayPools.length}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-gray-500">Stakers</p>
          <p className="mt-1 text-2xl font-semibold tabular">{summaryUnknown ? '—' : displayPools.reduce((s, p) => s + p.stakerCount, 0)}</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-gray-500">Tokens staked</p>
          <p className="mt-1 text-2xl font-semibold tabular">{summaryUnknown ? '—' : fmt(totalTVL)}</p>
          <p className="mt-0.5 text-xs text-gray-500">Token units, not dollars</p>
        </div>
        <div className="card p-4">
          <p className="text-xs text-gray-500">{isConnected ? 'Your pools' : 'RESURGE price'}</p>
          <p className="mt-1 text-2xl font-semibold tabular">
            {isConnected ? (summaryUnknown ? '—' : displayPools.filter(p => p.stakedAmount > 0n).length) : 'No market yet'}
          </p>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
      <div className="min-w-0">
      {!subgraphAvailable ? (
        <div className="text-center py-12 bg-gray-800 rounded-xl border border-gray-700">
          <p className="text-yellow-400 font-medium">Subgraph not yet indexed for {chainName}</p>
          <p className="text-gray-500 text-sm mt-2">
            Spoke deployment pending. Once deployed and the subgraph is synced, pools will appear here.
          </p>
          {isSpoke && (
            <p className="text-gray-600 text-xs mt-3">
              Hub: Arbitrum One / Arbitrum Sepolia &mdash; Rewards mint there after bridge claim.
            </p>
          )}
        </div>
      ) : indexUnavailable && displayPools.length === 0 ? (
        <div className="text-center py-12 bg-gray-800 rounded-xl border border-gray-700">
          <p className="text-gray-400">Pool data unavailable on {chainName}.</p>
          <p className="text-gray-500 text-sm mt-2">
            The indexer that serves pool data is not reachable, so this list cannot be loaded.
            Pools may still be live on-chain &mdash; reload once indexing is back.
          </p>
        </div>
      ) : displayPools.length === 0 ? (
        <div className="text-center py-12 bg-gray-800 rounded-xl border border-gray-700">
          <p className="text-gray-400">No staking pools available yet on {chainName}.</p>
          <p className="text-gray-500 text-sm mt-2">Pools will appear here once deployed and indexed by the subgraph.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {displayPools.map((pool) => (
            <PoolCard
              key={pool.address}
              pool={pool}
              isSpoke={isSpoke}
              connected={isConnected}
              onStake={needWallet(() => setStakePool(pool))}
              onUnstake={needWallet(() => setUnstakePool(pool))}
              onClaim={needWallet(() => setClaimPool(pool))}
            />
          ))}
        </div>
      )}
      </div>
      <BeforeYouStake />
      </div>

      {stakePool && (
        <StakeModal
          isOpen={!!stakePool}
          onClose={() => setStakePool(null)}
          poolAddress={stakePool.address as `0x${string}`}
          deadCoinAddress={stakePool.deadCoinAddress as `0x${string}`}
          userBalance={(selectedBalance as bigint) || 0n}
          userStaked={stakePool.stakedAmount}
          tokenSymbol={stakePool.deadCoinSymbol}
        />
      )}
      {unstakePool && (
        <UnstakeModal
          isOpen={!!unstakePool}
          onClose={() => setUnstakePool(null)}
          poolAddress={unstakePool.address as `0x${string}`}
          stakedAmount={unstakePool.stakedAmount}
          tokenSymbol={unstakePool.deadCoinSymbol}
        />
      )}
      {claimPool && (
        <ClaimModal
          isOpen={!!claimPool}
          onClose={() => setClaimPool(null)}
          poolAddress={claimPool.address as `0x${string}`}
          pendingRewards={claimPool.userRewards}
          isBridgeClaim={isSpoke}
        />
      )}
    </div>
  );
}
