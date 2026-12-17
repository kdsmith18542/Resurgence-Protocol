import { http, createConfig } from 'wagmi'
import {
  mainnet, sepolia,
  polygon, polygonAmoy,
  arbitrum, arbitrumSepolia,
  optimism, optimismSepolia,
  bsc, bscTestnet,
  base, baseSepolia,
  avalanche, avalancheFuji,
} from 'wagmi/chains'
import { coinbaseWallet, injected, walletConnect } from 'wagmi/connectors'

const hardhatLocal = {
  id: 31337,
  name: 'Hardhat Local',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: { default: { http: ['http://127.0.0.1:8545'] } },
} as const;

const wcProjectId = process.env.NEXT_PUBLIC_WC_PROJECT_ID?.trim();

// Public RPCs disagree on browser CORS. The official Arbitrum Sepolia endpoint has been
// observed returning duplicate Access-Control-Allow-Origin values, which Chrome rejects.
// Let deployments pin a known-good endpoint; fall back to viem's default when unset.
const arbitrumSepoliaRpc = process.env.NEXT_PUBLIC_ARBITRUM_SEPOLIA_RPC_URL?.trim();
const arbitrumRpc = process.env.NEXT_PUBLIC_ARBITRUM_RPC_URL?.trim();

// WalletConnect needs a Reown project ID (cloud.reown.com). Without one, omit the
// connector entirely instead of initializing it with an empty ID (which errors in
// the console and fails its network calls). Injected wallets still work.
const connectors = [
  injected(),
  coinbaseWallet({ appName: 'Resurgence Protocol' }),
  ...(wcProjectId ? [walletConnect({ projectId: wcProjectId })] : []),
];

const allChains = [
  arbitrum, arbitrumSepolia,
  polygon, polygonAmoy,
  bsc, bscTestnet,
  base, baseSepolia,
  mainnet, sepolia,
  optimism, optimismSepolia,
  avalanche, avalancheFuji,
  hardhatLocal,
] as const;

// wagmi reads and reports the first chain until a wallet connects. Default to the testnet
// hub, which has contracts; a mainnet build sets NEXT_PUBLIC_DEFAULT_CHAIN_ID=42161.
const requestedDefault = Number(process.env.NEXT_PUBLIC_DEFAULT_CHAIN_ID?.trim() || arbitrumSepolia.id);
const defaultChain = allChains.find((c) => c.id === requestedDefault) ?? arbitrumSepolia;
const orderedChains = [defaultChain, ...allChains.filter((c) => c.id !== defaultChain.id)] as unknown as typeof allChains;

export const config = createConfig({
  chains: orderedChains,
  connectors,
  ssr: true,
  transports: {
    [arbitrum.id]: http(arbitrumRpc || undefined),
    [arbitrumSepolia.id]: http(arbitrumSepoliaRpc || undefined),
    [polygon.id]: http(),
    [polygonAmoy.id]: http(),
    [bsc.id]: http(),
    [bscTestnet.id]: http(),
    [base.id]: http(),
    [baseSepolia.id]: http(),
    [mainnet.id]: http(),
    [sepolia.id]: http(),
    [optimism.id]: http(),
    [optimismSepolia.id]: http(),
    [avalanche.id]: http(),
    [avalancheFuji.id]: http(),
    [hardhatLocal.id]: http(),
  },
})
