'use client';
import Link from 'next/link';
import { useState } from 'react';
import { useAccount, useDisconnect, useChainId, useSwitchChain } from 'wagmi';
import WalletConnectModal from './WalletConnectModal';
import DelegateVotes from './DelegateVotes';
import EmergencyControls from './EmergencyControls';
import { truncateAddress } from '@/lib/utils';
import { CHAIN_NAMES } from '@/lib/contracts';

const HUB_CHAINS = [
  { id: 42161,  name: 'Arbitrum One',     badge: 'HUB' },
  { id: 421614, name: 'Arbitrum Sepolia', badge: 'HUB' },
];

const SPOKE_CHAINS = [
  { id: 137,   name: 'Polygon',      badge: 'SPOKE' },
  { id: 80002, name: 'Amoy',         badge: 'SPOKE' },
  { id: 56,    name: 'BNB Chain',    badge: 'SPOKE' },
  { id: 97,    name: 'BSC Testnet',  badge: 'SPOKE' },
  { id: 8453,  name: 'Base',         badge: 'SPOKE' },
  { id: 84532, name: 'Base Sepolia', badge: 'SPOKE' },
];

const ALL_CHAINS = [...HUB_CHAINS, ...SPOKE_CHAINS];

function chainName(id: number): string {
  return CHAIN_NAMES[id] ?? `Chain ${id}`;
}

function isHubChain(id: number): boolean {
  return HUB_CHAINS.some(c => c.id === id);
}

