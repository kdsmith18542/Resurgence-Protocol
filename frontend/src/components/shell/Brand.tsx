import Link from 'next/link';

export default function Brand({ className = '' }: { className?: string }) {
  return (
    <Link href="/" className={`flex items-center gap-2.5 ${className}`} aria-label="Resurgence home">
      {/* eslint-disable-next-line @next/next/no-img-element -- static export, no image optimiser */}
      <img src="/brand/mark.png" alt="" width={28} height={26} className="h-[26px] w-[28px]" />
      <span className="font-display text-[17px] font-semibold tracking-tight text-ink">Resurgence</span>
    </Link>
  );
}
