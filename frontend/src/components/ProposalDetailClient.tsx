'use client';
import { useSearchParams } from 'next/navigation';
import { useAccount, useReadContract } from 'wagmi';
import { useState, useEffect } from 'react';
import { ProposalState } from '@/types';
import { formatTokenAmount, proposalStateLabel } from '@/lib/utils';
import { fetchProposal, type SubgraphProposal } from '@/lib/graphql';
import { useCastVote, useQueueProposal, useExecuteProposal } from '@/hooks/useStakingActions';
import { getContractAddress } from '@/lib/contracts';
import { ABIS } from '@/lib/abis';
import { useChainId } from 'wagmi';
import { requestWalletConnect } from '@/lib/walletPrompt';
import { keccak256, stringToHex } from 'viem';

export default function ProposalDetailClient() {
  const searchParams = useSearchParams();
  const id = searchParams.get('id') ?? '';
  const { isConnected } = useAccount();
  const chainId = useChainId();
  const [proposal, setProposal] = useState<SubgraphProposal | null>(null);
  const [loading, setLoading] = useState(true);
  const [indexUnavailable, setIndexUnavailable] = useState(false);
  const [voting, setVoting] = useState(false);
  const [actionError, setActionError] = useState('');

  const govAddress = getContractAddress(chainId, 'ResurgenceGovernance');
  const { castVote } = useCastVote(govAddress as `0x${string}`);
  const { queueProposal, isPending: isQueuing } = useQueueProposal(govAddress as `0x${string}`);
  const { executeProposal, isPending: isExecuting } = useExecuteProposal(govAddress as `0x${string}`);
  // The URL carries the subgraph Bytes id (hex); Governor.state expects the
  // uint256 proposalId. Decoding the hex id as an integer queried a different
  // proposal, reverted, and fell back to the wrong clock heuristic.
  const onChainProposalId = proposal?.proposalId;
  const { data: onChainState } = useReadContract({
    abi: ABIS.ResurgenceGovernance,
    address: govAddress as `0x${string}`,
    functionName: 'state',
    args: onChainProposalId ? [BigInt(onChainProposalId)] : undefined,
    query: { enabled: !!govAddress && !!onChainProposalId, refetchInterval: 12_000 },
  });

  useEffect(() => {
    (async () => {
      const data = await fetchProposal(id);
      // undefined is an unreachable indexer; null is a proposal that does not exist.
      if (data === undefined) setIndexUnavailable(true);
      else setProposal(data);
      setLoading(false);
    })();
  }, [id]);

  if (loading) {
    return (
      <div className="animate-pulse space-y-6 max-w-3xl">
        <div className="h-8 bg-gray-800 rounded-xl w-48"></div>
        <div className="h-16 bg-gray-800 rounded-xl"></div>
        <div className="h-32 bg-gray-800 rounded-xl"></div>
      </div>
    );
  }

  if (indexUnavailable) {
    return (
      <div className="text-center py-20">
        <h1 className="text-3xl font-bold mb-4">Proposal data unavailable</h1>
        <p className="text-gray-400 max-w-lg mx-auto">
          The indexer that serves governance data is not reachable, so this proposal is
          <strong className="text-ink"> unknown</strong>, not missing. Reload once indexing is back.
        </p>
      </div>
    );
  }

  if (!proposal) {
    return (
      <div className="text-center py-20">
        <h1 className="text-3xl font-bold mb-4">Proposal Not Found</h1>
        <p className="text-gray-400">The proposal with ID {id?.slice(0, 18)}... could not be found.</p>
      </div>
    );
  }

  const totalVotes = BigInt(proposal.forVotes) + BigInt(proposal.againstVotes) + BigInt(proposal.abstainVotes);
  const forPct = totalVotes > 0n ? Number(BigInt(proposal.forVotes) * 100n / totalVotes) : 0;

  let state: ProposalState;
  if (onChainState !== undefined) {
    // The Governor is authoritative and accounts for quorum. The old heuristic compared
    // timestamps with a Polygon block time, so it mislabelled every Arbitrum proposal.
    state = Number(onChainState) as ProposalState;
  } else if (proposal.executed) state = ProposalState.Executed;
  else if (proposal.canceled) state = ProposalState.Canceled;
  else if (proposal.queued) state = ProposalState.Queued;
  else {
    const now = Math.floor(Date.now() / 1000);
    const avgBlockTime = 2.3; // fallback only; on-chain state is preferred
    const startEst = Number(proposal.startBlock) * avgBlockTime;
    const endEst   = Number(proposal.endBlock)   * avgBlockTime;
    if (now < startEst) state = ProposalState.Pending;
    else if (now <= endEst) state = ProposalState.Active;
    else {
      const totalVotes = BigInt(proposal.forVotes) + BigInt(proposal.againstVotes) + BigInt(proposal.abstainVotes);
      const passed = totalVotes > 0n && BigInt(proposal.forVotes) > BigInt(proposal.againstVotes);
      state = passed ? ProposalState.Succeeded : ProposalState.Defeated;
    }
  }

  const handleVote = async (support: 0 | 1 | 2) => {
    if (!isConnected) {
      requestWalletConnect();
      return;
    }
    try {
      setActionError('');
      setVoting(true);
      await castVote(BigInt(proposal.proposalId), support);
    } catch (e: any) {
      setActionError(e?.shortMessage || e?.message || 'Vote failed.');
    } finally {
      setVoting(false);
    }
  };

  const proposalCallArgs = () => ({
    targets: (proposal.targets || []) as `0x${string}`[],
    values: (proposal.values || []).map((v) => BigInt(v)),
    calldatas: (proposal.calldatas || []) as `0x${string}`[],
    descriptionHash: keccak256(stringToHex(proposal.description)),
  });

  const handleQueue = async () => {
    if (!isConnected) {
      requestWalletConnect();
      return;
    }
    try {
      setActionError('');
      const { targets, values, calldatas, descriptionHash } = proposalCallArgs();
      await queueProposal(targets, values, calldatas, descriptionHash);
    } catch (e: any) {
      setActionError(e?.shortMessage || e?.message || 'Queue failed.');
    }
  };

  const handleExecute = async () => {
    if (!isConnected) {
      requestWalletConnect();
      return;
    }
    try {
      setActionError('');
      const { targets, values, calldatas, descriptionHash } = proposalCallArgs();
      await executeProposal(targets, values, calldatas, descriptionHash);
    } catch (e: any) {
      setActionError(e?.shortMessage || e?.message || 'Execute failed.');
    }
  };

  return (
    <div className="max-w-3xl">
      <div className="flex items-center gap-3 mb-6">
        <span className={`text-sm font-medium px-2 py-0.5 rounded-full ${
          state === ProposalState.Active    ? 'bg-green-900 text-green-400' :
          state === ProposalState.Executed  ? 'bg-blue-900 text-blue-400' :
          state === ProposalState.Succeeded ? 'bg-yellow-900 text-yellow-400' :
          state === ProposalState.Queued    ? 'bg-purple-900 text-purple-400' :
          state === ProposalState.Defeated  ? 'bg-red-900 text-red-400' :
          'bg-gray-700 text-gray-300'
        }`}>
          {proposalStateLabel(state)}
        </span>
        <span className="text-sm text-gray-400 font-mono">ID: {id?.slice(0, 18)}...</span>
      </div>

      <h1 className="text-2xl font-bold mb-6">{proposal.description}</h1>

      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700 mb-6">
        <h2 className="text-lg font-semibold mb-4">Votes</h2>
        <div className="h-4 bg-gray-700 rounded-full mb-4 overflow-hidden">
          <div className="h-full bg-green-500 rounded-full transition-all" style={{ width: `${forPct}%` }} />
        </div>
        <div className="grid grid-cols-3 gap-4 text-center">
          <div>
            <p className="text-2xl font-bold text-green-400">{formatTokenAmount(BigInt(proposal.forVotes))}</p>
            <p className="text-sm text-gray-400">For</p>
          </div>
          <div>
            <p className="text-2xl font-bold text-red-400">{formatTokenAmount(BigInt(proposal.againstVotes))}</p>
            <p className="text-sm text-gray-400">Against</p>
          </div>
          <div>
            <p className="text-2xl font-bold text-gray-400">{formatTokenAmount(BigInt(proposal.abstainVotes))}</p>
            <p className="text-sm text-gray-400">Abstain</p>
          </div>
        </div>

        {state === ProposalState.Active && (
          <div className="flex gap-3 mt-6">
            <button onClick={() => handleVote(1)} disabled={voting} className="flex-1 bg-green-600 hover:bg-green-700 disabled:opacity-50 text-white py-2 rounded-xl font-medium transition-colors">
              Vote For
            </button>
            <button onClick={() => handleVote(0)} disabled={voting} className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white py-2 rounded-xl font-medium transition-colors">
              Vote Against
            </button>
            <button onClick={() => handleVote(2)} disabled={voting} className="flex-1 bg-gray-600 hover:bg-gray-700 disabled:opacity-50 text-ink py-2 rounded-xl font-medium transition-colors">
              Abstain
            </button>
          </div>
        )}

        {state === ProposalState.Succeeded && (
          <div className="mt-6">
            <button onClick={handleQueue} disabled={isQueuing} className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white py-2.5 rounded-xl font-medium transition-colors">
              {isQueuing ? 'Queueing...' : 'Queue proposal'}
            </button>
            <p className="text-xs text-gray-500 mt-2">
              Queues the passed proposal in the timelock; it can be executed after the timelock delay.
            </p>
          </div>
        )}

        {state === ProposalState.Queued && (
          <div className="mt-6">
            <button onClick={handleExecute} disabled={isExecuting} className="w-full bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white py-2.5 rounded-xl font-medium transition-colors">
              {isExecuting ? 'Executing...' : 'Execute proposal'}
            </button>
            <p className="text-xs text-gray-500 mt-2">
              Executes through the timelock once the delay has elapsed.
            </p>
          </div>
        )}

        {actionError && (
          <div className="mt-4 bg-red-900/30 border border-red-700/50 rounded-lg p-3">
            <p className="text-red-400 text-sm break-words">{actionError}</p>
          </div>
        )}
      </div>

      <div className="bg-gray-800 rounded-xl p-6 border border-gray-700">
        <h2 className="text-lg font-semibold mb-3">Details</h2>
        <div className="space-y-2 text-sm">
          <div className="flex justify-between text-gray-400">
            <span>Proposer</span>
            <span className="text-ink font-mono">{proposal.proposer}</span>
          </div>
          <div className="flex justify-between text-gray-400">
            <span>Start Block</span>
            <span className="text-ink">{proposal.startBlock}</span>
          </div>
          <div className="flex justify-between text-gray-400">
            <span>End Block</span>
            <span className="text-ink">{proposal.endBlock}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