export default function Header() {
  const [isWalletModalOpen, setIsWalletModalOpen] = useState(false);
  const [isDelegateModalOpen, setIsDelegateModalOpen] = useState(false);
  const [isNetworkOpen, setIsNetworkOpen] = useState(false);
  const { address, isConnected } = useAccount();
  const chainId = useChainId();
  const { disconnect } = useDisconnect();
  const { switchChain } = useSwitchChain();

  return (
    <>
    <header
      className="sticky top-0 z-40 w-full"
      style={{
        background: 'rgba(6, 13, 10, 0.92)',
        backdropFilter: 'blur(20px)',
        WebkitBackdropFilter: 'blur(20px)',
        borderBottom: '1px solid rgba(16, 185, 129, 0.15)',
        boxShadow: '0 1px 0 rgba(16, 185, 129, 0.08), 0 4px 20px rgba(0, 0, 0, 0.4)',
      }}
    >
      <div className="max-w-7xl mx-auto px-4 h-16 flex items-center justify-between">
        <Link
          href="/"
          className="text-xl font-bold transition-colors"
          style={{
            fontFamily: 'var(--font-display)',
            background: 'var(--gradient-primary)',
            WebkitBackgroundClip: 'text',
            WebkitTextFillColor: 'transparent',
            backgroundClip: 'text',
          }}
        >
          Resurgence Protocol
        </Link>

        <nav className="hidden md:flex items-center gap-6">
          <Link href="/dashboard" className="text-sm text-gray-400 hover:text-emerald-400 transition-colors">Dashboard</Link>
          <Link href="/pools" className="text-sm text-gray-400 hover:text-emerald-400 transition-colors">Staking Pools</Link>
          <Link href="/governance" className="text-sm text-gray-400 hover:text-emerald-400 transition-colors">Governance</Link>
          <Link href="/non-evm-claims" className="text-sm text-gray-400 hover:text-emerald-400 transition-colors">Claim Wizard</Link>
          <Link href="/analytics" className="text-sm text-gray-400 hover:text-emerald-400 transition-colors">Analytics</Link>
          <Link href="/docs" className="text-sm text-gray-400 hover:text-emerald-400 transition-colors">Docs</Link>
        </nav>

        <div className="flex items-center gap-3">
          {isConnected ? (
            <>
              {chainId && (
                <div className="relative hidden sm:block">
                  <button
                    onClick={() => setIsNetworkOpen(v => !v)}
                    className="text-xs text-gray-300 px-3 py-1.5 rounded-lg transition-colors flex items-center gap-1.5 border"
                    style={{ background: 'rgba(255,255,255,0.05)', borderColor: 'rgba(16,185,129,0.2)' }}
                  >
                    <span className={`text-[10px] font-bold px-1 py-0.5 rounded ${isHubChain(chainId) ? 'bg-emerald-900 text-emerald-300' : 'bg-teal-900 text-teal-300'}`}>
                      {isHubChain(chainId) ? 'HUB' : 'SPOKE'}
                    </span>
                    {chainName(chainId)}
                    <span className="text-gray-500">▾</span>
                  </button>
                  {isNetworkOpen && (
                    <div
                      className="absolute right-0 mt-1 w-48 rounded-lg shadow-xl z-50 overflow-hidden"
                      style={{ background: 'rgba(6,13,10,0.97)', border: '1px solid rgba(16,185,129,0.2)', backdropFilter: 'blur(20px)' }}
                    >
                      <div className="px-3 py-1.5 text-[10px] font-semibold text-emerald-400 uppercase tracking-wider border-b border-emerald-900/30">
                        Hub (Arbitrum)
                      </div>
                      {HUB_CHAINS.map(chain => (
                        <button
                          key={chain.id}
                          onClick={() => { switchChain({ chainId: chain.id }); setIsNetworkOpen(false); }}
                          className="w-full text-left px-3 py-2 text-sm transition-colors text-gray-300 hover:text-emerald-400"
                          style={chain.id === chainId ? { background: 'rgba(16,185,129,0.1)', color: '#10b981' } : {}}
                        >
                          {chain.name}
                        </button>
                      ))}
                      <div className="px-3 py-1.5 text-[10px] font-semibold text-teal-400 uppercase tracking-wider border-b border-t border-teal-900/30">
                        Spoke Chains
                      </div>
                      {SPOKE_CHAINS.map(chain => (
                        <button
                          key={chain.id}
                          onClick={() => { switchChain({ chainId: chain.id }); setIsNetworkOpen(false); }}
                          className="w-full text-left px-3 py-2 text-sm transition-colors text-gray-300 hover:text-teal-400"
                          style={chain.id === chainId ? { background: 'rgba(52,211,153,0.08)', color: '#34d399' } : {}}
                        >
                          {chain.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              <button
                onClick={() => setIsDelegateModalOpen(true)}
                className="text-xs text-gray-300 px-3 py-1.5 rounded-lg transition-colors border"
                style={{ background: 'rgba(255,255,255,0.04)', borderColor: 'rgba(16,185,129,0.15)' }}
              >
                Delegate
              </button>
              <EmergencyControls />
              <span
                className="text-sm"
                style={{ fontFamily: 'var(--font-mono)', color: 'var(--text-secondary)' }}
              >
                {truncateAddress(address || '')}
              </span>
              <button onClick={() => disconnect()} className="bg-red-600 hover:bg-red-700 text-white text-sm px-3 py-1.5 rounded-lg transition-colors">
                Disconnect
              </button>
            </>
          ) : (
            <button
              onClick={() => setIsWalletModalOpen(true)}
              className="text-white text-sm px-4 py-2 rounded-lg transition-all font-medium"
              style={{ background: 'var(--gradient-primary)', boxShadow: '0 2px 12px rgba(16,185,129,0.3)' }}
            >
              Connect Wallet
            </button>
          )}
        </div>
      </div>

      <nav className="md:hidden flex gap-4 px-4 pb-3 flex-wrap">
        <Link href="/dashboard" className="text-sm text-gray-500 hover:text-emerald-400 transition-colors">Dashboard</Link>
        <Link href="/pools" className="text-sm text-gray-500 hover:text-emerald-400 transition-colors">Pools</Link>
        <Link href="/governance" className="text-sm text-gray-500 hover:text-emerald-400 transition-colors">Governance</Link>
        <Link href="/non-evm-claims" className="text-sm text-gray-500 hover:text-emerald-400 transition-colors">Claims</Link>
        <Link href="/analytics" className="text-sm text-gray-500 hover:text-emerald-400 transition-colors">Analytics</Link>
        <Link href="/docs" className="text-sm text-gray-500 hover:text-emerald-400 transition-colors">Docs</Link>
      </nav>

    </header>

    {/* Portals must not live inside the backdrop-filtered header: that makes
        position:fixed relative to the header and lets the page paint over the modal. */}
    <WalletConnectModal isOpen={isWalletModalOpen} onClose={() => setIsWalletModalOpen(false)} />
    <DelegateVotes isOpen={isDelegateModalOpen} onClose={() => setIsDelegateModalOpen(false)} />
    </>
  );
}
