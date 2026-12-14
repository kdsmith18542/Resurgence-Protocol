'use client';
import { PoolInfo } from '@/types';
import { formatTokenAmount, truncateAddress } from '@/lib/utils';
import Link from 'next/link';

interface PoolCardProps {
  pool: PoolInfo;
  isSpoke?: boolean;
  /** Without a wallet the card shows pool facts only; the buttons ask to connect. */
  connected?: boolean;
  onStake?: () => void;
  onUnstake?: () => void;
  onClaim?: () => void;
}

const SECONDS_PER_DAY = 86_400n;

/**
 * One staking pool. It shows the reward as RESURGE paid out per day and shared by
 * everyone in the pool, rather than a percentage: RESURGE has no price, so a big
 * percentage would look like a dollar yield it isn't.
 */
export default function PoolCard({ pool, isSpoke, connected = true, onStake, onUnstake, onClaim }: PoolCardProps) {
  const dailyReward = pool.rewardRate * SECONDS_PER_DAY;
  const name = pool.deadCoinSymbol && pool.deadCoinSymbol !== '???' ? pool.deadCoinSymbol : pool.deadCoinName || 'Unknown token';
  const hasStake = pool.stakedAmount > 0n;
  const hasRewards = pool.userRewards > 0n;

  return (
    <article className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <Link href={`/pools/detail/?address=${pool.address}`} className="text-lg font-semibold text-ink hover:text-link">
            {name}
          </Link>
          <p className="font-mono text-xs text-gray-500" title={pool.deadCoinAddress}>
            Token {truncateAddress(pool.deadCoinAddress)}
          </p>
        </div>
        <button type="button" onClick={onStake} className="btn btn-primary">
          {connected ? 'Stake' : 'Connect to stake'}
        </button>
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-xs text-gray-500">Staked by everyone</dt>
          <dd className="font-medium tabular text-ink">{formatTokenAmount(pool.totalStaked)}</dd>
        </div>
        <div>
          <dt className="text-xs text-gray-500">Stakers</dt>
          <dd className="font-medium tabular text-ink">{pool.stakerCount}</dd>
        </div>
        <div className="col-span-2 sm:col-span-1">
          <dt className="text-xs text-gray-500">Rewards</dt>
          <dd className="font-medium tabular text-ink">
            {formatTokenAmount(dailyReward)} RESURGE a day
            <span className="block text-xs font-normal text-gray-500">shared by all stakers</span>
          </dd>
        </div>
      </dl>

      {connected && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4 text-sm">
          <p className="text-gray-400">
            You have <span className="font-medium tabular text-ink">{formatTokenAmount(pool.stakedAmount)}</span> staked
            and <span className="font-medium tabular text-ink">{formatTokenAmount(pool.userRewards)} RESURGE</span> to claim.
          </p>
          <div className="flex gap-2">
            <button type="button" onClick={onUnstake} disabled={!hasStake} className="btn btn-secondary">
              Unstake
            </button>
            <button type="button" onClick={onClaim} disabled={!hasRewards} className="btn btn-secondary">
              {isSpoke ? 'Claim on Arbitrum' : 'Claim'}
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
