"use strict";

/**
 * Governance window conversion: intended duration → block counts.
 *
 * ResurgenceGovernance stores its voting delay and voting period in *blocks*
 * (GovernorSettings) and is NOT upgradeable, so the constructor arguments chosen at
 * deploy time are permanent.
 *
 * Arbitrum is the trap: Solidity's `block.number` on Arbitrum is the **L1 Ethereum
 * block number**, not the L2 block number. It advances with Ethereum's ~12-second
 * blocks, even though Arbitrum produces L2 blocks every ~0.25 s. A vote window written
 * for 0.25-second blocks is therefore ~48x too short in wall-clock terms, and one
 * written from an L2 assumption is ~48x too long. `ArbSys(0x64).arbBlockNumber()`
 * exposes the L2 number, but the token's ERC-5805 clock uses `block.number`, so the
 * governance windows must use the L1 cadence.
 *
 * This helper converts the intended durations into block counts per chain, and refuses
 * to produce a mainnet configuration that is clearly a mistake (e.g. a voting period of
 * a few hours). Explicit block overrides keep working for testnets and the fast test
 * cycle, but they are validated against the same floor on mainnet.
 */

const { isMainnetChain } = require("./timelockDelay");

/** Average block time in seconds per chain ID. Only chains we can deploy to. */
const BLOCK_TIME_SECONDS = {
  1: 12, // Ethereum
  10: 2, // Optimism
  56: 3, // BNB Smart Chain
  137: 2.1, // Polygon PoS (Bor ~2.1 s)
  8453: 2, // Base
  42161: 12, // Arbitrum One — block.number is the L1 block number
  43114: 2, // Avalanche C-Chain
  421614: 12, // Arbitrum Sepolia — block.number is the L1 block number
  80002: 2.1, // Polygon Amoy
  84532: 2, // Base Sepolia
  11155420: 2, // Optimism Sepolia
  97: 3, // BSC testnet
  11155111: 12, // Sepolia
};

/** Default intended durations: one day to start voting, one week of voting. */
const DEFAULT_VOTING_DELAY_SECONDS = 24 * 60 * 60;
const DEFAULT_VOTING_PERIOD_SECONDS = 7 * 24 * 60 * 60;

/** A mainnet vote shorter than this is treated as a misconfiguration. */
const MIN_MAINNET_VOTING_PERIOD_SECONDS = 2 * 24 * 60 * 60;

/** Nothing legitimate needs a vote longer than this. */
const MAX_VOTING_PERIOD_SECONDS = 365 * 24 * 60 * 60;

/**
 * @param {object} options
 * @param {number|bigint|string} options.chainId Target chain ID.
 * @param {string} [options.networkName] Hardhat network name (messages only).
 * @param {number|string} [options.votingDelaySeconds] Intended delay in seconds.
 * @param {number|string} [options.votingPeriodSeconds] Intended period in seconds.
 * @param {number|string} [options.votingDelayBlocks] Explicit block override.
 * @param {number|string} [options.votingPeriodBlocks] Explicit block override.
 * @param {number|string} [options.blockTimeSeconds] Override the block-time table.
 * @returns {{votingDelayBlocks: number, votingPeriodBlocks: number, blockTimeSeconds: number,
 *            votingDelaySeconds: number, votingPeriodSeconds: number, source: string, mainnet: boolean}}
 */
