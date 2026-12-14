// Proposal values for the RESURGE minting limits on the Arbitrum Sepolia hub.
//
// These are *proposal* values, not a live snapshot. The live hub currently runs a small
// attested-claim canary with different epoch caps and zk values; read them from chain (see
// docs/minting-parameters.md §Live testnet values). This file is the pre-agreed launch/whenEnabled
// plan, and test/MintingParams.test.js checks it against the contracts' own validation.
//
// Addresses below are the fresh 2026-12-13 hub, not the retired v4 deployment. Always re-read
// them from deployments/resurgence-deployment-manifest-20261213T190000Z.json before queueing.
//
// Units: RESURGE has 18 decimals, so every amount below is wei. Durations are seconds.
// Chain keys are ethers.encodeBytes32String("bitcoin") / ("dogecoin") — ASCII, right-padded
// to 32 bytes — because that is what scripts/proposeLaceConfig.js:20, scripts/checkRegistryState.js:9
// and test/LegacyAssetClaimEngine.test.js:10 use. (scripts/liveNonEvmProof.js:21 uses
// keccak256("bitcoin") instead; the zk program needs one encoding, see docs/minting-parameters.md §d.)
//
// At launch every non-staking claim path is OFF. The `whenEnabled` block at the bottom holds the
// numbers to switch to once the zk program ships the recipient field and the relay is audited;
// those numbers are deliberately small because they are a rehearsal budget, not an emission plan.

const RESURGE = (n) => BigInt(n) * 10n ** 18n; // 1 RESURGE = 1e18 wei
const DAY = 24 * 60 * 60;

