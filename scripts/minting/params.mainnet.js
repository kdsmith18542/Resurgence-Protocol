// Launch values for the RESURGE minting limits on Arbitrum One (the mainnet hub).
//
// These are the values the timelock should set on the mainnet deployment. Nothing here has
// been deployed or executed: this file is a proposal for governance review, not deployed
// truth. The reasoning for every value is in docs/minting-parameters.md; test/MintingParams.test.js
// checks that the numbers respect the contracts' own validation.
//
// Units: RESURGE has 18 decimals, so every amount below is wei. Durations are seconds.
//
// At launch every non-staking claim path is OFF, exactly as on the testnet. The zk dormancy
// bounty was removed from the contracts on 2026-12-17, so it has no settings here. The relay has
// no audit. The `whenEnabled` block holds the numbers to set when that work lands. Mainnet values
// are never smaller than the testnet ones (test/MintingParams.test.js enforces this), so enabling
// on mainnet cannot silently open a smaller limit than the rehearsal used.

const RESURGE = (n) => BigInt(n) * 10n ** 18n; // 1 RESURGE = 1e18 wei
const DAY = 24 * 60 * 60;
const WEEK = 7 * DAY;

module.exports = {
  network: "arbitrum",
  chainId: 42161,
  paramsFile: "scripts/minting/params.mainnet.js",

  // ── Epoch limits on DormancyRewardController ───────────────────────────────
  // 7 days, the contract's initialize() default (:149), kept because a weekly issuance budget is
  // the smallest period that still lets a human review one before the next.
  epochDuration: WEEK,
  // 0 at launch: mintReward then reverts GlobalCapExceeded (:297-298), so no claim can mint even
  // if a policy is switched on by mistake. This also removes the 100,000 default (:150).
  maxRewardPerWalletPerEpoch: 0n,
  // 0 at launch. Must be <= the global cap when enabled (:294-298).
  maxRewardPerChainPerEpoch: 0n,
  // 0 at launch. The one number that bounds total claim issuance per epoch (:51-54). It also
  // overrides the 1,000,000 RESURGE default the deployed proxy was initialized with (:152).
  maxRewardGlobalPerEpoch: 0n,

  // ── Relay limits on RewardDistributor ──────────────────────────────────────
  relay: {
    // 0 at launch: mintForRelay reverts RelayLimitsNotSet before any mint (:290-292).
    maxRelayMintPerTx: 0n,
    // 0 at launch. Contract rule: never below the per-tx cap (:318-319).
    maxRelayMintPerPeriod: 0n,
    // 0 at launch. Contract rule: never above 30 days (:319).
    relayPeriodDuration: 0,
  },

  // ── Fixed amounts on RewardDistributor ─────────────────────────────────────
  // 0 always: submitDormancyProof is disabled and nothing reads this variable
  // (RewardDistributor.sol:478-488, :109).
  nonEvmRewardAmount: 0n,

  // ── Which claim paths are on at launch ─────────────────────────────────────
  claimPaths: {
    // RewardDistributor.mintForRelay. OFF: no RELAY_MINTER_ROLE holder, all relay limits 0
    // (:290-292), so the relay is fail-closed.
    relay: false,
    // RewardDistributor.mintForBridge. OFF until Phase E spokes exist and are audited (:346).
    bridge: false,
    rationale:
      "Mainnet launches with the same paths closed as the testnet: the relay and bridge have no " +
      "audit. The numbers below are pre-agreed so that switching a path on is a vote about " +
      "timing, not about economics. The zk dormancy bounty is no longer part of the protocol.",
  },

  // ── Values to set once the relay is audited (NOT for launch) ───────────────
  whenEnabled: {
    // 7 days, as above; the caps below are sized for one week.
    epochDuration: WEEK,
    // 1,000 RESURGE per wallet per week.
    maxRewardPerWalletPerEpoch: RESURGE(1000),
    // 10,000 RESURGE per chain per week.
    maxRewardPerChainPerEpoch: RESURGE(10000),
    // 25,000 RESURGE per week across all chains: 1.3M RESURGE a year, 0.26% of the 500M
    // maxMintSupply, which is the issuance ceiling this path can ever reach (:297-298).
    maxRewardGlobalPerEpoch: RESURGE(25000),
    relay: {
      // 250 RESURGE per relayed claim.
      maxRelayMintPerTx: RESURGE(250),
      // 500 RESURGE per day: two full-size relayed claims. A leaked relayer key can therefore
      // mint at most 500 RESURGE a day, 182,500 a year (:294-300).
      maxRelayMintPerPeriod: RESURGE(500),
      // 1 day. A week would let the same key mint 7x as much before anyone notices.
      relayPeriodDuration: DAY,
    },
    // Still 0: the legacy path stays deactivated (:487).
    nonEvmRewardAmount: 0n,
  },

  // ── Deployed contracts the calldata targets ────────────────────────────────
  // Nothing is deployed on Arbitrum One yet, so there is no recorded address to fall back on.
  // printMintingPlan.js refuses to build calldata until each MINTING_* env var is set, which is
  // deliberate: this file must never carry an address nobody verified.
  addresses: {
    rewardDistributor: process.env.MINTING_REWARD_DISTRIBUTOR || undefined,
    dormancyController: process.env.MINTING_DORMANCY_CONTROLLER || undefined,
    claimRegistry: process.env.MINTING_CLAIM_REGISTRY || undefined,
  },
  addressEnv: {
    rewardDistributor: "MINTING_REWARD_DISTRIBUTOR",
    dormancyController: "MINTING_DORMANCY_CONTROLLER",
    claimRegistry: "MINTING_CLAIM_REGISTRY",
  },
};
