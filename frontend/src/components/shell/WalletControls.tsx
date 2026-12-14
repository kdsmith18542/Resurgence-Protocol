'use client';
import { useEffect, useRef, useState } from 'react';
import { useAccount, useChainId, useDisconnect, useSwitchChain } from 'wagmi';
import WalletConnectModal from '../WalletConnectModal';
import DelegateVotes from '../DelegateVotes';
import EmergencyControls from '../EmergencyControls';
import { truncateAddress } from '@/lib/utils';
import { CHAIN_NAMES } from '@/lib/contracts';
import { WALLET_PROMPT_EVENT } from '@/lib/walletPrompt';

const HUB_CHAINS = [
  { id: 42161, name: 'Arbitrum One' },
  { id: 421614, name: 'Arbitrum Sepolia' },
];

const SPOKE_CHAINS = [
  { id: 137, name: 'Polygon' },
  { id: 80002, name: 'Amoy' },
  { id: 56, name: 'BNB Chain' },
  { id: 97, name: 'BSC Testnet' },
  { id: 8453, name: 'Base' },
  { id: 84532, name: 'Base Sepolia' },
];

function chainName(id: number): string {
  return CHAIN_NAMES[id] ?? `Chain ${id}`;
}

function isHubChain(id: number): boolean {
  return HUB_CHAINS.some((c) => c.id === id);
}

function NetworkMenu() {
  const chainId = useChainId();
  const { switchChain } = useSwitchChain();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const option = (chain: { id: number; name: string }) => (
    <button
      key={chain.id}
      type="button"
      role="menuitemradio"
      aria-checked={chain.id === chainId}
      onClick={() => {
        switchChain({ chainId: chain.id });
        setOpen(false);
      }}
      className={`w-full rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-inset ${
        chain.id === chainId ? 'bg-inset font-medium text-ink' : 'text-body'
      }`}
    >
      {chain.name}
    </button>
  );

  return (
    <div className="relative hidden sm:block" ref={box}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="btn btn-secondary"
      >
        <span className="h-2 w-2 rounded-full bg-good-500" aria-hidden="true" />
        {chainName(chainId)}
        <span className="text-xs font-medium text-muted">{isHubChain(chainId) ? 'Hub' : 'Spoke'}</span>
      </button>
      {open && (
        <div role="menu" className="card absolute right-0 z-50 mt-2 w-56 p-1.5">
          <p className="eyebrow px-2.5 pb-1 pt-1.5">Hub, where rewards are paid</p>
          {HUB_CHAINS.map(option)}
          <p className="eyebrow mt-1 border-t border-line px-2.5 pb-1 pt-2">Spokes, rewards sent to the hub</p>
          {SPOKE_CHAINS.map(option)}
        </div>
      )}
    </div>
  );
}

export default function WalletControls() {
  const [walletOpen, setWalletOpen] = useState(false);
  const [delegateOpen, setDelegateOpen] = useState(false);
  const { address, isConnected } = useAccount();
  const { disconnect } = useDisconnect();

  useEffect(() => {
    const open = () => setWalletOpen(true);
    window.addEventListener(WALLET_PROMPT_EVENT, open);
    return () => window.removeEventListener(WALLET_PROMPT_EVENT, open);
  }, []);

  return (
    <>
      <div className="flex items-center gap-2">
        {isConnected ? (
          <>
            <NetworkMenu />
            <button type="button" onClick={() => setDelegateOpen(true)} className="btn btn-secondary hidden xl:inline-flex">
              Delegate votes
            </button>
            <EmergencyControls />
            <span className="pill hidden font-mono sm:inline-flex" title={address}>
              {truncateAddress(address || '')}
            </span>
            <button type="button" onClick={() => disconnect()} className="btn btn-secondary">
              Disconnect
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setWalletOpen(true)} className="btn btn-primary">
            Connect wallet
          </button>
        )}
      </div>
      {/* Portals stay outside the sticky bar so position:fixed is relative to the page. */}
      <WalletConnectModal isOpen={walletOpen} onClose={() => setWalletOpen(false)} />
      <DelegateVotes isOpen={delegateOpen} onClose={() => setDelegateOpen(false)} />
    </>
  );
}
