'use client';
import { useWriteContract, useSimulateContract, useWaitForTransactionReceipt, useChainId, useGasPrice } from 'wagmi';
import { ABIS } from '@/lib/abis';
import { getContractAddress } from '@/lib/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';


/**
 * MetaMask's suggested maxFeePerGas on Arbitrum Sepolia can be below the block base fee
 * (observed 2,000,000 vs 20,000,000 wei), which makes the send fail before it reaches the
 * chain. Ask the app's own RPC for the current gas price and give the wallet a ceiling;
 * keep it unset when the RPC has no answer so MetaMask can still choose.
 */
function useFeeOverrides() {
  const { data: gasPrice } = useGasPrice();
  return gasPrice && gasPrice > 0n ? { maxFeePerGas: gasPrice * 4n } : {};
}

export function useStake(poolAddress: `0x${string}`) {
  const fees = useFeeOverrides();
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const stake = async (amount: bigint) => {
    writeContract({ abi: ABIS.DeadCoinStakingPool, address: poolAddress, functionName: 'stake', args: [amount], ...fees });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { stake, isPending: isPending || isConfirming, isSuccess, hash };
}

export function useUnstake(poolAddress: `0x${string}`) {
  const fees = useFeeOverrides();
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const unstake = async (amount: bigint) => {
    writeContract({ abi: ABIS.DeadCoinStakingPool, address: poolAddress, functionName: 'unstake', args: [amount], ...fees });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { unstake, isPending: isPending || isConfirming, isSuccess, hash };
}

export function useClaimRewards(poolAddress: `0x${string}`) {
  const fees = useFeeOverrides();
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const claimRewards = async () => {
    writeContract({ abi: ABIS.DeadCoinStakingPool, address: poolAddress, functionName: 'claimRewards', ...fees });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { claimRewards, isPending: isPending || isConfirming, isSuccess, hash };
}

export function useBridgeClaim(poolAddress: `0x${string}`) {
  const fees = useFeeOverrides();
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const bridgeClaim = async () => {
    writeContract({ abi: ABIS.DeadCoinStakingPool, address: poolAddress, functionName: 'bridgeClaim', ...fees });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { bridgeClaim, isPending: isPending || isConfirming, isSuccess, hash };
}

export function useApproveToken(tokenAddress: `0x${string}`, spender: `0x${string}`) {
  const fees = useFeeOverrides();
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const approve = async (amount: bigint) => {
    writeContract({ abi: ABIS.ResurgeToken, address: tokenAddress, functionName: 'approve', args: [spender, amount], ...fees });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { approve, isPending: isPending || isConfirming, isSuccess, hash };
}

export function useDelegate() {
  const fees = useFeeOverrides();
  const chainId = useChainId();
  const tokenAddress = getContractAddress(chainId, 'ResurgeToken') as `0x${string}`;
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const delegate = async (delegatee: `0x${string}`) => {
    writeContract({ abi: ABIS.ResurgeToken, address: tokenAddress, functionName: 'delegate', args: [delegatee], ...fees });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { delegate, isPending: isPending || isConfirming, isSuccess, hash };
}

export function useCastVote(governanceAddress: `0x${string}`) {
  const fees = useFeeOverrides();
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const castVote = async (proposalId: bigint, support: 0 | 1 | 2) => {
    writeContract({ abi: ABIS.ResurgenceGovernance, address: governanceAddress, functionName: 'castVote', args: [proposalId, support], ...fees });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { castVote, isPending: isPending || isConfirming, isSuccess, hash };
}

export function usePropose(governanceAddress: `0x${string}`) {
  const fees = useFeeOverrides();
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const propose = async (targets: `0x${string}`[], values: bigint[], calldatas: `0x${string}`[], description: string) => {
    writeContract({ abi: ABIS.ResurgenceGovernance, address: governanceAddress, functionName: 'propose', args: [targets, values, calldatas, description], ...fees });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { propose, isPending: isPending || isConfirming, isSuccess, hash };
}

export function useQueueProposal(governanceAddress: `0x${string}`) {
  const fees = useFeeOverrides();
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const queueProposal = async (
    targets: `0x${string}`[],
    values: bigint[],
    calldatas: `0x${string}`[],
    descriptionHash: `0x${string}`,
  ) => {
    writeContract({
      abi: ABIS.ResurgenceGovernance,
      address: governanceAddress,
      functionName: 'queue',
      args: [targets, values, calldatas, descriptionHash],
      ...fees,
    });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { queueProposal, isPending: isPending || isConfirming, isSuccess, hash };
}

export function useExecuteProposal(governanceAddress: `0x${string}`) {
  const fees = useFeeOverrides();
  const queryClient = useQueryClient();
  const { data: hash, isPending, writeContract } = useWriteContract();

  const executeProposal = async (
    targets: `0x${string}`[],
    values: bigint[],
    calldatas: `0x${string}`[],
    descriptionHash: `0x${string}`,
  ) => {
    writeContract({
      abi: ABIS.ResurgenceGovernance,
      address: governanceAddress,
      functionName: 'execute',
      args: [targets, values, calldatas, descriptionHash],
      ...fees,
    });
  };

  const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash, query: { enabled: !!hash } });

  useEffect(() => {
    if (isSuccess) queryClient.invalidateQueries();
  }, [isSuccess, queryClient]);

  return { executeProposal, isPending: isPending || isConfirming, isSuccess, hash };
}
