"use strict";

/**
 * Governance timelock delay rules.
 *
 * TODO.md Phase B requires a timelock of at least 2 days on mainnet. Testnets keep a
 * short delay so the propose/vote/queue/execute cycle stays usable.
 *
 * This helper is the single place that decides the delay. Deploy scripts call it so a
 * stray `TIMELOCK_MIN_DELAY=3600` cannot quietly ship a 1-hour timelock to mainnet:
 * a too-low mainnet value is raised to the floor with a loud warning.
 */

/** Two days — the mainnet floor from TODO.md Phase B. */
const MIN_MAINNET_DELAY_SECONDS = 2 * 24 * 60 * 60;

/** Chain IDs treated as mainnet for the timelock floor. */
const MAINNET_CHAIN_IDS = new Set([
  1, // Ethereum
  10, // Optimism
  56, // BNB Smart Chain
  137, // Polygon PoS
  8453, // Base
  42161, // Arbitrum One (hub)
  43114, // Avalanche C-Chain
]);

/**
 * @param {number|bigint|string} chainId
 * @returns {boolean} true when the chain is a production network
 */
function isMainnetChain(chainId) {
  return MAINNET_CHAIN_IDS.has(Number(chainId));
}

/**
 * Resolve the timelock minDelay for a deployment.
 *
 * @param {object} options
 * @param {number|bigint|string} options.chainId Chain ID of the target network.
 * @param {string} [options.networkName] Hardhat network name (used in messages only).
 * @param {number|string} [options.requestedDelay] Value from TIMELOCK_MIN_DELAY, if set.
 * @param {number} [options.testnetDefault] Default for non-mainnet chains.
 * @returns {{delay: number, requested: number, adjusted: boolean, mainnet: boolean}}
 */
function resolveTimelockDelay({ chainId, networkName, requestedDelay, testnetDefault = 3600 }) {
  const mainnet = isMainnetChain(chainId);
  const raw = requestedDelay === undefined || requestedDelay === null || requestedDelay === ""
    ? undefined
    : Number(requestedDelay);

  if (raw !== undefined && (!Number.isFinite(raw) || raw < 0)) {
    throw new Error(
      `TIMELOCK_MIN_DELAY must be a non-negative number of seconds, got "${requestedDelay}"`
    );
  }

  const requested = raw === undefined
    ? (mainnet ? MIN_MAINNET_DELAY_SECONDS : testnetDefault)
    : Math.trunc(raw);

  if (mainnet && requested < MIN_MAINNET_DELAY_SECONDS) {
    const where = networkName ? ` on ${networkName}` : "";
    // eslint-disable-next-line no-console
    console.warn(
      `\n[timelock] Refusing a ${requested}s timelock${where}: mainnet requires at least ` +
      `${MIN_MAINNET_DELAY_SECONDS}s (2 days, TODO.md Phase B). Using ${MIN_MAINNET_DELAY_SECONDS}s.\n`
    );
    return { delay: MIN_MAINNET_DELAY_SECONDS, requested, adjusted: true, mainnet };
  }

  return { delay: requested, requested, adjusted: false, mainnet };
}

module.exports = {
  MIN_MAINNET_DELAY_SECONDS,
  MAINNET_CHAIN_IDS,
  isMainnetChain,
  resolveTimelockDelay,
};
