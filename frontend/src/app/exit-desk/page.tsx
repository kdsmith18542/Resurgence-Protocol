'use client';
import Link from 'next/link';
import { useState } from 'react';
import { EXIT_DESK, formatCents, quoteSale } from '@/lib/exitDesk';

export default function ExitDeskPage() {
  const [count, setCount] = useState(3);
  const q = quoteSale(count);

  return (
    <div>
      <div className="mb-6 max-w-3xl">
        <h1 className="text-3xl font-semibold">Exit desk</h1>
        <p className="mt-1 text-gray-400">
          Sell tokens from failed projects to the protocol for {formatCents(EXIT_DESK.priceCents)} each. You get a real,
          on-chain sale for your records, and the tokens leave your wallet for good.
        </p>
      </div>

      <div className="card mb-6 border-caution-700/40 bg-caution-950 p-5" role="status">
        <h2 className="text-base font-semibold text-caution-200">Not open yet</h2>
        <p className="mt-1 text-sm text-caution-200">
          The desk opens on Arbitrum One after an audit and a legal review. Each token is listed by a token-holder vote
          with the evidence that its project failed. Until then, this page shows how a sale will work.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section className="card p-5" aria-labelledby="estimate">
          <h2 id="estimate" className="text-lg font-semibold">Estimate a sale</h2>
          <label className="mt-4 block text-sm text-gray-400" htmlFor="token-count">
            How many different tokens would you sell in one go? Up to {EXIT_DESK.maxTokensPerSale}.
          </label>
          <div className="mt-2 flex items-center gap-3">
            <input
              id="token-count"
              type="range"
              min={1}
              max={EXIT_DESK.maxTokensPerSale}
              value={count}
              onChange={(e) => setCount(Number(e.target.value))}
              className="w-full accent-accent-600"
            />
            <span className="w-10 text-right text-lg font-semibold tabular text-ink">{q.n}</span>
          </div>

          <dl className="mt-5 divide-y divide-line text-sm">
            <div className="flex justify-between gap-4 py-2.5">
              <dt className="text-gray-400">You receive</dt>
              <dd className="text-right tabular text-ink">
                {q.n} × {formatCents(EXIT_DESK.priceCents)} = {formatCents(q.receivedCents)} USDC
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2.5">
              <dt className="text-gray-400">Fee</dt>
              <dd className="text-right tabular text-ink">
                {formatCents(EXIT_DESK.firstFeeCents)}
                {q.n > 1 && <> + {q.n - 1} × {formatCents(EXIT_DESK.extraFeeCents)}</>} = {formatCents(q.feeCents)}
                <span className="block text-xs text-gray-500">or {q.feeEth.toFixed(4)} ETH</span>
              </dd>
            </div>
            <div className="flex justify-between gap-4 py-2.5 font-semibold">
              <dt className="text-ink">You pay in total</dt>
              <dd className="tabular text-ink">{formatCents(q.netCents)}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-gray-500">
            The desk will show the exact amounts from the contract before you sign. Ask a tax adviser how a sale like this
            applies to you.
          </p>
        </section>

        <aside className="space-y-4">
          <section className="card p-5 text-sm" aria-labelledby="fee-goes">
            <h2 id="fee-goes" className="text-base font-semibold">Where the fee goes</h2>
            <ol className="mt-3 list-decimal space-y-2 pl-5 text-gray-400">
              <li>
                First it puts back the {formatCents(EXIT_DESK.priceCents)} a token that the sale paid you, so the desk can
                keep buying.
              </li>
              <li>Half of the rest goes to the protocol treasury.</li>
              <li>The other half buys RESURGE on the market and burns it, once a market exists.</li>
            </ol>
            <p className="mt-3 text-gray-400">Stakers get no share of desk fees.</p>
          </section>

          <section className="card p-5 text-sm" aria-labelledby="desk-rules">
            <h2 id="desk-rules" className="text-base font-semibold">Rules that protect sellers</h2>
            <ul className="mt-3 space-y-2 text-gray-400">
              <li>No vote can raise either fee above {formatCents(EXIT_DESK.feeCapCents)}.</li>
              <li>The desk buys each token at most {EXIT_DESK.maxLotsPerTokenPerDay} times a day.</li>
              <li>Sold tokens go to a vault that can only burn them.</li>
              <li>Fee changes wait out a timelock of at least two days.</li>
            </ul>
            <Link href="/docs/" className="mt-3 inline-block font-semibold text-link hover:underline">
              Read how the protocol works
            </Link>
          </section>
        </aside>
      </div>
    </div>
  );
}
