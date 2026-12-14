import Link from 'next/link';
import { CONTRACTS } from '@/lib/contracts';

const HUB_CHAIN_ID = 421614;

export default function OracleStatusPage() {
  const registry = CONTRACTS[HUB_CHAIN_ID]?.LegacyClaimRegistry || '';
  const controller = CONTRACTS[HUB_CHAIN_ID]?.DormancyRewardController || '';
  const verifier = CONTRACTS[HUB_CHAIN_ID]?.SP1DormancyVerifier || '';
  const verifierV2 = CONTRACTS[HUB_CHAIN_ID]?.SP1DormancyVerifierV2 || '';

  return (
    <div className="space-y-8 text-left max-w-4xl mx-auto py-6">
      <div className="text-sm text-gray-400 flex items-center gap-2">
        <Link href="/resurgence" className="hover:text-ink transition-colors">Explorer</Link>
        <span>/</span>
        <span className="text-ink font-medium">Oracle Status</span>
      </div>

      <div>
        <h1 className="text-3xl font-bold text-ink mb-2">Oracle Registries</h1>
        <p className="text-gray-400 text-sm">
          Non-EVM dormancy claims on Arbitrum Sepolia. The protocol pays a fixed RESURGE dormancy
          bounty; first valid claim wins and the claimant never receives the dormant assets.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Link href="/resurgence/legacy-claims/" className="bg-gray-800 rounded-xl p-6 border border-gray-700 hover:border-gray-500 transition-colors flex flex-col justify-between">
          <div>
            <h3 className="text-lg font-semibold text-ink mb-1">Claim Records</h3>
            <p className="text-sm text-gray-400">Indexed attested and legacy non-EVM claims, with status and minted rewards.</p>
          </div>
          <span className="text-blue-400 text-xs font-semibold uppercase mt-4">View Claims →</span>
        </Link>

        <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
          <h3 className="text-lg font-semibold text-ink mb-2">Live hub status</h3>
          <div className="text-sm text-gray-400 space-y-2 pt-2">
            <div className="flex justify-between gap-4 border-b border-gray-700/60 pb-1">
              <span>Oracle submitter (BaaLS)</span>
              <span className="text-ink font-mono text-xs">0x01DD…B6Bc</span>
            </div>
            <div className="flex justify-between gap-4 border-b border-gray-700/60 pb-1">
              <span>LegacyClaimRegistry</span>
              <span className="text-ink font-mono text-xs">{registry ? `${registry.slice(0, 8)}…${registry.slice(-4)}` : '—'}</span>
            </div>
            <div className="flex justify-between gap-4 border-b border-gray-700/60 pb-1">
              <span>Reward controller</span>
              <span className="text-ink font-mono text-xs">{controller ? `${controller.slice(0, 8)}…${controller.slice(-4)}` : '—'}</span>
            </div>
            <div className="flex justify-between gap-4 border-b border-gray-700/60 pb-1">
              <span>zk verifier (v2, active)</span>
              <span className="text-ink font-mono text-xs">{verifierV2 ? `${verifierV2.slice(0, 8)}…${verifierV2.slice(-4)}` : '—'}</span>
            </div>
            <div className="flex justify-between gap-4 border-b border-gray-700/60 pb-1">
              <span>zk verifier (v1, retired)</span>
              <span className="text-ink font-mono text-xs">{verifier ? `${verifier.slice(0, 8)}…${verifier.slice(-4)}` : '—'}</span>
            </div>
            <div className="flex justify-between gap-4">
              <span>zk claim path</span>
              <span className="text-ink font-semibold">Testnet canary (BTC 10 blocks, 500 RESURGE)</span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
