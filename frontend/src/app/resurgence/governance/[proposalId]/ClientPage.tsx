'use client';
import { useParams } from 'next/navigation';
import MovedPage from '@/components/MovedPage';

/** Proposal pages now live at /governance/detail/. This keeps old links working. */
export function ClientPage() {
  const params = useParams();
  const proposalId = (params?.proposalId as string) ?? '';
  return <MovedPage to={`/governance/detail/?id=${encodeURIComponent(proposalId)}`} label="This proposal page" />;
}
