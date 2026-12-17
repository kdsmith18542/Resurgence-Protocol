'use client';
import { useAccount, useReadContracts, useWriteContract, useWaitForTransactionReceipt } from 'wagmi';
import { useState, useEffect } from 'react';
import { useResurgeToken, useResurgePrice } from '@/hooks/useTokenData';
import { formatTokenAmount, truncateAddress } from '@/lib/utils';
import StatCard from '@/components/StatCard';
import { LoadingSpinner } from '@/components/StateComponents';
import Link from 'next/link';
import { fetchUser, fetchUserStakingHistory, fetchProtocolMetrics, fetchResurgeToken } from '@/lib/graphql';
import { ABIS } from '@/lib/abis';
import { requestWalletConnect } from '@/lib/walletPrompt';

export default function DashboardPage() {
  const { address, isConnected } = useAccount();
  const { symbol, balance, votes, tokenAddress } = useResurgeToken();
  const { price: resurgePrice } = useResurgePrice(tokenAddress);
  const { writeContract, data: claimHash } = useWriteContract();
  const { isLoading: isClaimingAll } = useWaitForTransactionReceipt({ hash: claimHash, query: { enabled: !!claimHash } });
  const [userData, setUserData] = useState<any>(null);
  const [recentActivity, setRecentActivity] = useState<any[]>([]);
  const [protocolMetrics, setProtocolMetrics] = useState<any>(null);
  const [resurgeTokenData, setResurgeTokenData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [userUnavailable, setUserUnavailable] = useState(false);
  const [activityUnavailable, setActivityUnavailable] = useState(false);

  const positions: any[] = userData?.stakingPositions ?? [];
  const { data: pendingReads } = useReadContracts({
    contracts: address
      ? positions.map((pos) => ({
          abi: ABIS.DeadCoinStakingPool,
          address: pos.pool.poolAddress as `0x${string}`,
          functionName: 'earned' as const,
          args: [address] as const,
        }))
      : [],
    query: { enabled: !!address && positions.length > 0, refetchInterval: 5_000 },
  });
  const pendingByPool = new Map<string, bigint>();
  positions.forEach((pos, i) => {
    const read = pendingReads?.[i];
    if (read?.status === 'success') {
      pendingByPool.set(pos.pool.poolAddress.toLowerCase(), read.result as bigint);
    }
  });
  const pendingFor = (pos: any): bigint => {
    const onChain = pendingByPool.get(pos.pool.poolAddress.toLowerCase());
    return onChain ?? BigInt(pos.unclaimedRewards || '0');
  };
  const hasAnyPending = positions.some((pos) => pendingFor(pos) > 0n);

  // Protocol figures are public, so they load with or without a wallet.
  useEffect(() => {
    (async () => {
      const [metrics, tokenData] = await Promise.all([fetchProtocolMetrics(), fetchResurgeToken()]);
      setProtocolMetrics(metrics);
      setResurgeTokenData(tokenData);
    })();
  }, []);

  useEffect(() => {
    if (!address) {
      setLoading(false);
      return;
    }
    (async () => {
      setLoading(true);
      const [user, history] = await Promise.all([
        fetchUser(address),
        fetchUserStakingHistory(address, 8),
      ]);
      // undefined user / null history mean the indexer could not be reached.
      // A null user is a real empty account and must still read as zero.
      setUserUnavailable(user === undefined);
      setActivityUnavailable(history === null);
      setUserData(user ?? null);
      setRecentActivity(history ?? []);
      setLoading(false);
    })();
  }, [address]);

  const handleClaimAll = async () => {
    if (!positions.length) return;
    for (const pos of positions) {
      if (pendingFor(pos) > 0n) {
        writeContract({
          abi: ABIS.DeadCoinStakingPool,
          address: pos.pool.poolAddress as `0x${string}`,
          functionName: 'claimRewards',
        });
      }
    }
  };

  if (isConnected && loading) {
    return (
      <div>
        <h1 className="text-3xl font-semibold mb-6">Portfolio</h1>
        <LoadingSpinner label="Loading your portfolio..." />
      </div>
    );
  }

  const eventLabel = (type: string) => {
    switch (type) {
      case 'Stake': return 'Staked';
      case 'Unstake': return 'Unstaked';
      case 'ClaimRewards': return 'Claimed';
      default: return type;
    }
  };

  const eventColor = (type: string) => {
    switch (type) {
      case 'Stake': return 'text-green-400';
      case 'Unstake': return 'text-yellow-400';
      case 'ClaimRewards': return 'text-blue-400';
      default: return 'text-gray-400';
    }
  };

  return (
    <div>
      <div className="mb-6">
        <h1 className="text-3xl font-semibold">Portfolio</h1>
        <p className="mt-1 text-gray-400">
          {isConnected
            ? <>Your stakes and rewards for wallet <span className="font-mono text-ink">{truncateAddress(address || '')}</span>.</>
            : 'Protocol figures are below. Connect a wallet to see your own stakes and rewards.'}
        </p>
      </div>

      {!isConnected && (
        <div className="card mb-8 flex flex-wrap items-center justify-between gap-4 p-5">
          <div>
            <h2 className="text-base font-semibold">See your positions</h2>
            <p className="text-sm text-gray-400">Connecting only reads your wallet. Nothing is sent until you approve it.</p>
          </div>
          <button type="button" onClick={requestWalletConnect} className="btn btn-primary">Connect wallet</button>
        </div>
      )}

      {isConnected && (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <StatCard label="RESURGE Balance" value={formatTokenAmount(balance || 0n)} sub={symbol as string} />
        <StatCard label="Voting Power" value={formatTokenAmount(votes || 0n)} sub="RESURGE" />
        <StatCard
          label="Total Staked"
          value={userUnavailable ? '—' : formatTokenAmount(BigInt(userData?.stakedBalance || '0'))}
          sub={userUnavailable ? 'indexer unavailable' : 'Across all pools'}
        />
        <StatCard
          label="Lifetime Earned"
          value={userUnavailable ? '—' : formatTokenAmount(BigInt(userData?.totalResurgeEarned || '0'))}
          sub={userUnavailable ? 'indexer unavailable' : 'RESURGE'}
        />
      </div>
      )}

      {protocolMetrics && (
        <section className="mb-8">
          <h2 className="text-lg font-semibold mb-4">Protocol overview</h2>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
            <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
              <p className="text-2xl font-bold text-ink">{formatTokenAmount(BigInt(protocolMetrics.totalValueLocked || '0'))}</p>
              <p className="text-xs text-gray-400 mt-1">Staked (dead-coin units)</p>
              <p className="text-[10px] text-gray-600 mt-0.5">not USD &mdash; dead coins have no reliable price</p>
            </div>
            <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
              <p className="text-2xl font-bold text-ink">{protocolMetrics.totalPools || '0'}</p>
              <p className="text-xs text-gray-400 mt-1">Active Pools</p>
            </div>
            <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
              <p className="text-2xl font-bold text-ink">{protocolMetrics.totalStakers || '0'}</p>
              <p className="text-xs text-gray-400 mt-1">Total Stakers</p>
            </div>
            <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
              <p className="text-2xl font-bold text-ink">{formatTokenAmount(BigInt(resurgeTokenData?.totalRewardsDistributed || '0'))}</p>
              <p className="text-xs text-gray-400 mt-1">Rewards Distributed</p>
            </div>
            <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
              <p className="text-2xl font-bold text-ink">
                {resurgePrice != null ? `$${resurgePrice.toFixed(4)}` : 'No market yet'}
              </p>
              <p className="text-xs text-gray-400 mt-1">RESURGE Price</p>
            </div>
          </div>
        </section>
      )}

      {isConnected && (
      <>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
        <section className="bg-gray-800 rounded-xl p-5 border border-gray-700">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-lg font-semibold">Your positions</h2>
            <Link href="/pools" className="text-sm text-blue-400 hover:text-blue-300">View All Pools</Link>
          </div>
          {userUnavailable ? (
            <p className="text-gray-400 text-sm">
              Position data unavailable &mdash; the indexer is unreachable, so this is unknown, not empty.
            </p>
          ) : userData?.stakingPositions?.length > 0 ? (
            userData.stakingPositions.map((pos: any) => (
              <Link key={pos.pool.id} href={`/pools/detail/?address=${pos.pool.poolAddress}`}
                className="flex items-center justify-between py-3 border-b border-gray-700 last:border-0 hover:bg-gray-700/50 px-2 rounded transition-colors">
                <div>
                  <p className="text-ink text-sm font-mono">{pos.pool.id.slice(0, 10)}...</p>
                </div>
                <div className="text-right">
                  <p className="text-ink text-sm">{formatTokenAmount(BigInt(pos.stakedAmount))}</p>
                  <p className="text-gray-400 text-xs">{formatTokenAmount(pendingFor(pos))} pending</p>
                </div>
              </Link>
            ))
          ) : (
            <p className="text-gray-400 text-sm">No active staking positions.</p>
          )}
        </section>

        <section className="bg-gray-800 rounded-xl p-5 border border-gray-700">
          <h2 className="text-lg font-semibold mb-4">Recent activity</h2>
          {activityUnavailable ? (
            <p className="text-gray-400 text-sm">
              Activity unavailable &mdash; the indexer that serves staking history is unreachable.
            </p>
          ) : recentActivity.length > 0 ? (
            recentActivity.map((evt: any, i: number) => (
              <div key={evt.id || i} className="flex items-center justify-between py-2 border-b border-gray-700 last:border-0">
                <div className="flex items-center gap-2">
                  <span className={`text-sm font-medium ${eventColor(evt.type)}`}>{eventLabel(evt.type)}</span>
                  {evt.pool && <span className="text-gray-500 text-xs font-mono">{evt.pool.poolAddress?.slice(0, 8)}...</span>}
                </div>
                <span className="text-gray-300 text-sm">{formatTokenAmount(BigInt(evt.amount || '0'))}</span>
              </div>
            ))
          ) : (
            <p className="text-gray-400 text-sm">No recent activity. Start staking to see your history here.</p>
          )}
        </section>
      </div>

      <section className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={handleClaimAll}
          disabled={isClaimingAll || !hasAnyPending}
          className="btn btn-primary"
        >
          {isClaimingAll ? 'Claiming...' : 'Claim all rewards'}
        </button>
        <Link href="/pools/" className="btn btn-secondary">Stake tokens</Link>
        <Link href="/governance/" className="btn btn-secondary">Governance</Link>
      </section>
      </>
      )}
    </div>
  );
}
