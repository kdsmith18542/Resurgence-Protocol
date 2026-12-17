const { expect } = require("chai");

// Checks the launch values in scripts/minting/params.{testnet,mainnet}.js against the validation
// the contracts themselves apply, so a bad edit fails here rather than in a timelock proposal:
//   - RewardDistributor.setRelayLimits: period <= 30 days, per-tx <= per-period (RewardDistributor.sol:318-319)
//   - DormancyRewardController.mintReward: per-wallet <= per-chain <= global (DormancyRewardController.sol:291-299)
//   - every disabled path must be disabled by the contract's own off switch, not by intention
//   - the retired zk dormancy bounty has no settings left to switch back on
// The test is dependency-free on purpose: chai only, no new packages, no deployment.
const testnet = require("../scripts/minting/params.testnet.js");
const mainnet = require("../scripts/minting/params.mainnet.js");

const THIRTY_DAYS = 30 * 24 * 60 * 60;
const NETWORKS = [
  ["testnet", testnet],
  ["mainnet", mainnet],
];

// Every key path in an object, so the two files cannot drift apart unnoticed.
function keyPaths(obj, prefix = "") {
  const out = [];
  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (value !== null && typeof value === "object") out.push(...keyPaths(value, path));
    else out.push(path);
  }
  return out.sort();
}

// The numeric limits to compare network to network. chainId is excluded: it is an identifier,
// not a limit, and the testnet id is numerically larger than the mainnet one.
function limits(params, prefix = "") {
  const out = {
    [`${prefix}epochDuration`]: params.epochDuration,
    [`${prefix}relayPeriodDuration`]: params.relay.relayPeriodDuration,
    [`${prefix}maxRewardPerWalletPerEpoch`]: params.maxRewardPerWalletPerEpoch,
    [`${prefix}maxRewardPerChainPerEpoch`]: params.maxRewardPerChainPerEpoch,
    [`${prefix}maxRewardGlobalPerEpoch`]: params.maxRewardGlobalPerEpoch,
    [`${prefix}maxRelayMintPerTx`]: params.relay.maxRelayMintPerTx,
    [`${prefix}maxRelayMintPerPeriod`]: params.relay.maxRelayMintPerPeriod,
    [`${prefix}nonEvmRewardAmount`]: params.nonEvmRewardAmount,
  };
  return out;
}

const AMOUNT_KEYS = [
  "maxRewardPerWalletPerEpoch",
  "maxRewardPerChainPerEpoch",
  "maxRewardGlobalPerEpoch",
  "nonEvmRewardAmount",
];

function check(condition, message) {
  expect(condition, message).to.equal(true);
}

