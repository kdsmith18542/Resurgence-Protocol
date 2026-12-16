'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import ProtocolFeeNotice from '@/components/ProtocolFeeNotice';
import { LoadingSpinner } from '@/components/StateComponents';
import { fetchTreasuryData, TreasuryData } from '@/lib/graphql';
import { formatTokenAmount, truncateAddress } from '@/lib/utils';
import { PROTOCOL_FEE_BPS_DEFAULT, formatBpsPercent } from '@/lib/fees';

/**
 * Treasury page.
 *
 * Renders protocol fee totals, per-pool breakdown and recent fee rows indexed
 * by the subgraph from `ProtocolFeePaid`, plus the current rate from
 * `ProtocolFeeUpdated`. When the subgraph URL is unset or the query returns
 * nothing, the page keeps an honest "not indexed yet" state and never shows
 * estimated or fabricated figures. Client component because it fetches at
 * runtime; safe under `output: 'export'`.
 */
function formatTimestamp(seconds: string): string {
  const ts = Number(seconds);
  if (!Number.isFinite(ts) || ts <= 0) return '—';
  return new Date(ts * 1000).toLocaleString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function TreasuryPage() {
  const [data, setData] = useState<TreasuryData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const result = await fetchTreasuryData();
      if (cancelled) return;
      setData(result);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const totalFees =
    data?.treasuries.reduce((sum, t) => sum + BigInt(t.totalAmount || '0'), 0n) ?? 0n;
  const totalFeeCount =
    data?.treasuries.reduce((sum, t) => sum + BigInt(t.feeCount || '0'), 0n) ?? 0n;
  const treasuryCount = data?.treasuries.length ?? 0;
  const hasFeeData = !!data && (data.treasuries.length > 0 || data.events.length > 0);
  const configBps = data?.config ? BigInt(data.config.currentBps) : null;
  const rateLabel = formatBpsPercent(configBps ?? PROTOCOL_FEE_BPS_DEFAULT);

  return (
    <div className="space-y-8 text-left max-w-4xl mx-auto py-6">
      {/* Breadcrumb */}
      <div className="text-sm text-gray-400 flex items-center gap-2">
        <Link href="/resurgence" className="hover:text-ink transition-colors">Explorer</Link>
        <span>/</span>
        <span className="text-ink font-medium">Treasury &amp; Fees</span>
      </div>

      {/* Header */}
      <div>
        <h1 className="text-3xl font-bold text-ink mb-2">Protocol Treasury</h1>
        <p className="text-gray-400 text-sm">
          How the protocol fee works, and the treasury fees indexed by the subgraph.
        </p>
      </div>

      {/* Fee mechanics */}
      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700 space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-ink mb-2">Where treasury value comes from</h2>
          <p className="text-sm text-gray-400 leading-relaxed">
            Each dead-coin staking pool charges a protocol fee on claimed RESURGE rewards. The fee is minted to the
            pool&apos;s treasury address (normally the DAO timelock) at claim time, so it is paid out of rewards — never
            out of the staked dead coins. The rate is a governance parameter and the pool contract rejects changes
            above the hard cap.
          </p>
        </div>
        <ProtocolFeeNotice />
      </div>

      {loading ? (
        <LoadingSpinner label="Loading treasury data..." />
      ) : (
        <>
          {/* Current fee rate + treasury totals */}
          {hasFeeData && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
                <p className="text-2xl font-bold text-ink">{formatTokenAmount(totalFees)}</p>
                <p className="text-xs text-gray-400 mt-1 leading-tight">Total protocol fees</p>
                <p className="text-xs text-gray-600 mt-0.5">RESURGE</p>
              </div>
              <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
                <p className="text-2xl font-bold text-ink">{totalFeeCount.toString()}</p>
                <p className="text-xs text-gray-400 mt-1 leading-tight">Indexed fee events</p>
                <p className="text-xs text-gray-600 mt-0.5">ProtocolFeePaid</p>
              </div>
              <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
                <p className="text-2xl font-bold text-ink">{treasuryCount}</p>
                <p className="text-xs text-gray-400 mt-1 leading-tight">Treasury addresses</p>
                <p className="text-xs text-gray-600 mt-0.5">receiving fees</p>
              </div>
              <div className="bg-gray-800 rounded-xl p-4 border border-gray-700">
                <p className="text-2xl font-bold text-ink">{rateLabel}</p>
                <p className="text-xs text-gray-400 mt-1 leading-tight">Current protocol fee</p>
                <p className="text-xs text-gray-600 mt-0.5">
                  {data?.config
                    ? `updated ${formatTimestamp(data.config.updatedAt)}`
                    : 'contract default (no update indexed)'}
                </p>
              </div>
            </div>
          )}

          {data && !hasFeeData && (
            <div className="bg-gray-800 rounded-xl p-5 border border-gray-700">
              <p className="text-xs uppercase tracking-wide text-gray-400">Current protocol fee</p>
              <p className="text-2xl font-bold text-ink mt-1">
                {data.config ? formatBpsPercent(BigInt(data.config.currentBps)) : formatBpsPercent(PROTOCOL_FEE_BPS_DEFAULT)}
              </p>
              {data.config ? (
                <p className="text-xs text-gray-500 mt-1">
                  Last changed {formatTimestamp(data.config.updatedAt)} (ProtocolFeeUpdated).
                </p>
              ) : (
                <p className="text-xs text-gray-500 mt-1">
                  Contract default — no <code className="bg-gray-700 px-1 rounded text-gray-300">ProtocolFeeUpdated</code>{' '}
                  event has been indexed.
                </p>
              )}
            </div>
          )}

          {/* Fees by pool */}
          {hasFeeData && data!.pools.length > 0 && (
            <section>
              <h2 className="text-xl font-semibold text-ink mb-4">Fees by pool (top 10)</h2>
              <div className="bg-gray-800 rounded-xl border border-gray-700 overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-700 text-gray-400 text-xs uppercase">
                      <th className="text-left px-4 py-3">Pool</th>
                      <th className="text-right px-4 py-3">Fee events</th>
                      <th className="text-right px-4 py-3">Total fees</th>
                      <th className="text-right px-4 py-3">Last paid</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data!.pools.map((poolFee) => (
                      <tr
                        key={poolFee.id}
                        className="border-b border-gray-700/50 last:border-0 hover:bg-gray-700/30 transition-colors"
                      >
                        <td className="px-4 py-3">
                          <Link
                            href={`/pools/detail/?address=${poolFee.pool.poolAddress}`}
                            className="font-mono text-ink text-xs hover:text-blue-400"
                          >
                            {truncateAddress(poolFee.pool.deadCoinToken)}
                          </Link>
                          <p className="text-gray-500 text-xs mt-0.5">
                            Pool: {truncateAddress(poolFee.pool.poolAddress)}
                          </p>
                        </td>
                        <td className="px-4 py-3 text-right text-gray-300">{poolFee.feeCount}</td>
                        <td className="px-4 py-3 text-right text-ink font-medium">
                          {formatTokenAmount(BigInt(poolFee.totalAmount || '0'))}
                        </td>
                        <td className="px-4 py-3 text-right text-gray-400 text-xs">
                          {formatTimestamp(poolFee.lastPaidAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Recent fee events */}
          {hasFeeData && data!.events.length > 0 && (
            <section>
              <h2 className="text-xl font-semibold text-ink mb-4">Recent protocol fees</h2>
              <div className="bg-gray-800 rounded-xl border border-gray-700 overflow-hidden">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-gray-700 text-gray-400 text-xs uppercase">
                      <th className="text-left px-4 py-3">Time</th>
                      <th className="text-left px-4 py-3">Pool</th>
                      <th className="text-left px-4 py-3">Treasury</th>
                      <th className="text-right px-4 py-3">Amount</th>
                      <th className="text-right px-4 py-3">Tx</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data!.events.map((fee) => (
                      <tr
                        key={fee.id}
                        className="border-b border-gray-700/50 last:border-0 hover:bg-gray-700/30 transition-colors"
                      >
                        <td className="px-4 py-3 text-gray-400 text-xs whitespace-nowrap">
                          {formatTimestamp(fee.timestamp)}
                        </td>
                        <td className="px-4 py-3">
                          <Link
                            href={`/pools/detail/?address=${fee.pool.poolAddress}`}
                            className="font-mono text-gray-300 text-xs hover:text-blue-400"
                          >
                            {truncateAddress(fee.pool.deadCoinToken)}
                          </Link>
                        </td>
                        <td className="px-4 py-3 font-mono text-gray-300 text-xs">
                          {truncateAddress(fee.treasury)}
                        </td>
                        <td className="px-4 py-3 text-right text-ink font-medium">
                          {formatTokenAmount(BigInt(fee.amount || '0'))}
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-gray-500 text-xs">
                          {truncateAddress(fee.transactionHash)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="text-xs text-gray-600 mt-3">
                Showing the {data!.events.length} most recent indexed fee events. Amounts are in RESURGE.
              </p>
            </section>
          )}

          {/* Unreachable / unconfigured subgraph: unknown, not zero */}
          {!data && (
            <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
              <h2 className="text-lg font-semibold text-ink mb-3">Treasury data unavailable</h2>
              <p className="text-gray-400 text-sm">
                The subgraph is unreachable or not configured, so treasury totals and fee events are
                unknown here — not zero. Check the explorer or the on-chain{' '}
                <code className="bg-gray-700 px-1 rounded text-gray-300">ProtocolFeePaid</code> logs.
              </p>
            </div>
          )}

          {/* Honest empty state when the subgraph responded but has no fee events */}
          {data && !hasFeeData && (
            <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
              <h2 className="text-lg font-semibold text-ink mb-3">No indexed treasury fees yet</h2>
              <div className="bg-gray-900/50 rounded-lg p-5 border border-gray-700/60 text-center">
                <p className="text-yellow-400 font-medium">No treasury totals available</p>
                <p className="text-gray-400 text-sm mt-2 max-w-xl mx-auto leading-relaxed">
                  The subgraph indexes <code className="bg-gray-700 px-1 rounded text-gray-300">ProtocolFeePaid</code>{' '}
                  and <code className="bg-gray-700 px-1 rounded text-gray-300">ProtocolFeeUpdated</code>, but no fee
                  events have been recorded so far. If the subgraph URL is not configured, this page also cannot read
                  treasury data. This page intentionally shows no figures rather than estimates or mock data.
                </p>
                <p className="text-gray-500 text-xs mt-3">
                  Totals will appear here once fee events are indexed by the subgraph.
                </p>
              </div>
            </div>
          )}

          {/* What is available now */}
          <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
            <h2 className="text-lg font-semibold text-ink mb-3">What you can check today</h2>
            <ul className="space-y-2 text-sm text-gray-400">
              <li>
                <span className="text-gray-300 font-medium">Rewards distributed</span> — total RESURGE claimed is tracked in{' '}
                <Link href="/analytics" className="text-blue-400 hover:text-blue-300">Protocol Analytics</Link>.
              </li>
              <li>
                <span className="text-gray-300 font-medium">Your own claims</span> — per-claim history is shown in the{' '}
                <Link href="/dashboard" className="text-blue-400 hover:text-blue-300">Dashboard</Link>.
              </li>
              <li>
                <span className="text-gray-300 font-medium">On-chain fee events</span> — the pool contracts emit{' '}
                <code className="bg-gray-700 px-1 rounded text-gray-300">ProtocolFeePaid</code> and{' '}
                <code className="bg-gray-700 px-1 rounded text-gray-300">ProtocolFeeUpdated</code>; this page reads
                those indexed events, and the raw logs are also visible in a block explorer.
              </li>
            </ul>
          </div>
        </>
      )}
    </div>
  );
}
