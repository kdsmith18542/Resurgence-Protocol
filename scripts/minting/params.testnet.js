// Proposal values for the RESURGE minting limits on the Arbitrum Sepolia hub.
//
// These are *proposal* values, not a live snapshot. The live hub currently runs a small
// attested-claim canary with different epoch caps; read them from chain (see
// docs/minting-parameters.md §Live testnet values). This file is the pre-agreed launch/whenEnabled
// plan, and test/MintingParams.test.js checks it against the contracts' own validation.
//
// Addresses below are the fresh 2026-12-13 hub, not the retired v4 deployment. Always re-read
// them from deployments/resurgence-deployment-manifest-20261213T190000Z.json before queueing.
//
// Units: RESURGE has 18 decimals, so every amount below is wei. Durations are seconds.
//
// At launch every non-staking claim path is OFF. The zk dormancy bounty (claim type 8 and the
// direct SP1 mint) was removed from the contracts on 2026-12-17, so it has no settings here.
// The `whenEnabled` block at the bottom holds the numbers to switch to once the relay is audited
// and LACE claims open; those numbers are deliberately small because they are a rehearsal budget,
// not an emission plan.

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
  // Legacy non-EVM reward, wei. 0 always: submitDormancyProof is disabled and nothing reads
  // this variable any more (RewardDistributor.sol:478-488, :109), so it is pinned to 0.
  nonEvmRewardAmount: 0n,

  // ── Which claim paths are on at launch ─────────────────────────────────────
  claimPaths: {
    // RewardDistributor.mintForRelay via the BaaLS relay. OFF: no RELAY_MINTER_ROLE holder and
    // all three relay limits 0, which fails closed (:290-292).
    relay: false,
    // RewardDistributor.mintForBridge via a CCIP CrossChainReceiver. OFF: no authorized bridge
    // (:346) and no receiver deployed on the hub (TODO.md Phase E).
    bridge: false,
    rationale:
      "Keep every non-staking mint path off on the testnet until the relay and bridge keys have " +
      "their own review. The zk dormancy bounty is no longer part of the protocol.",
  },

  // ── Values to set once the relay is audited (NOT for launch) ───────────────
  whenEnabled: {
    // 1 day, as above; this is the epoch length the caps below are sized for.
    epochDuration: DAY,
    // 50 RESURGE per wallet per day.
    maxRewardPerWalletPerEpoch: RESURGE(50),
    // 200 RESURGE per chain per day.
    maxRewardPerChainPerEpoch: RESURGE(200),
    // 500 RESURGE/day globally, the total testnet claim issuance ceiling per epoch.
    maxRewardGlobalPerEpoch: RESURGE(500),
    relay: {
      // 10 RESURGE per relayed claim.
      maxRelayMintPerTx: RESURGE(10),
      // 25 RESURGE per day across all relayed claims: at most two full-size claims.
      maxRelayMintPerPeriod: RESURGE(25),
      // 1 day. Short periods cap the damage from a leaked relayer key (:294-300).
      relayPeriodDuration: DAY,
    },
    // Still 0: the legacy path stays deactivated (:487).
    nonEvmRewardAmount: 0n,
  },

  // ── Deployed contracts the calldata targets ────────────────────────────────
  // Last recorded testnet proxies. Sources: scripts/deployLace.js:14-15 (timelock, distributor),
  // scripts/proposeLaceConfig.js:4 (registry), plan.md:560 (controller). SET AND RE-CHECK THESE before
  // queueing: an unreviewed address in a timelock proposal is the whole risk of this script.
  // Any MINTING_* env var overrides the recorded value.
  addresses: {
    rewardDistributor: process.env.MINTING_REWARD_DISTRIBUTOR || "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8",
    // Required from the environment: the only recorded controller address (plan.md:560,
    // "0x7fC5c1f56D1E0D5Fa17A83A44f61f5F1A0Ea23e") is 39 hex characters, i.e. not an address.
    dormancyController: process.env.MINTING_DORMANCY_CONTROLLER || "0x381866a63B43918B968ddF2F659abbe9c72919aB",
    claimRegistry: process.env.MINTING_CLAIM_REGISTRY || "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E",
  },
  addressEnv: {
    rewardDistributor: "MINTING_REWARD_DISTRIBUTOR",
    dormancyController: "MINTING_DORMANCY_CONTROLLER",
    claimRegistry: "MINTING_CLAIM_REGISTRY",
  },
};
