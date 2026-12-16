"use strict";

/**
 * Helpers for the vesting-delegate governance proposal (mainnet readiness gate 7).
 *
 * `ResurgeVesting.delegate(delegatee)` is onlyOwner, and ownership sits with the DAO timelock,
 * so changing `ResurgeToken.delegates(vesting)` requires a governance proposal that executes a
 * timelock call to the vesting contract. The delegate must be a governance-controlled contract
 * (typically the timelock itself or a governance Safe) and never the bootstrap EOA.
 */

const BOOTSTRAP_SIGNER = "0x37eA10EE5fAd3b0C5862faDEb3Db888df015b911";

function normalizeAddress(value, label) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error(`${label} must be a valid 20-byte address`);
  }
  const lower = value.toLowerCase();
  if (lower === "0x" + "0".repeat(40)) throw new Error(`${label} must not be the zero address`);
  return value;
}

function validateVestingDelegate({
  delegatee,
  bootstrapSigner = BOOTSTRAP_SIGNER,
  timelock,
  isContract = false,
  allowEoa = false,
}) {
  const delegate = normalizeAddress(delegatee, "delegatee");
  const bootstrap = normalizeAddress(bootstrapSigner, "bootstrapSigner");
  if (delegate.toLowerCase() === bootstrap.toLowerCase()) {
    throw new Error("delegatee must not be the bootstrap signer");
  }
  const timelockNormalized = timelock
    ? normalizeAddress(timelock, "timelock")
    : null;
  const isTimelock = timelockNormalized && delegate.toLowerCase() === timelockNormalized.toLowerCase();
  if (!isTimelock && !isContract && !allowEoa) {
    throw new Error(
      "delegatee must be a governance-controlled contract (timelock or multisig); EOA delegation is refused on mainnet"
    );
  }
  return { delegate, timelock: timelockNormalized, isTimelock: Boolean(isTimelock) };
}

function buildVestingDelegateProposal({ vestingInterface, vesting, delegatee }) {
  const vestingAddress = normalizeAddress(vesting, "vesting");
  const delegate = normalizeAddress(delegatee, "delegatee");
  const calldata = vestingInterface.encodeFunctionData("delegate", [delegate]);
  const description =
    `Delegate ResurgeVesting voting power to governance-controlled address ${delegate} ` +
    "(mainnet readiness gate 7)";
  return {
    targets: [vestingAddress],
    values: [0n],
    calldatas: [calldata],
    description,
    descriptionHash: require("ethers").id(description),
  };
}

function validateLiveVestingDelegate({
  delegate,
  bootstrapSigner = BOOTSTRAP_SIGNER,
  expectedDelegate = null,
  timelock = null,
  isContract = false,
}) {
  if (!delegate || delegate.toLowerCase() === "0x" + "0".repeat(40)) {
    throw new Error(`vesting votes delegate is unset (${delegate || "none"}); mainnet requires a governance multisig/timelock delegate`);
  }
  const address = normalizeAddress(delegate, "delegate");
  const bootstrap = normalizeAddress(bootstrapSigner, "bootstrapSigner");
  if (address.toLowerCase() === bootstrap.toLowerCase()) {
    throw new Error(`vesting votes delegate is the bootstrap signer ${address}; mainnet requires governance multisig/timelock delegate`);
  }
  if (expectedDelegate !== null && expectedDelegate !== undefined && expectedDelegate !== "") {
    const expected = normalizeAddress(expectedDelegate, "GOVERNANCE_DELEGATE");
    if (address.toLowerCase() !== expected.toLowerCase()) {
      throw new Error(`vesting votes delegate is ${address}; expected governance delegate ${expected}`);
    }
  } else if (timelock !== null && timelock !== undefined && timelock !== "") {
    const timelockAddress = normalizeAddress(timelock, "timelock");
    if (address.toLowerCase() !== timelockAddress.toLowerCase()) {
      throw new Error(
        `vesting votes delegate is ${address}, not the timelock ${timelockAddress}; ` +
          "set GOVERNANCE_DELEGATE to explicitly approve a separate governance-controlled multisig"
      );
    }
  }
  if (!isContract) {
    throw new Error(`vesting votes delegate ${address} is an EOA; mainnet requires a governance-controlled contract/multisig/timelock`);
  }
  return {
    delegate: address,
    bootstrapSigner: bootstrap,
    expectedDelegate: expectedDelegate || null,
  };
}

module.exports = {
  BOOTSTRAP_SIGNER,
  normalizeAddress,
  validateVestingDelegate,
  validateLiveVestingDelegate,
  buildVestingDelegateProposal,
};
