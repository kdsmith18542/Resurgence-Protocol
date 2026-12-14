import Link from 'next/link';

const ACTIONS = [
  {
    href: '/pools/',
    title: 'Stake dead tokens',
    body: 'Put tokens from a failed project to work. Rewards are paid in RESURGE, and you can unstake whenever you like.',
    cta: 'See the pools',
  },
  {
    href: '/exit-desk/',
    title: 'Sell them at the exit desk',
    body: 'Sell listed dead tokens for a fixed $0.01 each, so the sale is on record. The fee is shown before you sign.',
    cta: 'How the desk works',
  },
  {
    href: '/non-evm-claims/',
    title: 'Claim for dormant coins',
    body: 'Hold Bitcoin or Dogecoin that has not moved in years? Prove it and claim RESURGE without moving the coins.',
    cta: 'Start a claim',
  },
];

const FACTS = [
  { label: 'Rewards', value: 'Paid in RESURGE, which has no market price yet' },
  { label: 'Treasury fee', value: '10% of rewards from dead-coin pools, never more than 30%' },
  { label: 'Changes', value: 'Voted by RESURGE holders and delayed by a timelock' },
  { label: 'Audit', value: 'Not audited yet. Testnet only for now' },
];

export default function Home() {
  return (
    <div className="space-y-10">
      <section className="max-w-3xl">
        <p className="eyebrow mb-3">Resurgence Protocol</p>
        <h1 className="text-4xl font-semibold leading-tight sm:text-5xl text-balance">
          A second life for tokens from failed projects
        </h1>
        <p className="mt-4 text-lg text-gray-400">
          Stake them, sell them for the record, or claim for coins you have left untouched. Every rule, fee and
          change is public and voted on by token holders.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/pools/" className="btn btn-primary">Stake tokens</Link>
          <Link href="/docs/" className="btn btn-secondary">Read how it works</Link>
        </div>
      </section>

      <section className="grid gap-4 md:grid-cols-3" aria-label="What you can do">
        {ACTIONS.map((a) => (
          <Link key={a.href} href={a.href} className="card group flex flex-col p-5 transition-colors hover:border-accent-500">
            <h2 className="text-lg font-semibold">{a.title}</h2>
            <p className="mt-2 flex-1 text-sm text-gray-400">{a.body}</p>
            <span className="mt-4 text-sm font-semibold text-link group-hover:underline">{a.cta}</span>
          </Link>
        ))}
      </section>

      <section className="card p-5" aria-labelledby="facts">
        <h2 id="facts" className="text-base font-semibold">Good to know</h2>
        <dl className="mt-3 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {FACTS.map((f) => (
            <div key={f.label}>
              <dt className="text-xs text-gray-500">{f.label}</dt>
              <dd className="mt-0.5 text-sm text-ink">{f.value}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}
