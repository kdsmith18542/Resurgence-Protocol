import Link from 'next/link';

export default function DormancyProofsPage() {
  const chronoBase = (process.env.NEXT_PUBLIC_CHRONONODE_URL || 'https://chrono.resurge.cc').replace(/\/$/, '');

  return (
    <div className="space-y-8 text-left max-w-3xl mx-auto py-6">
      <div className="text-sm text-gray-400 flex items-center gap-2">
        <Link href="/resurgence" className="hover:text-ink transition-colors">Explorer</Link>
        <span>/</span>
        <span className="text-ink font-medium">Dormancy Proofs</span>
      </div>

      <div>
        <h1 className="text-3xl font-bold text-ink mb-2">Dormancy Proofs</h1>
        <p className="text-gray-400 text-sm">
          Proof-level detail is served by ChronoNode / BaaLS, not synthesized by this hub explorer.
        </p>
      </div>

      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700 space-y-4">
        <p className="text-sm text-gray-400">
          The live testnet hub keeps the zk v2 claim path disabled. Attested and legacy claims for the
          fresh hub are indexed on the claims pages, and raw proof records live in ChronoNode.
        </p>
        <div className="flex flex-wrap gap-4 pt-2">
          <a
            href={`${chronoBase}/proofs`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold text-blue-400 hover:underline"
          >
            Open ChronoNode Proof Explorer ↗
          </a>
          <Link href="/resurgence/legacy-claims/" className="text-sm font-semibold text-blue-400 hover:underline">
            View Legacy Claims →
          </Link>
        </div>
      </div>
    </div>
  );
}