function resolveGovernanceTiming({
  chainId,
  networkName,
  votingDelaySeconds,
  votingPeriodSeconds,
  votingDelayBlocks,
  votingPeriodBlocks,
  blockTimeSeconds,
}) {
  const id = Number(chainId);
  const mainnet = isMainnetChain(id);
  const where = networkName ? ` on ${networkName}` : "";

  const toNumber = (value, label) => {
    if (value === undefined || value === null || value === "") return undefined;
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) {
      throw new Error(`${label} must be a non-negative number, got "${value}"`);
    }
    return n;
  };

  const blockTime = toNumber(blockTimeSeconds, "BLOCK_TIME_SECONDS")
    ?? BLOCK_TIME_SECONDS[id];

  const explicitDelay = toNumber(votingDelayBlocks, "VOTING_DELAY");
  const explicitPeriod = toNumber(votingPeriodBlocks, "VOTING_PERIOD");
  const wantsBlocks = explicitDelay !== undefined || explicitPeriod !== undefined;

  const delaySeconds = toNumber(votingDelaySeconds, "VOTING_DELAY_SECONDS")
    ?? DEFAULT_VOTING_DELAY_SECONDS;
  const periodSeconds = toNumber(votingPeriodSeconds, "VOTING_PERIOD_SECONDS")
    ?? DEFAULT_VOTING_PERIOD_SECONDS;

  let delayBlocks;
  let periodBlocks;
  let source;

  if (wantsBlocks) {
    if (blockTime === undefined) {
      throw new Error(
        `Cannot validate VOTING_DELAY/VOTING_PERIOD for chain ${id}${where}: unknown block time. ` +
        `Set BLOCK_TIME_SECONDS (e.g. 12 for Arbitrum L1 block cadence) or use the *_SECONDS variables instead.`
      );
    }
    delayBlocks = explicitDelay !== undefined ? Math.trunc(explicitDelay) : Math.ceil(delaySeconds / blockTime);
    periodBlocks = explicitPeriod !== undefined ? Math.trunc(explicitPeriod) : Math.ceil(periodSeconds / blockTime);
    source = "explicit-blocks";
  } else {
    if (blockTime === undefined) {
      throw new Error(
        `No block time is known for chain ${id}${where}. Set BLOCK_TIME_SECONDS so the intended ` +
        `voting window can be converted into blocks.`
      );
    }
    delayBlocks = Math.ceil(delaySeconds / blockTime);
    periodBlocks = Math.ceil(periodSeconds / blockTime);
    source = "duration";
  }

  if (periodBlocks < 1) {
    throw new Error(`Voting period resolves to ${periodBlocks} blocks — it must be at least 1.`);
  }

  const effectiveDelaySeconds = delayBlocks * blockTime;
  const effectivePeriodSeconds = periodBlocks * blockTime;

  if (effectivePeriodSeconds > MAX_VOTING_PERIOD_SECONDS) {
    throw new Error(
      `Voting period resolves to ${Math.round(effectivePeriodSeconds / 86400)} days${where}, ` +
      `which is longer than the ${MAX_VOTING_PERIOD_SECONDS / 86400}-day maximum.`
    );
  }

  if (mainnet && effectivePeriodSeconds < MIN_MAINNET_VOTING_PERIOD_SECONDS) {
    throw new Error(
      `Voting period resolves to about ${(effectivePeriodSeconds / 3600).toFixed(1)} hours${where}. ` +
      `Mainnet needs at least ${MIN_MAINNET_VOTING_PERIOD_SECONDS / 86400} days. ` +
      `ResurgenceGovernance is not upgradeable, so this cannot be corrected after deploy.`
    );
  }

  return {
    votingDelayBlocks: delayBlocks,
    votingPeriodBlocks: periodBlocks,
    blockTimeSeconds: blockTime,
    votingDelaySeconds: effectiveDelaySeconds,
    votingPeriodSeconds: effectivePeriodSeconds,
    source,
    mainnet,
  };
}

/** Human-readable summary used by the deploy scripts. */
function formatGovernanceTiming(timing) {
  const hours = (timing.votingDelaySeconds / 3600).toFixed(1);
  const days = (timing.votingPeriodSeconds / 86400).toFixed(2);
  return (
    `votingDelay=${timing.votingDelayBlocks} blocks (~${hours}h), ` +
    `votingPeriod=${timing.votingPeriodBlocks} blocks (~${days}d) ` +
    `at ${timing.blockTimeSeconds}s/block [${timing.source}]`
  );
}

module.exports = {
  BLOCK_TIME_SECONDS,
  DEFAULT_VOTING_DELAY_SECONDS,
  DEFAULT_VOTING_PERIOD_SECONDS,
  MIN_MAINNET_VOTING_PERIOD_SECONDS,
  MAX_VOTING_PERIOD_SECONDS,
  resolveGovernanceTiming,
  formatGovernanceTiming,
};
