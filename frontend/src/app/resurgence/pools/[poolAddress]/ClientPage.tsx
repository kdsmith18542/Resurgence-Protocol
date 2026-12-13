'use client';
import { useParams } from 'next/navigation';
import { useAccount } from 'wagmi';
import { useState, useEffect } from 'react';
import StatCard from '@/components/StatCard';
import StakeModal from '@/components/StakeModal';
import UnstakeModal from '@/components/UnstakeModal';
import ClaimModal from '@/components/ClaimModal';
import { formatTokenAmount, formatAPR, TOKEN_APR_LABEL, TOKEN_APR_NOTE } from '@/lib/utils';
import { useErc20Balance, useErc20Symbol } from '@/hooks/useTokenData';
import { fetchPools, fetchUserPosition } from '@/lib/graphql';

export function ClientPage() {
  const params = useParams();
  const poolAddress = (params?.poolAddress as string) ?? '';
  const { address: userAddress, isConnected } = useAccount();
  
  const [showStake, setShowStake] = useState(false);
  const [showUnstake, setShowUnstake] = useState(false);
  const [showClaim, setShowClaim] = useState(false);
  const [poolData, setPoolData] = useState<any>(null);
  const [position, setPosition] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [indexUnavailable, setIndexUnavailable] = useState(false);
  const [positionUnavailable, setPositionUnavailable] = useState(false);

  const deadCoinAddress = poolData?.deadCoinToken as `0x${string}` | undefined;
  const { data: symbol } = useErc20Symbol(deadCoinAddress);
  const { data: userBalance } = useErc20Balance(deadCoinAddress, userAddress as `0x${string}`);

  useEffect(() => {
    if (!poolAddress) return;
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
      if (userAddress) {
        const pos = await fetchUserPosition(userAddress, poolAddress);
        // undefined means the indexer failed; null means "no position". Do not
        // render the first as a zero stake.
        if (pos === undefined) setPositionUnavailable(true);
        else setPosition(pos);
      }
      setLoading(false);
    })();
  }, [poolAddress, userAddress]);

  if (!isConnected) {
    return (
      <div className="text-center py-20">
        <h1 className="text-3xl font-bold mb-4">Pool Details</h1>
        <p className="text-gray-400">Connect your wallet to view pool details.</p>
      </div>
    );
  }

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
  const userStaked = position ? BigInt(position.stakedAmount) : 0n;
  const userRewards = position ? BigInt(position.unclaimedRewards) : 0n;
  const displaySymbol = (symbol as string) || '???';
  const name = poolData?.deadCoinToken?.slice(0, 10) || 'Pool';
  const apr = formatAPR(rewardRate, totalStaked);

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-3xl font-bold">{`${name} Pool`}</h1>
          <p className="text-gray-400 font-mono text-sm">{displaySymbol} &middot; {poolAddress?.slice(0, 10)}...</p>
        </div>
        <div className="text-right">
          <p className="text-3xl font-bold text-green-400">{apr.toFixed(2)}%</p>
          <p className="text-sm text-gray-400">{TOKEN_APR_LABEL}</p>
          <p className="text-xs text-gray-500">{TOKEN_APR_NOTE}</p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <StatCard label="Total Staked" value={formatTokenAmount(totalStaked)} sub={displaySymbol} />
        <StatCard
          label="Your Stake"
          value={positionUnavailable ? '—' : formatTokenAmount(userStaked)}
          sub={positionUnavailable ? 'indexer unavailable' : displaySymbol}
        />
        <StatCard
          label="Pending Rewards"
          value={positionUnavailable ? '—' : formatTokenAmount(userRewards)}
          sub={positionUnavailable ? 'indexer unavailable' : 'RESURGE'}
        />
        <StatCard label="Reward Rate" value={formatTokenAmount(rewardRate * 86400n)} sub="RESURGE / day" />
      </div>

      <div className="flex gap-3 mb-8">
        <button onClick={() => setShowStake(true)} className="bg-green-600 hover:bg-green-700 text-white px-6 py-3 rounded-xl font-medium transition-colors">
          Stake
        </button>
        <button onClick={() => setShowUnstake(true)} className="bg-yellow-600 hover:bg-yellow-700 text-white px-6 py-3 rounded-xl font-medium transition-colors">
          Unstake
        </button>
        <button onClick={() => setShowClaim(true)} className="bg-blue-600 hover:bg-blue-700 text-white px-6 py-3 rounded-xl font-medium transition-colors">
          Claim Rewards
        </button>
      </div>

      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
        <h2 className="text-lg font-semibold mb-3">Pool Information</h2>
        <div className="space-y-2 text-sm text-gray-400">
          <div className="flex justify-between"><span>Pool Address</span><span className="text-white font-mono">{poolAddress}</span></div>
          <div className="flex justify-between"><span>Reward Rate</span><span className="text-white">{formatTokenAmount(rewardRate)} RESURGE/s</span></div>
          <div className="flex justify-between"><span>Total Staked</span><span className="text-white">{formatTokenAmount(totalStaked)} {displaySymbol}</span></div>
        </div>
      </div>

      <StakeModal isOpen={showStake} onClose={() => setShowStake(false)} poolAddress={poolAddress as `0x${string}`} deadCoinAddress={deadCoinAddress as `0x${string}`} userBalance={(userBalance as bigint) || 0n} userStaked={userStaked} tokenSymbol={displaySymbol} />
      <UnstakeModal isOpen={showUnstake} onClose={() => setShowUnstake(false)} poolAddress={poolAddress as `0x${string}`} stakedAmount={userStaked} tokenSymbol={displaySymbol} />
      <ClaimModal isOpen={showClaim} onClose={() => setShowClaim(false)} poolAddress={poolAddress as `0x${string}`} pendingRewards={userRewards} />
    </div>
  );
}
