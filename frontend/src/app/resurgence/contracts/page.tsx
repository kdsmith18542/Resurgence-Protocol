import Link from 'next/link';
import { CONTRACTS, explorerAddressUrl } from '@/lib/contracts';

const HUB_CHAIN_ID = 421614;

const HUB_CONTRACTS: Array<{
  key: keyof (typeof CONTRACTS)[typeof HUB_CHAIN_ID];
  name: string;
  role: string;
}> = [
  { key: 'ResurgeToken', name: 'ResurgeToken', role: 'Native governance and rewards ERC-20 (1M premint; 990k vested)' },
  { key: 'ResurgeVesting', name: 'ResurgeVesting', role: 'Timelock-owned 4y/1y-cliff premint vesting' },
  { key: 'RewardDistributor', name: 'RewardDistributor', role: 'Sole minter of RESURGE; enforces maxMintSupply' },
  { key: 'StakingPoolManager', name: 'StakingPoolManager', role: 'Deploys and tracks dead-coin staking pools' },
  { key: 'ResurgeStakingPool', name: 'ResurgeStakingPool', role: 'Native RESURGE staking pool' },
  { key: 'ResurgenceGovernance', name: 'ResurgenceGovernance', role: 'Token governance (voting and proposals)' },
  { key: 'ResurgenceTimelockController', name: 'ResurgenceTimelockController', role: 'Holds admin, upgrade, and minter roles' },
  { key: 'LegacyClaimRegistry', name: 'LegacyClaimRegistry', role: 'Attested and zk dormancy claim entrypoint' },
  { key: 'DormancyRewardController', name: 'DormancyRewardController', role: 'Claim caps and wallet registry before minting' },
  { key: 'SP1DormancyVerifier', name: 'SP1DormancyVerifier', role: 'v1 zk verifier (retired from the active path)' },
  { key: 'SP1DormancyVerifierV2', name: 'SP1DormancyVerifierV2', role: 'v2 checkpoint/SMT verifier (testnet canary; timelock-owned)' },
  { key: 'NonEvmStakingPool', name: 'NonEvmStakingPool', role: 'Non-EVM wallet registration pool' },
];

export default function ResurgenceContractsPage() {
  const hub = CONTRACTS[HUB_CHAIN_ID];
  const contracts = HUB_CONTRACTS.flatMap((entry) => {
    const address = hub?.[entry.key];
    if (!address) return [];
    return [{ ...entry, address, chain: 'Arbitrum Sepolia (Hub)' }];
  });

  return (
    <div className="space-y-8 text-left max-w-5xl mx-auto py-6">
      <div className="text-sm text-gray-400 flex items-center gap-2">
        <Link href="/resurgence" className="hover:text-ink transition-colors">Explorer</Link>
        <span>/</span>
        <span className="text-ink font-medium">Contracts Registry</span>
      </div>

      <div>
        <h1 className="text-3xl font-bold text-ink mb-2">Contracts Registry</h1>
        <p className="text-gray-400 text-sm">
          Fresh Arbitrum Sepolia hub addresses (2026-12-13 deployment). The retired v4 addresses are
          not used anywhere in this app.
        </p>
      </div>

      <div className="bg-gray-800 rounded-xl p-2 sm:p-6 border border-gray-700 overflow-x-auto">
        <table className="w-full text-sm text-left text-gray-400">
          <thead className="text-xs text-gray-400 uppercase bg-gray-900/50 border-b border-gray-700">
            <tr>
              <th className="px-4 py-3">Contract Name</th>
              <th className="px-4 py-3">Network</th>
              <th className="px-4 py-3">Deployed Address</th>
              <th className="px-4 py-3">Role</th>
            </tr>
          </thead>
          <tbody>
            {contracts.map((c) => {
              const href = explorerAddressUrl(HUB_CHAIN_ID, c.address);
              return (
                <tr key={c.name} className="border-b border-gray-700/60 hover:bg-gray-900/20">
                  <td className="px-4 py-4 font-semibold text-ink whitespace-nowrap">{c.name}</td>
                  <td className="px-4 py-4 whitespace-nowrap">{c.chain}</td>
                  <td className="px-4 py-4 font-mono text-xs text-blue-400">
                    {href ? (
                      <a href={href} target="_blank" rel="noopener noreferrer" className="hover:underline">
                        {c.address}
                      </a>
                    ) : (
                      c.address
                    )}
                  </td>
                  <td className="px-4 py-4 text-xs">{c.role}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <p className="text-xs text-gray-500">
        Deployed addresses and per-round implementation upgrades are recorded in{' '}
        <a
          href="https://github.com/kdsmith18542/Resurgence-Protocol/blob/main/docs/testnet.md"
          target="_blank"
          rel="noopener noreferrer"
          className="text-blue-400 hover:underline"
        >
          docs/testnet.md
        </a>
        . This is a testnet preview; contracts are pre-audit and tokens have no value.
      </p>
    </div>
  );
}
