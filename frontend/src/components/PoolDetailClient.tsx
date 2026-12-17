'use client';
import { useSearchParams } from 'next/navigation';
import { useAccount, useReadContract } from 'wagmi';
import { useState, useEffect } from 'react';
import StatCard from '@/components/StatCard';
import StakeModal from '@/components/StakeModal';
import UnstakeModal from '@/components/UnstakeModal';
import ClaimModal from '@/components/ClaimModal';
import Link from 'next/link';
import BeforeYouStake from '@/components/BeforeYouStake';
import { formatTokenAmount, truncateAddress } from '@/lib/utils';
import { requestWalletConnect } from '@/lib/walletPrompt';
import { useErc20Balance, useErc20Symbol } from '@/hooks/useTokenData';
import { ABIS } from '@/lib/abis';
import { fetchPools } from '@/lib/graphql';

export default function PoolDetailClient() {
  const searchParams = useSearchParams();
  const poolAddress = searchParams.get('address') ?? '';
  const { address: userAddress, isConnected } = useAccount();
  const [showStake, setShowStake] = useState(false);
  const [showUnstake, setShowUnstake] = useState(false);
  const [showClaim, setShowClaim] = useState(false);
  const [poolData, setPoolData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [indexUnavailable, setIndexUnavailable] = useState(false);

  const deadCoinAddress = poolData?.deadCoinToken as `0x${string}` | undefined;
  const { data: symbol } = useErc20Symbol(deadCoinAddress);
  const { data: userBalance } = useErc20Balance(deadCoinAddress, userAddress as `0x${string}`);

  // The user's own stake and claimable rewards are read directly from the pool.
  // The subgraph's unclaimedRewards is only written on claim events (accrual
  // happens in the contract every second), so it is always 0 between claims.
  const { data: onChainStaked } = useReadContract({
    abi: ABIS.DeadCoinStakingPool,
    address: poolAddress as `0x${string}`,
    functionName: 'userStakedAmount',
    args: userAddress ? [userAddress] : undefined,
    query: { enabled: !!poolAddress && !!userAddress, refetchInterval: 5_000 },
  });
  const { data: onChainRewards } = useReadContract({
    abi: ABIS.DeadCoinStakingPool,
    address: poolAddress as `0x${string}`,
    functionName: 'earned',
    args: userAddress ? [userAddress] : undefined,
    query: { enabled: !!poolAddress && !!userAddress, refetchInterval: 5_000 },
  });

  useEffect(() => {
    (async () => {
      const pools = await fetchPools();
      if (pools === null) {
        // The indexer is unreachable. Falling through would render this page as a pool
        // with 0 staked and 0.00% APR, which is a fabricated answer, not an empty one.
        setIndexUnavailable(true);
        setLoading(false);
        return;
      }
      const match = pools.find(p => p.poolAddress.toLowerCase() === poolAddress.toLowerCase());
      if (match) setPoolData(match);
      setLoading(false);
    })();
  }, [poolAddress]);

  if (loading) {
    return (
      <div className="animate-pulse space-y-6">
        <div className="h-12 bg-gray-800 rounded-xl w-64"></div>
        <div className="grid grid-cols-4 gap-4">
          {[...Array(4)].map((_, i) => <div key={i} className="h-24 bg-gray-800 rounded-xl"></div>)}
        </div>
      </div>
    );
  }

  if (indexUnavailable && !poolData) {
    return (
      <div className="text-center py-20">
        <h1 className="text-3xl font-bold mb-4">Pool data unavailable</h1>
        <p className="text-gray-400 max-w-lg mx-auto">
          The indexer that serves pool data is not reachable, so this page cannot show this
          pool&apos;s stake, rate or APR. Those values are <strong>unknown</strong>, not zero.
          Reload once indexing is back.
        </p>
      </div>
    );
  }

  const totalStaked = poolData ? BigInt(poolData.totalStaked) : 0n;
  const rewardRate = poolData ? BigInt(poolData.rewardRatePerSecond) : 0n;
  const userStaked = typeof onChainStaked === 'bigint' ? onChainStaked : 0n;
  const userRewards = typeof onChainRewards === 'bigint' ? onChainRewards : 0n;
  const userDataLoaded = onChainStaked !== undefined && onChainRewards !== undefined;
  const displaySymbol = (symbol as string) || '???';
  const name = displaySymbol !== '???' ? displaySymbol : poolData?.deadCoinToken?.slice(0, 10) || 'Pool';
  const needWallet = (open: () => void) => () => (isConnected ? open() : requestWalletConnect());

  return (
    <div>
      <Link href="/pools/" className="text-sm text-link hover:underline">All pools</Link>
      <div className="mt-2 mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-3xl font-semibold">{`${name} pool`}</h1>
          <p className="font-mono text-sm text-gray-500">{truncateAddress(poolAddress)}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={needWallet(() => setShowStake(true))} className="btn btn-primary">
            {isConnected ? 'Stake' : 'Connect to stake'}
          </button>
          {isConnected && (
            <>
              <button type="button" onClick={() => setShowUnstake(true)} disabled={userStaked === 0n} className="btn btn-secondary">
                Unstake
              </button>
              <button type="button" onClick={() => setShowClaim(true)} disabled={userRewards === 0n} className="btn btn-secondary">
                Claim rewards
              </button>
            </>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <StatCard label="Staked by everyone" value={formatTokenAmount(totalStaked)} sub={displaySymbol} />
            <StatCard label="Rewards" value={`${formatTokenAmount(rewardRate * 86400n)} a day`} sub="RESURGE, shared by all stakers" />
            {isConnected && (
              <>
                <StatCard
                  label="Your stake"
                  value={userDataLoaded ? formatTokenAmount(userStaked) : '—'}
                  sub={displaySymbol}
                />
                <StatCard
                  label="Your rewards to claim"
                  value={userDataLoaded ? formatTokenAmount(userRewards) : '—'}
                  sub="RESURGE"
                />
              </>
            )}
          </div>

          <div className="card p-6">
            <h2 className="mb-3 text-lg font-semibold">Pool details</h2>
            <dl className="space-y-2 text-sm text-gray-400">
              <div className="flex flex-wrap justify-between gap-2"><dt>Pool contract</dt><dd className="break-all font-mono text-ink">{poolAddress}</dd></div>
              <div className="flex flex-wrap justify-between gap-2"><dt>Staked token</dt><dd className="break-all font-mono text-ink">{deadCoinAddress ?? 'Unknown'}</dd></div>
              <div className="flex flex-wrap justify-between gap-2"><dt>Reward rate</dt><dd className="text-ink">{formatTokenAmount(rewardRate)} RESURGE a second</dd></div>
            </dl>
          </div>
        </div>
        <BeforeYouStake />
      </div>

      <StakeModal isOpen={showStake} onClose={() => setShowStake(false)} poolAddress={poolAddress as `0x${string}`} deadCoinAddress={deadCoinAddress as `0x${string}`} userBalance={(userBalance as bigint) || 0n} userStaked={userStaked} tokenSymbol={displaySymbol} />
      <UnstakeModal isOpen={showUnstake} onClose={() => setShowUnstake(false)} poolAddress={poolAddress as `0x${string}`} stakedAmount={userStaked} tokenSymbol={displaySymbol} />
      <ClaimModal isOpen={showClaim} onClose={() => setShowClaim(false)} poolAddress={poolAddress as `0x${string}`} pendingRewards={userRewards} />
    </div>
  );
}
