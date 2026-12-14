'use client';
import { useParams } from 'next/navigation';
import MovedPage from '@/components/MovedPage';

/** Pool pages now live at /pools/detail/. This keeps old links working. */
export function ClientPage() {
  const params = useParams();
  const poolAddress = (params?.poolAddress as string) ?? '';
  return <MovedPage to={`/pools/detail/?address=${encodeURIComponent(poolAddress)}`} label="This pool page" />;
}
