export type NavItem = {
  href: string;
  label: string;
  /** Short label for the phone tab bar. */
  short?: string;
  icon: IconName;
};

export type IconName =
  | 'portfolio'
  | 'stake'
  | 'exit'
  | 'claim'
  | 'governance'
  | 'analytics'
  | 'treasury'
  | 'contracts'
  | 'status'
  | 'explorer'
  | 'docs'
  | 'more';

/** What a visitor does on the site. */
export const USE_NAV: NavItem[] = [
  { href: '/dashboard/', label: 'Portfolio', icon: 'portfolio' },
  { href: '/pools/', label: 'Stake', icon: 'stake' },
  { href: '/exit-desk/', label: 'Exit desk', icon: 'exit' },
  { href: '/non-evm-claims/', label: 'Claim dormant coins', short: 'Claim', icon: 'claim' },
];

/** How the protocol is run, and the records behind it. */
export const PROTOCOL_NAV: NavItem[] = [
  { href: '/governance/', label: 'Governance', icon: 'governance' },
  { href: '/analytics/', label: 'Analytics', icon: 'analytics' },
  { href: '/resurgence/treasury/', label: 'Treasury and fees', icon: 'treasury' },
  { href: '/resurgence/contracts/', label: 'Contracts and proofs', icon: 'contracts' },
  { href: '/resurgence/subgraph-status/', label: 'System status', icon: 'status' },
  { href: '/resurgence/', label: 'Explorer', icon: 'explorer' },
  { href: '/docs/', label: 'Docs', icon: 'docs' },
];

function normalize(path: string) {
  return path.endsWith('/') ? path : `${path}/`;
}

/**
 * True when `href` is the page shown, or a page inside it. The explorer root only matches
 * itself, since every /resurgence/* page has its own entry or belongs to the explorer.
 */
export function isActive(pathname: string | null, href: string): boolean {
  if (!pathname) return false;
  const current = normalize(pathname);
  if (href === '/resurgence/') {
    const owned =
      PROTOCOL_NAV.some((item) => item.href !== href && current.startsWith(item.href)) ||
      current.startsWith('/resurgence/pools/') ||
      current.startsWith('/resurgence/governance/');
    return current.startsWith(href) && !owned;
  }
  if (href === '/pools/' && current.startsWith('/resurgence/pools/')) return true;
  if (href === '/governance/' && current.startsWith('/resurgence/governance/')) return true;
  return current === href || current.startsWith(href);
}
