import type { IconName } from './nav';

const PATHS: Record<IconName, string> = {
  portfolio: 'M4 7h16v12H4zM9 7V5h6v2M4 12h16',
  stake: 'M12 3l8 4-8 4-8-4 8-4zM4 12l8 4 8-4M4 17l8 4 8-4',
  exit: 'M14 4h5v16h-5M10 8l-4 4 4 4M6 12h10',
  claim: 'M12 3v12M7 10l5 5 5-5M5 20h14',
  governance: 'M4 20h16M6 20V10M10 20V10M14 20V10M18 20V10M3 10l9-6 9 6z',
  analytics: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  treasury: 'M3 10h18M5 10v8M19 10v8M9 10v8M15 10v8M3 20h18M12 3l9 5H3z',
  contracts: 'M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6',
  status: 'M3 12h4l3-7 4 14 3-7h4',
  explorer: 'M11 4a7 7 0 1 1 0 14 7 7 0 0 1 0-14zM20 20l-4-4',
  docs: 'M5 4h10l4 4v12H5zM9 12h6M9 16h6M9 8h3',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
};

export default function Icon({ name, className = 'h-5 w-5' }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'more' ? 3 : 1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}
