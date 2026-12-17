'use client';
import { useState } from 'react';
import { useSimulateContract, useGasPrice } from 'wagmi';
import { useUnstake } from '@/hooks/useStakingActions';
import { formatTokenAmount } from '@/lib/utils';
import { ABIS } from '@/lib/abis';
import { formatUnits, parseUnits } from 'viem';

interface UnstakeModalProps {
  isOpen: boolean;
  onClose: () => void;
  poolAddress: `0x${string}`;
  stakedAmount: bigint;
  tokenSymbol?: string;
}

export default function UnstakeModal({ isOpen, onClose, poolAddress, stakedAmount, tokenSymbol }: UnstakeModalProps) {
  const [amount, setAmount] = useState('');
  const [error, setError] = useState('');
  const { unstake, isPending } = useUnstake(poolAddress);

  let parsedAmount = 0n;
  try {
    parsedAmount = amount ? parseUnits(amount, 18) : 0n;
  } catch {
    parsedAmount = 0n;
  }
  const exceedsBalance = parsedAmount > stakedAmount;

  // Keep all hooks above the early return so opening the modal does not change
  // the hook count and crash the page.
  const { data: simulation } = useSimulateContract({
    abi: ABIS.DeadCoinStakingPool,
    address: poolAddress,
    functionName: 'unstake',
    args: [parsedAmount],
    query: { enabled: isOpen && parsedAmount > 0n && !exceedsBalance },
  });
  const { data: gasPrice } = useGasPrice();
  const estimatedCostNative = simulation?.request?.gas && gasPrice
    ? (Number(simulation.request.gas * gasPrice) / 1e18).toFixed(6)
    : null;

  if (!isOpen) return null;

  const handleMax = () => {
    setAmount(formatUnits(stakedAmount, 18));
    setError('');
  };

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setAmount(e.target.value);
    setError('');
  };

  const handleAction = async () => {
    setError('');
    if (parsedAmount === 0n) {
      setError('Enter an amount to unstake.');
      return;
    }
    if (exceedsBalance) {
      setError('Amount exceeds your staked balance.');
      return;
    }
    try {
      await unstake(parsedAmount);
      onClose();
    } catch (e: any) {
      setError(e?.shortMessage || e?.message || 'Transaction failed.');
    }
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50" onClick={onClose}>
      <div className="bg-gray-800 rounded-2xl p-6 w-full max-w-md border border-gray-700" onClick={e => e.stopPropagation()}>
        <h2 className="text-xl font-bold text-ink mb-4">Unstake {tokenSymbol || 'Tokens'}</h2>

        <div className="bg-gray-900 rounded-lg p-4 mb-4">
          <div className="flex justify-between text-sm text-gray-400 mb-2">
            <span>Staked: {formatTokenAmount(stakedAmount)}</span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              value={amount}
              onChange={handleChange}
              placeholder="0.0"
              className="flex-1 bg-transparent text-2xl text-ink font-bold outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
            />
            <button onClick={handleMax} className="text-sm text-blue-400 hover:text-blue-300 font-medium">MAX</button>
          </div>
          {exceedsBalance && <p className="text-red-400 text-xs mt-1">Exceeds staked balance.</p>}
        </div>

        {error && (
          <div className="bg-red-900/30 border border-red-700/50 rounded-lg p-3 mb-3">
            <p className="text-red-400 text-sm">{error}</p>
          </div>
        )}

        {estimatedCostNative && (
          <div className="flex justify-between text-xs text-gray-400 mb-3 px-1">
            <span>Estimated Gas</span>
            <span>{estimatedCostNative} native</span>
          </div>
        )}

        <button
          onClick={handleAction}
          disabled={!parsedAmount || exceedsBalance || isPending}
          className="w-full bg-yellow-600 hover:bg-yellow-700 disabled:bg-gray-600 text-white py-3 rounded-xl font-medium transition-colors disabled:cursor-not-allowed"
        >
          {isPending ? 'Confirming...' : 'Unstake'}
        </button>

        <button onClick={onClose} className="w-full text-gray-400 hover:text-ink py-2 mt-2 text-sm transition-colors">Cancel</button>
      </div>
    </div>
  );
}
