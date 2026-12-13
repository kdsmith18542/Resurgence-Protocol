import { PROTOCOL_FEE_BPS_CAP, PROTOCOL_FEE_BPS_DEFAULT, formatBpsPercent } from '@/lib/fees';

/**
 * Plain-English treasury fee disclosure. Pure presentational component with no
 * hooks, so it can be used from both server (docs) and client (claim modal)
 * trees.
 */
export default function ProtocolFeeNotice({ className = '' }: { className?: string }) {
  return (
    <div className={`bg-gray-900/60 border border-gray-700 rounded-lg p-3 text-xs text-gray-400 leading-relaxed ${className}`}>
      <p>
        <span className="font-semibold text-gray-300">Treasury fee: </span>
        A {formatBpsPercent(PROTOCOL_FEE_BPS_DEFAULT)} protocol fee (capped at{' '}
        {formatBpsPercent(PROTOCOL_FEE_BPS_CAP)}) is taken from RESURGE rewards earned on dead-coin pools at claim
        time and sent to the DAO treasury. Rewards from the RESURGE staking pool are not charged this fee.
      </p>
    </div>
  );
}
