'use client';
import { useParams } from 'next/navigation';
import { useState, useEffect } from 'react';
import Link from 'next/link';
import { fetchUser, fetchUserVotes } from '@/lib/graphql';
import { formatTokenAmount } from '@/lib/utils';

interface UserStake {
  poolAddress: string;
  tokenName: string;
  stakedAmount: string;
  unclaimedRewards: string;
}

interface VoteRecord {
  proposalId: string;
  title: string;
  support: boolean;
  weight: string;
  timestamp: number;
}

interface BridgeRelay {
  messageId: string;
  amount: string;
  timestamp: number;
  transactionHash: string;
}

async function fetchUserRelays(address: string): Promise<BridgeRelay[] | null> {
  const { getSubgraphUrl } = await import('@/lib/graphql');
  const url = getSubgraphUrl();
  if (!url) return null;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `{
          bridgeClaimEvents(
            first: 20
            orderBy: timestamp
            orderDirection: desc
            where: { user: "${address.toLowerCase()}" }
          ) {
            id
            amount
            messageId
            timestamp
            transactionHash
          }
        }`
      }),
    });
    if (!res.ok) return null;
    const json = await res.json();
    return json?.data?.bridgeClaimEvents || [];
  } catch {
    return null;
  }
}

export function ClientPage() {
  const params = useParams();
  const address = (params?.address as string) ?? '';

  const [loading, setLoading] = useState(true);
  const [stakes, setStakes] = useState<UserStake[]>([]);
  const [votes, setVotes] = useState<VoteRecord[]>([]);
  const [relays, setRelays] = useState<BridgeRelay[]>([]);
  const [totalStaked, setTotalStaked] = useState('0');
  const [totalRewards, setTotalRewards] = useState('0');
  const [userUnavailable, setUserUnavailable] = useState(false);
  const [votesUnavailable, setVotesUnavailable] = useState(false);
  const [relaysUnavailable, setRelaysUnavailable] = useState(false);

  useEffect(() => {
    if (!address) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      const [userData, voteData, relayData] = await Promise.all([
        fetchUser(address),
        fetchUserVotes(address),
        fetchUserRelays(address),
      ]);

      if (cancelled) return;

      // undefined/null here mean the indexer was unreachable. A null user with a
      // reachable indexer is a real empty account and stays a legitimate zero.
      setUserUnavailable(userData === undefined);
      setVotesUnavailable(voteData === null);
      setRelaysUnavailable(relayData === null);

      if (userData) {
        const positions = userData.stakingPositions || [];
        setStakes(positions.map((p: any) => ({
          poolAddress: p.pool?.poolAddress || p.pool?.id || '',
          tokenName: p.pool?.deadCoinToken
            ? `${p.pool.deadCoinToken.slice(0, 6)}…${p.pool.deadCoinToken.slice(-4)}`
            : 'Staking Pool',
          stakedAmount: p.stakedAmount || '0',
          unclaimedRewards: p.unclaimedRewards || '0',
        })));
        setTotalStaked(userData.stakedBalance || '0');
        setTotalRewards(userData.totalResurgeEarned || '0');
      }

      setVotes((voteData ?? []).map((v: any) => ({
        proposalId: v.proposal?.proposalId || v.id,
        title: v.proposal?.description?.slice(0, 80) || `Proposal ${v.proposal?.proposalId}`,
        support: v.support,
        weight: v.votes || '0',
        timestamp: Number(v.timestamp),
      })));

      setRelays(relayData ?? []);
      setLoading(false);
    }

    load();
    return () => { cancelled = true; };
  }, [address]);

  if (loading) {
    return (
      <div className="animate-pulse space-y-6 py-10">
        <div className="h-10 bg-gray-800 rounded-xl w-64"></div>
        <div className="h-32 bg-gray-800 rounded-xl"></div>
        <div className="h-64 bg-gray-800 rounded-xl"></div>
      </div>
    );
  }

  const toBig = (s: string) => { try { return BigInt(s || '0'); } catch { return 0n; } };
  const rewardsEarned = formatTokenAmount(toBig(totalRewards));
  const stakedTotal = formatTokenAmount(toBig(totalStaked));
  const pendingRewards = stakes.reduce((acc, s) => acc + parseFloat(formatTokenAmount(toBig(s.unclaimedRewards))), 0);

  return (
    <div className="space-y-8 text-left max-w-6xl mx-auto py-6">
      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold text-white mb-2">User Profile</h1>
        <p className="text-gray-400 font-mono text-sm break-all bg-gray-900/40 p-3 rounded-lg border border-gray-700/40">
          {address}
        </p>
      </div>

      {/* Stats Summary */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-gray-800 rounded-xl p-5 border border-gray-700">
          <p className="text-xs text-gray-400">Active Stakes</p>
          <p className="text-2xl font-bold text-white mt-1">
            {userUnavailable ? '—' : `${stakes.length} ${stakes.length === 1 ? 'Pool' : 'Pools'}`}
          </p>
          <p className="text-xs text-gray-500 mt-1">
            {userUnavailable ? 'indexer unavailable' : `${stakedTotal} total staked`}
          </p>
        </div>
        <div className="bg-gray-800 rounded-xl p-5 border border-gray-700">
          <p className="text-xs text-gray-400">Pending Rewards</p>
          <p className="text-2xl font-bold text-emerald-400 mt-1">
            {userUnavailable ? '—' : `${pendingRewards.toFixed(4)} RESURGE`}
          </p>
          <p className="text-xs text-gray-500 mt-1">
            {userUnavailable ? 'indexer unavailable' : `${rewardsEarned} lifetime earned`}
          </p>
        </div>
        <div className="bg-gray-800 rounded-xl p-5 border border-gray-700">
          <p className="text-xs text-gray-400">Proposals Voted</p>
          <p className="text-2xl font-bold text-blue-400 mt-1">
            {votesUnavailable ? '—' : `${votes.length} ${votes.length === 1 ? 'Vote' : 'Votes'}`}
          </p>
          {votesUnavailable && <p className="text-xs text-gray-500 mt-1">indexer unavailable</p>}
        </div>
      </div>

      {/* Active Stakes */}
      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
        <h2 className="text-lg font-semibold mb-4 text-white">Active Staking Positions</h2>
        {userUnavailable ? (
          <p className="text-gray-400 text-sm">
            Position data unavailable &mdash; the indexer is unreachable, so this is unknown, not empty.
          </p>
        ) : stakes.length === 0 ? (
          <p className="text-gray-500 text-sm">No active staking positions found on-chain.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left text-gray-400">
              <thead className="text-xs text-gray-400 uppercase bg-gray-900/50 border-b border-gray-700">
                <tr>
                  <th className="px-6 py-3">Pool</th>
                  <th className="px-6 py-3">Staked Balance</th>
                  <th className="px-6 py-3">Pending Rewards</th>
                  <th className="px-6 py-3">Actions</th>
                </tr>
              </thead>
              <tbody>
                {stakes.map((s) => (
                  <tr key={s.poolAddress} className="border-b border-gray-700/60 hover:bg-gray-900/20">
                    <td className="px-6 py-4 font-semibold text-white">
                      <Link href={`/resurgence/pools/${s.poolAddress}`} className="hover:text-emerald-400 transition-colors font-mono text-xs">
                        {s.tokenName}
                      </Link>
                    </td>
                    <td className="px-6 py-4 font-mono text-white">{formatTokenAmount(toBig(s.stakedAmount))}</td>
                    <td className="px-6 py-4 font-mono text-emerald-400">+{formatTokenAmount(toBig(s.unclaimedRewards))} RESURGE</td>
                    <td className="px-6 py-4">
                      <Link href={`/resurgence/pools/${s.poolAddress}`} className="text-blue-400 hover:underline text-xs">
                        Manage
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Governance & Relays */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Voting History */}
        <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
          <h2 className="text-lg font-semibold mb-4 text-white">Governance Voting History</h2>
          {votesUnavailable ? (
            <p className="text-gray-400 text-sm">
              Vote history unavailable &mdash; the indexer is unreachable. This is not an empty voting record.
            </p>
          ) : votes.length === 0 ? (
            <p className="text-gray-500 text-sm">No on-chain votes found for this address.</p>
          ) : (
            <div className="space-y-4">
              {votes.map((v) => (
                <div key={v.proposalId} className="bg-gray-900/30 p-4 rounded-xl border border-gray-700/40">
                  <div className="flex justify-between items-start mb-2">
                    <Link href={`/resurgence/governance/${v.proposalId}`} className="text-sm font-semibold text-white hover:text-blue-400 line-clamp-2">
                      Prop #{v.proposalId}: {v.title}
                    </Link>
                    <span className={`ml-2 flex-shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-full ${v.support ? 'bg-green-500/10 text-green-400 border border-green-500/20' : 'bg-red-500/10 text-red-400 border border-red-500/20'}`}>
                      {v.support ? 'FOR' : 'AGAINST'}
                    </span>
                  </div>
                  <div className="flex justify-between text-xs text-gray-500 mt-2">
                    <span>Weight: {formatTokenAmount(toBig(v.weight))} votes</span>
                    <span>{new Date(v.timestamp * 1000).toLocaleDateString()}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* CCIP Bridge Relays */}
        <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
          <h2 className="text-lg font-semibold mb-4 text-white">CCIP Cross-Chain Relays</h2>
          {relaysUnavailable ? (
            <p className="text-gray-400 text-sm">
              Relay history unavailable &mdash; the indexer is unreachable. This is not an empty relay record.
            </p>
          ) : relays.length === 0 ? (
            <p className="text-gray-500 text-sm">No cross-chain relay events found for this address.</p>
          ) : (
            <div className="space-y-4">
              {relays.map((r, i) => (
                <div key={r.messageId || i} className="bg-gray-900/30 p-4 rounded-xl border border-gray-700/40">
                  <div className="flex justify-between items-start mb-2">
                    <span className="text-xs text-gray-500 font-mono">
                      {new Date(Number(r.timestamp) * 1000).toLocaleString()}
                    </span>
                    <span className="text-xs font-bold text-emerald-400">{formatTokenAmount(toBig(r.amount))} RESURGE</span>
                  </div>
                  <div className="mt-1">
                    <span className="text-[10px] uppercase text-gray-500 font-mono">CCIP Message</span>
                    <Link href={`/resurgence/ccip/${r.messageId}`} className="block text-xs text-blue-400 font-mono truncate hover:underline mt-0.5">
                      {r.messageId}
                    </Link>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
