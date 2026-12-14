'use client';
import Link from 'next/link';
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/**
 * Some pages used to exist twice under different addresses. The copies now send
 * visitors to the one kept, so old links and bookmarks still work. The site is a static
 * export with no server, so this happens in the browser.
 */
export default function MovedPage({ to, label }: { to: string; label: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(to);
  }, [router, to]);

  return (
    <div className="card mx-auto max-w-md p-6 text-center">
      <p className="text-ink font-medium">{label} has moved.</p>
      <Link href={to} className="mt-2 inline-block text-sm font-semibold text-link hover:underline">
        Open the new page
      </Link>
    </div>
  );
}
