import Link from 'next/link';
import { PROTOCOL_FEE_BPS_CAP, PROTOCOL_FEE_BPS_DEFAULT, formatBpsPercent } from '@/lib/fees';

/**
 * The risks a staker should weigh, kept beside the pools rather than behind a link.
 * Plain presentational component, safe in server and client trees.
 */
export default function BeforeYouStake({ className = '' }: { className?: string }) {
  return (
    <aside className={`card h-fit p-5 text-sm ${className}`} aria-labelledby="before-you-stake">
      <h2 id="before-you-stake" className="text-base font-semibold">Before you stake</h2>
      <ul className="mt-3 space-y-3 text-gray-400">
        <li>
          <span className="font-medium text-ink">Rewards are RESURGE.</span> It has no market price yet, so a reward is
          a number of tokens, not dollars.
        </li>
        <li>
          <span className="font-medium text-ink">{formatBpsPercent(PROTOCOL_FEE_BPS_DEFAULT)} treasury fee</span> on
          rewards from dead-coin pools, taken when you claim. A vote can change it, never above{' '}
          {formatBpsPercent(PROTOCOL_FEE_BPS_CAP)}.
        </li>
        <li>
          <span className="font-medium text-ink">Rates can change.</span> Reward rates are set by token-holder votes
          and take effect only after the timelock delay.
        </li>
        <li>
          <span className="font-medium text-ink">Not audited yet.</span> Only stake tokens you are prepared to lose.
        </li>
      </ul>
      <Link href="/docs/" className="mt-4 inline-block text-sm font-semibold text-link hover:underline">
        How staking works
      </Link>
    </aside>
  );
}
