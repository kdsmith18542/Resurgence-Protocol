// Launch values for the RESURGE minting limits on Arbitrum One (the mainnet hub).
//
// These are the values the timelock should set on the mainnet deployment. Nothing here has
// been deployed or executed: this file is a proposal for governance review, not deployed
// truth. The reasoning for every value is in docs/minting-parameters.md; test/MintingParams.test.js
// checks that the numbers respect the contracts' own validation.
//
// Units: RESURGE has 18 decimals, so every amount below is wei. Durations are seconds.
// Chain keys are ethers.encodeBytes32String("bitcoin") / ("dogecoin") — ASCII, right-padded
// to 32 bytes — because that is what scripts/proposeLaceConfig.js:20 and
// scripts/checkRegistryState.js:9 use. See docs/minting-parameters.md §d for the encoding the
// external zk program must use.
//
// At launch every non-staking claim path is OFF, exactly as on the testnet: the zk program does
// not yet commit the recipient field and the relay has no audit. The `whenEnabled` block holds
// the numbers to set when that work lands. Mainnet values are never smaller than the testnet
// ones (test/MintingParams.test.js enforces this), so enabling on mainnet cannot silently open a
// smaller limit than the rehearsal used.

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
  // 0 at launch: verifyAndMint would mint 0 anyway, but 0 also makes a mistaken role grant
  // harmless (:530-534).
  sp1RewardAmount: 0n,
  // 0 always: submitDormancyProof is disabled and nothing reads this variable
  // (RewardDistributor.sol:478-488, :109).
  nonEvmRewardAmount: 0n,

  // ── Per-chain dormancy/zk settings ─────────────────────────────────────────
  // Fixed reward per zk dormancy claim, by chain, wei. 0 at launch disables the claim type at the
  // registry (LegacyClaimRegistry.sol:404-406), on top of the policy flag at :609-611.
  zkRewardPerClaim: {
    bitcoin: 0n,
    dogecoin: 0n,
  },
  // Minimum dormancy window per chain, in source-chain blocks, set on SP1DormancyVerifier.
  // 0 disables zk claims for that chain (:157-158). Blocks, not wei.
  minThresholdBlocks: {
    bitcoin: 0,
    dogecoin: 0,
  },

  // ── Which claim paths are on at launch ─────────────────────────────────────
  claimPaths: {
    // LegacyClaimRegistry.submitZkDormancyClaim path. OFF: the external SP1 program does not
    // commit the recipient field that SP1DormancyVerifier binds into the proof
    // (SP1Verifier.sol:100-113, :164-168); TODO.md Phase A keeps it off until it does.
    zkDormancy: false,
    // RewardDistributor.mintForRelay. OFF: no RELAY_MINTER_ROLE holder, all relay limits 0
    // (:290-292), so the relay is fail-closed.
    relay: false,
    // RewardDistributor.mintForBridge. OFF until Phase E spokes exist and are audited (:346).
    bridge: false,
    // RewardDistributor.verifyAndMint. OFF: SP1_VERIFIER_ROLE unheld, verifier unwired, reward 0
    // (:513-514). This path has no epoch cap (:491-493), so it must stay shut.
    sp1Direct: false,
    rationale:
      "Mainnet launches with the same four paths closed as the testnet: the zk program has not " +
      "shipped the recipient commitment, the relay and bridge have no audit, and the direct SP1 " +
      "path has no epoch cap. The numbers below are pre-agreed so that switching a path on is a " +
      "vote about timing, not about economics.",
  },

  // ── Values to set once the program ships (NOT for launch) ──────────────────
  whenEnabled: {
    // Per zk claim, wei. 250 RESURGE for bitcoin, 150 for dogecoin: a dormant BTC wallet is the
    // scarce, well-understood case; DOGE wallets are far more numerous, so the smaller amount
    // keeps the global budget from being spent on cheap-to-find addresses.
    zkRewardPerClaim: {
      bitcoin: RESURGE(250),
      dogecoin: RESURGE(150),
    },
    // 262,800 blocks x 10 min ≈ 5 years of BTC dormancy; 2,628,000 blocks x 1 min ≈ 5 years of
    // DOGE dormancy. The window is the cheapest sybil filter there is (:157-162).
    minThresholdBlocks: {
      bitcoin: 262800,
      dogecoin: 2628000,
    },
    // 7 days, as above; the caps below are sized for one week.
    epochDuration: WEEK,
    // 1,000 RESURGE per wallet per week = four bitcoin claims or six dogecoin claims.
    maxRewardPerWalletPerEpoch: RESURGE(1000),
    // 10,000 RESURGE per chain per week = forty bitcoin claims on the busiest chain.
    maxRewardPerChainPerEpoch: RESURGE(10000),
    // 25,000 RESURGE per week across all chains: 1.3M RESURGE a year, 0.26% of the 500M
    // maxMintSupply, which is the issuance ceiling this path can ever reach (:297-298).
    maxRewardGlobalPerEpoch: RESURGE(25000),
    relay: {
      // 250 RESURGE per relayed claim, the same as one bitcoin zk claim.
      maxRelayMintPerTx: RESURGE(250),
      // 500 RESURGE per day: two full-size relayed claims. A leaked relayer key can therefore
      // mint at most 500 RESURGE a day, 182,500 a year (:294-300).
      maxRelayMintPerPeriod: RESURGE(500),
      // 1 day. A week would let the same key mint 7x as much before anyone notices.
      relayPeriodDuration: DAY,
    },
    // 250 RESURGE per direct SP1 mint, equal to a bitcoin claim. Only relevant if governance
    // ever grants SP1_VERIFIER_ROLE; the recommended state is that nobody holds it.
    sp1RewardAmount: RESURGE(250),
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
    sp1DormancyVerifier: process.env.MINTING_SP1_VERIFIER || undefined,
  },
  addressEnv: {
    rewardDistributor: "MINTING_REWARD_DISTRIBUTOR",
    dormancyController: "MINTING_DORMANCY_CONTROLLER",
    claimRegistry: "MINTING_CLAIM_REGISTRY",
    sp1DormancyVerifier: "MINTING_SP1_VERIFIER",
  },
};
