import Link from 'next/link';

export default function CcipLogsPage() {
  return (
    <div className="space-y-8 text-left max-w-4xl mx-auto py-6">
      <div className="text-sm text-gray-400 flex items-center gap-2">
        <Link href="/resurgence" className="hover:text-ink transition-colors">Explorer</Link>
        <span>/</span>
        <span className="text-ink font-medium">CCIP Messages</span>
      </div>

      <div>
        <h1 className="text-3xl font-bold text-ink mb-2">CCIP cross-chain bridge logs</h1>
        <p className="text-gray-400 text-sm">
          Chainlink CCIP cross-chain messaging status for the Resurgence hub.
        </p>
      </div>

      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
        <p className="text-ink font-medium">Cross-chain messaging is not deployed on this hub.</p>
        <p className="mt-2 text-sm text-gray-400">
          The fresh Arbitrum Sepolia hub is single-chain: there is no CCIP receiver, spoke, or relay
          route live, so there are no messages to list. The bridge remains a Phase E workstream and
          requires its own audit.
        </p>
        <Link href="/resurgence" className="mt-4 inline-block text-sm font-semibold text-blue-400 hover:underline">
          Back to Explorer
        </Link>
      </div>
    </div>
  );
}
