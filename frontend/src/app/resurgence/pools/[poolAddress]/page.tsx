import { ClientPage } from './ClientPage';

export function generateStaticParams() {
  return [
    // Native RESURGE staking pool and the DEADTEST dead-coin pool on the fresh hub.
    { poolAddress: '0xe0bD7c128E875fdE3B6c72C1cdC8f194feeF6018' },
    { poolAddress: '0xc3FD7768A43cE0d28E018534Dc0B705D7F172314' },
  ];
}

// Static export: only the paths above are emitted, no on-demand fallback.
export const dynamicParams = false;

export default function Page() {
  return <ClientPage />;
}
