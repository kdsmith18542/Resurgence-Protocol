'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { fetchPools, fetchResurgeToken, SubgraphPool } from '@/lib/graphql';
import { explorerAddressUrl, getContractAddress } from '@/lib/contracts';
import { formatTokenAmount } from '@/lib/utils';

const HUB_CHAIN_ID = 421614;

function safeBigInt(value: string | undefined): bigint {
  try {
    return BigInt(value || '0');
  } catch {
    return 0n;
  }
}

export default function RewardsEmissionsPage() {
  const [loading, setLoading] = useState(true);
  const [token, setToken] = useState<Awaited<ReturnType<typeof fetchResurgeToken>>>(null);
  const [pools, setPools] = useState<SubgraphPool[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchResurgeToken(), fetchPools()]).then(([t, p]) => {
      if (cancelled) return;
      setToken(t);
      setPools(p);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const distributor = getContractAddress(HUB_CHAIN_ID, 'RewardDistributor');
  const distributorUrl = explorerAddressUrl(HUB_CHAIN_ID, distributor);
  const indexUnavailable = token === null && pools === null;

  if (loading) {
    return (
      <div className="animate-pulse space-y-6 py-10 max-w-4xl mx-auto text-left">
        <div className="h-10 bg-gray-800 rounded-xl w-64"></div>
        <div className="h-48 bg-gray-800 rounded-xl"></div>
      </div>
    );
  }

  return (
    <div className="space-y-8 text-left max-w-4xl mx-auto py-6">
      <div className="text-sm text-gray-400 flex items-center gap-2">
        <Link href="/resurgence" className="hover:text-ink transition-colors">Explorer</Link>
        <span>/</span>
        <span className="text-ink font-medium">Reward Emissions</span>
      </div>

      <div>
        <h1 className="text-3xl font-bold text-ink mb-2">Reward Emissions</h1>
        <p className="text-gray-400 text-sm">
          Indexed RESURGE distribution and per-pool reward rates. Emissions are configured per pool
          on-chain; there is no single global emission multiplier.
        </p>
      </div>

      {indexUnavailable && (
        <div className="bg-yellow-950/40 border border-yellow-800/60 rounded-xl p-4 text-sm text-yellow-200">
          The subgraph is unreachable right now. No emission figures are shown rather than guessed.
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-gray-800 rounded-xl p-5 border border-gray-700">
          <p className="text-xs text-gray-400">Total Rewards Distributed (indexed)</p>
          <p className="text-2xl font-bold text-green-400 mt-1">
            {token
              ? `${formatTokenAmount(safeBigInt(token.totalRewardsDistributed))} RESURGE`
              : '—'}
          </p>
        </div>
        <div className="bg-gray-800 rounded-xl p-5 border border-gray-700">
          <p className="text-xs text-gray-400">Total Supply (indexed)</p>
          <p className="text-2xl font-bold text-blue-400 mt-1">
            {token ? `${formatTokenAmount(safeBigInt(token.totalSupply))} RESURGE` : '—'}
          </p>
        </div>
      </div>

      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700 space-y-4">
        <h3 className="text-lg font-semibold text-ink">Reward Distributor</h3>
        <div className="text-sm text-gray-400 space-y-3">
          <div className="flex justify-between gap-4 border-b border-gray-700/60 pb-2">
            <span>Distributor contract</span>
            <span className="text-ink font-mono text-xs break-all">
              {distributorUrl ? (
                <a href={distributorUrl} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:underline">
                  {distributor}
                </a>
              ) : (
                distributor || 'not configured'
              )}
            </span>
          </div>
          <div className="flex justify-between gap-4 pb-2">
            <span>Denomination</span>
            <span className="text-ink font-mono">RESURGE (no USD market price)</span>
          </div>
        </div>
      </div>

      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
        <h3 className="text-lg font-semibold text-ink mb-4">Per-pool rates</h3>
        {pools === null ? (
          <p className="text-gray-400 text-sm">Pool emission data unavailable while the indexer is unreachable.</p>
        ) : pools.length === 0 ? (
          <p className="text-gray-500 text-sm">No staking pools are indexed yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left text-gray-400">
              <thead className="text-xs text-gray-400 uppercase bg-gray-900/50 border-b border-gray-700">
                <tr>
                  <th className="px-4 py-3">Pool</th>
                  <th className="px-4 py-3">Rate</th>
                  <th className="px-4 py-3">Total Staked</th>
                  <th className="px-4 py-3">Status</th>
                </tr>
              </thead>
              <tbody>
                {pools.map((pool) => (
                  <tr key={pool.poolAddress || pool.id} className="border-b border-gray-700/60">
                    <td className="px-4 py-3 font-mono text-xs text-ink break-all">{pool.poolAddress || pool.id}</td>
                    <td className="px-4 py-3 font-mono text-ink">
                      {formatTokenAmount(safeBigInt(pool.rewardRatePerSecond))} RESURGE/s
                    </td>
                    <td className="px-4 py-3 font-mono text-ink">
                      {formatTokenAmount(safeBigInt(pool.totalStaked))}
                    </td>
                    <td className="px-4 py-3">{pool.paused ? 'Paused' : 'Active'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
