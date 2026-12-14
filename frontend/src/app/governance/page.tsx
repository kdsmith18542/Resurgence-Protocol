'use client';
import { useAccount, useChainId, useReadContract, useReadContracts } from 'wagmi';
import { useState, useEffect, useMemo } from 'react';
import { ProposalInfo, ProposalState } from '@/types';
import ProposalCard from '@/components/ProposalCard';
import CreateProposalForm from '@/components/CreateProposalForm';
import StatCard from '@/components/StatCard';
import { LoadingSpinner, EmptyState } from '@/components/StateComponents';
import { useGovernance } from '@/hooks/useGovernance';
import { formatTokenAmount } from '@/lib/utils';
import { fetchProposals, type SubgraphProposal } from '@/lib/graphql';
import { getContractAddress } from '@/lib/contracts';
import { ABIS } from '@/lib/abis';
import { requestWalletConnect } from '@/lib/walletPrompt';

function mapSubgraphProposal(
  p: SubgraphProposal,
  currentBlock?: bigint,
  onChainState?: ProposalState,
): ProposalInfo {
  let state: ProposalState;
  if (onChainState !== undefined) {
    state = onChainState;
  } else if (p.executed) {
    state = ProposalState.Executed;
  } else if (p.canceled) {
    state = ProposalState.Canceled;
  } else if (p.queued) {
    state = ProposalState.Queued;
  } else if (currentBlock !== undefined) {
    const start = BigInt(p.startBlock);
    const end = BigInt(p.endBlock);
    if (currentBlock < start) {
      state = ProposalState.Pending;
    } else if (currentBlock <= end) {
      state = ProposalState.Active;
    } else {
      state = ProposalState.Defeated;
    }
  } else {
    state = ProposalState.Active;
  }

  return {
    id: p.id,
    description: p.description,
    state,
    forVotes: BigInt(p.forVotes),
    againstVotes: BigInt(p.againstVotes),
    abstainVotes: BigInt(p.abstainVotes),
    startBlock: BigInt(p.startBlock),
    endBlock: BigInt(p.endBlock),
    proposer: p.proposer,
  };
}