module.exports = {
  network: "arbitrumSepolia",
  chainId: 421614,
  paramsFile: "scripts/minting/params.testnet.js",

  // ── Epoch limits on DormancyRewardController ───────────────────────────────
  // Epoch length in seconds. 1 day: the controller only advances an epoch inside mintReward
  // (DormancyRewardController.sol:159-165), so a short epoch makes rehearsal resets observable.
  // setEpochDuration takes effect at the next reset, not immediately (:310-311).
  epochDuration: DAY,
  // Per-wallet cap, wei. 0 = no minting through the controller (:51-54, :284-299). It also
  // removes the 100,000 RESURGE default the deployed proxy was initialized with (:150).
  maxRewardPerWalletPerEpoch: 0n,
  // Per-chain cap, wei. 0 = off. Must stay >= the per-wallet cap (:292-295).
  maxRewardPerChainPerEpoch: 0n,
  // Global cap, wei. 0 = off; this is the number that actually bounds issuance (:297-298).
  maxRewardGlobalPerEpoch: 0n,

  // ── Relay limits on RewardDistributor ──────────────────────────────────────
  relay: {
    // Per-transaction cap, wei. 0 disables mintForRelay outright (:290-292).
    maxRelayMintPerTx: 0n,
    // Per-period cap, wei. 0 disables relay minting; must be >= the per-tx cap (:318-319).
    maxRelayMintPerPeriod: 0n,
    // Period length in seconds. 0 disables relay minting; governance cannot exceed 30 days (:319).
    relayPeriodDuration: 0,
  },

  // ── Fixed amounts on RewardDistributor ─────────────────────────────────────
  // Reward per verifyAndMint call, wei. 0 = nothing to mint from the direct SP1 path (:530-534).
  sp1RewardAmount: 0n,
  // Legacy non-EVM reward, wei. 0 always: submitDormancyProof is disabled and nothing reads
  // this variable any more (RewardDistributor.sol:478-488, :109), so it is pinned to 0.
  nonEvmRewardAmount: 0n,

  // ── Per-chain dormancy/zk settings ─────────────────────────────────────────
  // Fixed reward per zk dormancy claim, by chain, wei. 0 keeps the claim type unusable:
  // submitZkDormancyClaim reverts with ZkRewardNotSet when the chain's amount is 0
  // (LegacyClaimRegistry.sol:404-406), on top of the policy flag at :609-611.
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
    // LegacyClaimRegistry.submitZkDormancyClaim -> DormancyRewardController.verifyZkProof ->
    // mintReward. OFF: SP1DormancyVerifier now requires the proof to commit the reward
    // recipient (SP1Verifier.sol:100-113, :164-168) and the external SP1 program does not emit
    // that field yet (TODO.md Phase A).
    zkDormancy: false,
    // RewardDistributor.mintForRelay via the BaaLS relay. OFF: no RELAY_MINTER_ROLE holder and
    // all three relay limits 0, which fails closed (:290-292).
    relay: false,
    // RewardDistributor.mintForBridge via a CCIP CrossChainReceiver. OFF: no authorized bridge
    // (:346) and no receiver deployed on the hub (TODO.md Phase E).
    bridge: false,
    // RewardDistributor.verifyAndMint with SP1_VERIFIER_ROLE directly. OFF: no role holder,
    // no verifier wired, reward 0 (:513-514, :530-531).
    sp1Direct: false,
    rationale:
      "Keep every non-staking mint path off on the testnet until the v2 checkpoint/SMT anchoring " +
      "plan lands (docs/zk-plan-v2.md) and the relay/SP1 keys have their own review. The recipient " +
      "field is already committed; the remaining blocker is anchoring, not proof encoding.",
  },

  // ── Values to set once the program ships (NOT for launch) ──────────────────
  whenEnabled: {
    // Per zk claim, wei. 25 RESURGE is small enough that a rehearsal bug cannot move value and
    // still exercises the full fixed-reward path (LegacyClaimRegistry.sol:404-406).
    zkRewardPerClaim: {
      bitcoin: RESURGE(25),
      dogecoin: RESURGE(25),
    },
    // 1,440 blocks x 10 min ≈ 10 days of BTC; 14,400 blocks x 1 min ≈ 10 days of DOGE.
    // Short so a rehearsal proof can be produced from recent testnet activity (:157-162).
    minThresholdBlocks: {
      bitcoin: 1440,
      dogecoin: 14400,
    },
    // 1 day, as above; this is the epoch length the caps below are sized for.
    epochDuration: DAY,
    // 50 RESURGE per wallet per day = two zk claims at 25.
    maxRewardPerWalletPerEpoch: RESURGE(50),
    // 200 RESURGE per chain per day = eight claims for one source chain.
    maxRewardPerChainPerEpoch: RESURGE(200),
    // 500 RESURGE/day globally = ten claims, the total testnet issuance ceiling per epoch.
    maxRewardGlobalPerEpoch: RESURGE(500),
    relay: {
      // 10 RESURGE per relayed claim.
      maxRelayMintPerTx: RESURGE(10),
      // 25 RESURGE per day across all relayed claims: at most two full-size claims.
      maxRelayMintPerPeriod: RESURGE(25),
      // 1 day. Short periods cap the damage from a leaked relayer key (:294-300).
      relayPeriodDuration: DAY,
    },
    // 5 RESURGE per direct SP1 mint, if governance ever grants SP1_VERIFIER_ROLE on testnet.
    sp1RewardAmount: RESURGE(5),
    // Still 0: the legacy path stays deactivated (:487).
    nonEvmRewardAmount: 0n,
  },

  // ── Deployed contracts the calldata targets ────────────────────────────────
  // Last recorded testnet proxies. Sources: scripts/deployLace.js:14-15 (timelock, distributor),
  // scripts/proposeLaceConfig.js:4 (registry), plan.md:560 (controller),
  // deployments/contracts/sp1-verifier.json (SP1DormancyVerifier). SET AND RE-CHECK THESE before
  // queueing: an unreviewed address in a timelock proposal is the whole risk of this script.
  // Any MINTING_* env var overrides the recorded value.
  addresses: {
    rewardDistributor: process.env.MINTING_REWARD_DISTRIBUTOR || "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8",
    // Required from the environment: the only recorded controller address (plan.md:560,
    // "0x7fC5c1f56D1E0D5Fa17A83A44f61f5F1A0Ea23e") is 39 hex characters, i.e. not an address.
    dormancyController: process.env.MINTING_DORMANCY_CONTROLLER || "0x381866a63B43918B968ddF2F659abbe9c72919aB",
    claimRegistry: process.env.MINTING_CLAIM_REGISTRY || "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E",
    sp1DormancyVerifier: process.env.MINTING_SP1_VERIFIER || "0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F",
  },
  addressEnv: {
    rewardDistributor: "MINTING_REWARD_DISTRIBUTOR",
    dormancyController: "MINTING_DORMANCY_CONTROLLER",
    claimRegistry: "MINTING_CLAIM_REGISTRY",
    sp1DormancyVerifier: "MINTING_SP1_VERIFIER",
  },
};
