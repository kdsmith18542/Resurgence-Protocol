'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { fetchProtocolMetrics, getSubgraphUrl } from '@/lib/graphql';

interface Metrics {
  totalValueLocked: string;
  totalPools: string;
  totalStakers: string;
  totalProposals: string;
}

interface Status {
  url: string;
  reachable: boolean;
  metrics: Metrics | null;
}

export default function SubgraphStatusPage() {
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState<Status>({ url: '', reachable: false, metrics: null });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const url = getSubgraphUrl() || '';
      let metrics: Metrics | null = null;
      if (url) {
        try {
          metrics = (await fetchProtocolMetrics()) as Metrics | null;
        } catch {
          metrics = null;
        }
      }
      if (cancelled) return;
      setStatus({ url, reachable: metrics !== null, metrics });
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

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
        <span className="text-ink font-medium">Subgraph Status</span>
      </div>

      <div>
        <h1 className="text-3xl font-bold text-ink mb-2">Subgraph Health</h1>
        <p className="text-gray-400 text-sm">
          Live reachability of the configured hub subgraph. Block heights and lags are not guessed;
          they come from the indexer or are reported unavailable.
        </p>
      </div>

      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700 space-y-4">
        <div className="flex justify-between items-center flex-wrap gap-2">
          <h2 className="text-lg font-semibold text-ink">Resurgence Hub Subgraph</h2>
          <span
            className={`text-xs font-bold px-2.5 py-0.5 rounded-full ${
              status.reachable
                ? 'bg-green-500/10 text-green-400 border border-green-500/20'
                : 'bg-yellow-500/10 text-yellow-400 border border-yellow-500/20'
            }`}
          >
            {status.reachable ? 'Reachable' : 'Unavailable'}
          </span>
        </div>

        <div className="text-xs text-gray-500 font-mono break-all bg-gray-950 p-2.5 rounded-lg border border-gray-700/60">
          ENDPOINT: {status.url || 'not configured'}
        </div>

        {status.reachable && status.metrics ? (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-sm text-gray-400 pt-2">
            <div>
              <span className="text-xs text-gray-500">Indexed Pools</span>
              <p className="text-ink font-mono font-semibold mt-1">{status.metrics.totalPools}</p>
            </div>
            <div>
              <span className="text-xs text-gray-500">Indexed Stakers</span>
              <p className="text-ink font-mono font-semibold mt-1">{status.metrics.totalStakers}</p>
            </div>
            <div>
              <span className="text-xs text-gray-500">Indexed Proposals</span>
              <p className="text-ink font-mono font-semibold mt-1">{status.metrics.totalProposals}</p>
            </div>
            <div>
              <span className="text-xs text-gray-500">Total Staked (raw)</span>
              <p className="text-ink font-mono font-semibold mt-1 break-all">{status.metrics.totalValueLocked}</p>
            </div>
          </div>
        ) : (
          <p className="text-sm text-gray-400">
            The subgraph did not return protocol metrics right now. On-chain reads in the app still
            work; indexed history and pages that depend on the subgraph show an unavailable state.
          </p>
        )}
      </div>
    </div>
  );
}
