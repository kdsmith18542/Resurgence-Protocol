'use client';
interface StatCardProps {
  label: string;
  value: string;
  sub?: string;
  loading?: boolean;
}

export default function StatCard({ label, value, sub, loading }: StatCardProps) {
  return (
    <div className="card p-4">
      <p className="text-xs text-gray-500">{label}</p>
      {loading ? (
        <div className="mt-1 h-8 w-24 animate-pulse rounded bg-gray-700" />
      ) : (
        <p className="mt-1 text-2xl font-semibold tabular text-ink">{value}</p>
      )}
      {sub && <p className="mt-0.5 text-xs text-gray-500">{sub}</p>}
    </div>
  );
}