describe("Minting parameters", function () {
  it("exports the same key set for both networks", function () {
    expect(keyPaths(testnet)).to.deep.equal(keyPaths(mainnet));
  });

  it("matches each params file to its network and chain id", function () {
    expect(testnet.network).to.equal("arbitrumSepolia");
    expect(testnet.chainId).to.equal(421614);
    expect(mainnet.network).to.equal("arbitrum");
    expect(mainnet.chainId).to.equal(42161);
    expect(testnet.chainId).to.not.equal(mainnet.chainId);
  });

  it("carries no settings for the retired zk dormancy bounty", function () {
    const retired = ["zkRewardPerClaim", "minThresholdBlocks", "sp1RewardAmount", "zkDormancy", "sp1Direct", "sp1DormancyVerifier"];
    for (const [name, params] of NETWORKS) {
      for (const path of keyPaths(params)) {
        for (const key of retired) {
          check(!path.split(".").includes(key), `${name}.${path} belongs to the removed zk dormancy bounty`);
        }
      }
    }
  });

  it("declares explicit booleans and a rationale for every claim path", function () {
    for (const [name, params] of NETWORKS) {
      const paths = params.claimPaths;
      for (const key of ["relay", "bridge"]) {
        expect(typeof paths[key], `${name}.claimPaths.${key} must be a boolean`).to.equal("boolean");
      }
      expect(paths.rationale, `${name}.claimPaths.rationale`).to.be.a("string").and.not.equal("");
    }
  });

  for (const [name, params] of NETWORKS) {
    describe(`${name} (${params.network}, chain ${params.chainId})`, function () {
      it("uses bigint wei amounts and whole-second durations", function () {
        for (const key of AMOUNT_KEYS) {
          expect(typeof params[key], `${name}.${key}`).to.equal("bigint");
        }
        expect(Number.isInteger(params.epochDuration), `${name}.epochDuration`).to.equal(true);
        expect(Number.isInteger(params.relay.relayPeriodDuration), `${name}.relayPeriodDuration`).to.equal(true);
      });

      it("has a positive epoch duration", function () {
        check(params.epochDuration > 0, `${name}.epochDuration must be > 0`);
      });

      it("respects RewardDistributor.setRelayLimits", function () {
        for (const [label, values] of [
          ["launch", params],
          ["whenEnabled", params.whenEnabled],
        ]) {
          const relay = values.relay;
          check(
            relay.maxRelayMintPerTx <= relay.maxRelayMintPerPeriod,
            `${name}.${label}: maxRelayMintPerTx must be <= maxRelayMintPerPeriod (:318-319)`
          );
          check(
            relay.relayPeriodDuration <= THIRTY_DAYS,
            `${name}.${label}: relayPeriodDuration must be <= 30 days (:319)`
          );
          check(
            Number.isInteger(relay.relayPeriodDuration) && relay.relayPeriodDuration >= 0,
            `${name}.${label}: relayPeriodDuration must be a whole number of seconds`
          );
        }
      });

      it("orders the epoch caps per-wallet <= per-chain <= global", function () {
        for (const [label, values] of [
          ["launch", params],
          ["whenEnabled", params.whenEnabled],
        ]) {
          check(
            values.maxRewardPerWalletPerEpoch <= values.maxRewardPerChainPerEpoch,
            `${name}.${label}: per-wallet cap must be <= per-chain cap (:291-295)`
          );
          check(
            values.maxRewardPerChainPerEpoch <= values.maxRewardGlobalPerEpoch,
            `${name}.${label}: per-chain cap must be <= global cap (:294-298)`
          );
        }
      });

      it("keeps the relay fail-closed while the path is off", function () {
        if (params.claimPaths.relay) return;
        for (const key of ["maxRelayMintPerTx", "maxRelayMintPerPeriod", "relayPeriodDuration"]) {
          check(params.relay[key] === 0n || params.relay[key] === 0, `${name}.relay.${key} must be 0 while relay is off`);
        }
      });

      it("never revives the deactivated legacy dormancy path", function () {
        // submitDormancyProof always reverts (RewardDistributor.sol:478-488) and no live path reads
        // nonEvmRewardAmount (RewardDistributor.sol:109), so a non-zero value is always a mistake.
        check(params.nonEvmRewardAmount === 0n, `${name}.nonEvmRewardAmount must be 0`);
        check(params.whenEnabled.nonEvmRewardAmount === 0n, `${name}.whenEnabled.nonEvmRewardAmount must be 0`);
      });

      it("has positive amounts and thresholds for paths that are switched on", function () {
        if (params.claimPaths.relay) {
          check(params.relay.maxRelayMintPerTx > 0n, `${name}.relay.maxRelayMintPerTx must be > 0 when enabled`);
          check(params.relay.maxRelayMintPerPeriod > 0n, `${name}.relay.maxRelayMintPerPeriod must be > 0 when enabled`);
          check(params.relay.relayPeriodDuration > 0, `${name}.relay.relayPeriodDuration must be > 0 when enabled`);
        }
      });

      it("has a complete, positive whenEnabled configuration", function () {
        const e = params.whenEnabled;
        check(e.epochDuration > 0, `${name}.whenEnabled.epochDuration must be > 0`);
        check(e.maxRewardPerWalletPerEpoch > 0n, `${name}.whenEnabled: per-wallet cap must be > 0`);
        check(e.maxRewardPerChainPerEpoch > 0n, `${name}.whenEnabled: per-chain cap must be > 0`);
        check(e.maxRewardGlobalPerEpoch > 0n, `${name}.whenEnabled: global cap must be > 0`);
        check(e.relay.maxRelayMintPerTx > 0n, `${name}.whenEnabled: relay per-tx must be > 0`);
        check(e.relay.maxRelayMintPerPeriod > 0n, `${name}.whenEnabled: relay per-period must be > 0`);
        check(e.relay.relayPeriodDuration > 0, `${name}.whenEnabled: relay period must be > 0`);
      });
    });
  }

  it("never lets a mainnet limit be smaller than the testnet limit", function () {
    const t = limits(testnet);
    const m = limits(mainnet);
    for (const key of Object.keys(t)) {
      check(
        BigInt(m[key]) >= BigInt(t[key]),
        `mainnet ${key} (${m[key]}) must be >= testnet ${key} (${t[key]})`
      );
    }
    const tEnabled = limits(testnet.whenEnabled, "whenEnabled.");
    const mEnabled = limits(mainnet.whenEnabled, "whenEnabled.");
    for (const key of Object.keys(tEnabled)) {
      check(
        BigInt(mEnabled[key]) >= BigInt(tEnabled[key]),
        `mainnet ${key} (${mEnabled[key]}) must be >= testnet ${key} (${tEnabled[key]})`
      );
    }
  });
});