export default function GovernancePage() {
  const { isConnected } = useAccount();
  const [showCreate, setShowCreate] = useState(false);
  const { votingDelay, votingPeriod } = useGovernance();
  const [rawProposals, setRawProposals] = useState<SubgraphProposal[]>([]);
  const [loading, setLoading] = useState(true);
  const [indexUnavailable, setIndexUnavailable] = useState(false);
  const chainId = useChainId();
  const governanceAddress = getContractAddress(chainId, 'ResurgenceGovernance');
  // Governor windows are stored in the token's ERC-5805 clock. On Arbitrum that is the
  // L1 block number (~12s), not wagmi's L2 block number (~0.25s); using the latter made
  // every finished proposal look Defeated.
  const { data: governanceClock } = useReadContract({
    abi: ABIS.ResurgenceGovernance,
    address: governanceAddress as `0x${string}`,
    functionName: 'clock',
    query: { enabled: !!governanceAddress, refetchInterval: 12_000 },
  });
  const currentBlock = governanceClock as bigint | undefined;

  // The contract's state() is authoritative: it accounts for quorum and the for/against
  // result, which a start/end block comparison cannot. The block clock remains a fallback
  // for the moment before the batched reads resolve.
  const { data: onChainStates } = useReadContracts({
    contracts: rawProposals.map((p) => ({
      abi: ABIS.ResurgenceGovernance,
      address: governanceAddress as `0x${string}`,
      functionName: 'state' as const,
      args: [BigInt(p.proposalId)] as const,
    })),
    query: { enabled: !!governanceAddress && rawProposals.length > 0, refetchInterval: 12_000 },
  });

  const proposals = useMemo(
    () => rawProposals.map((p, i) => {
      const raw = onChainStates?.[i]?.result;
      return mapSubgraphProposal(
        p,
        currentBlock,
        typeof raw === 'number' ? (raw as ProposalState) : undefined,
      );
    }),
    [rawProposals, currentBlock, onChainStates],
  );

  useEffect(() => {
    (async () => {
      const data = await fetchProposals();
      // null means the indexer could not be reached. Rendering the usual empty
      // state would claim the DAO has no proposals, which is a different answer.
      if (data === null) setIndexUnavailable(true);
      else setRawProposals(data);
      setLoading(false);
    })();
  }, []);

  if (loading) {
    return (
      <div>
        <h1 className="text-3xl font-semibold mb-6">Governance</h1>
        <LoadingSpinner label="Loading proposals..." />
      </div>
    );
  }

  const activeProposals = proposals.filter(p => p.state === ProposalState.Active);
  const pendingProposals = proposals.filter(p => p.state === ProposalState.Pending);
  const executableProposals = proposals.filter(p => p.state === ProposalState.Succeeded || p.state === ProposalState.Queued);
  const historicalProposals = proposals.filter(p => [ProposalState.Executed, ProposalState.Defeated, ProposalState.Canceled].includes(p.state));
  const passedProposals = proposals.filter(p => p.state === ProposalState.Executed);
  const totalVotes = proposals.reduce((sum, p) => sum + p.forVotes + p.againstVotes + p.abstainVotes, 0n);

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-4 mb-6">
        <div>
          <h1 className="text-3xl font-semibold">Governance</h1>
          <p className="mt-1 max-w-2xl text-gray-400">
            RESURGE holders vote on new pools, reward rates and fees. Passed changes wait out the timelock before they apply.
          </p>
        </div>
        <button
          type="button"
          onClick={() => (isConnected ? setShowCreate(true) : requestWalletConnect())}
          className="btn btn-primary"
        >
          {isConnected ? 'Create proposal' : 'Connect to propose'}
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4 mb-8">
        <StatCard label="Voting Delay" value={votingDelay?.toString() || '-'} sub="blocks" />
        <StatCard label="Voting Period" value={votingPeriod?.toString() || '-'} sub="blocks" />
        <StatCard label="Active" value={indexUnavailable ? '—' : activeProposals.length.toString()} sub="proposals" />
        <StatCard label="Passed" value={indexUnavailable ? '—' : passedProposals.length.toString()} sub="proposals" />
        <StatCard label="Total Votes" value={indexUnavailable ? '—' : formatTokenAmount(totalVotes)} sub="cast" />
      </div>

      {indexUnavailable ? (
        <EmptyState
          title="Proposal data unavailable."
          description="The indexer that serves governance data is not reachable, so this is unknown, not an empty DAO. Reload once indexing is back."
        />
      ) : proposals.length === 0 ? (
        <EmptyState title="No proposals yet." description="Proposals will appear here once created and indexed by the subgraph." />
      ) : (
        <>
          {activeProposals.length > 0 && (
            <section className="mb-8">
              <h2 className="text-xl font-semibold mb-4 flex items-center gap-2">
                Active proposals
                <span className="text-sm font-normal text-green-400 bg-green-900/50 px-2 py-0.5 rounded-full">{activeProposals.length}</span>
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {activeProposals.map(p => <ProposalCard key={p.id} proposal={p} />)}
              </div>
            </section>
          )}

          {pendingProposals.length > 0 && (
            <section className="mb-8">
              <h2 className="text-xl font-semibold mb-4 flex items-center gap-2">
                Pending
                <span className="text-sm font-normal text-yellow-400 bg-yellow-900/50 px-2 py-0.5 rounded-full">{pendingProposals.length}</span>
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {pendingProposals.map(p => <ProposalCard key={p.id} proposal={p} />)}
              </div>
            </section>
          )}

          {executableProposals.length > 0 && (
            <section className="mb-8">
              <h2 className="text-xl font-semibold mb-4 flex items-center gap-2">
                Ready to execute
                <span className="text-sm font-normal text-blue-400 bg-blue-900/50 px-2 py-0.5 rounded-full">{executableProposals.length}</span>
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {executableProposals.map(p => <ProposalCard key={p.id} proposal={p} />)}
              </div>
            </section>
          )}

          <section>
            <h2 className="text-xl font-semibold mb-4">History</h2>
            {historicalProposals.length > 0 ? (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {historicalProposals.map(p => <ProposalCard key={p.id} proposal={p} />)}
              </div>
            ) : (
              <p className="text-gray-400 text-sm">No historical proposals.</p>
            )}
          </section>
        </>
      )}

      <CreateProposalForm isOpen={showCreate} onClose={() => setShowCreate(false)} />
    </div>
  );
}
