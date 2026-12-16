// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "./utils/ReentrancyGuardUpgradeable.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/utils/cryptography/MessageHashUtils.sol";
import "./interfaces/ISP1DormancyVerifierV2.sol";

/// @title LegacyClaimRegistry
/// @author Resurgence Protocol
/// @notice LACE (Legacy Asset Claim Engine) registry — stores, validates, quarantines, and releases
///         non-EVM dormancy claims before RESURGE rewards are minted via DormancyRewardController.
/// @dev UUPS upgradeable proxy. Claims progress through the lifecycle:
///      None → Minted (accepted) or Quarantined (ManualReview / above maxRewardPerClaim)
///                              → Released / Rejected (risk manager)
///      ZkDormancyClaims bypass the oracle role and use SP1 Groth16 proofs instead.
contract LegacyClaimRegistry is Initializable, AccessControlUpgradeable, PausableUpgradeable, UUPSUpgradeable, ReentrancyGuardUpgradeable {
    /// @notice Role for governance configuration and UUPS upgrades.
    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");
    /// @notice Role held by the BaaLS EVMSubmitter oracle — may submit ed25519-verified claims.
    bytes32 public constant DORMANCY_ORACLE_ROLE = keccak256("DORMANCY_ORACLE_ROLE");
    /// @notice Role that may quarantine, release, or reject claims under review.
    bytes32 public constant RISK_MANAGER_ROLE = keccak256("RISK_MANAGER_ROLE");

    /// @notice EIP-712 type of the attestation a DORMANCY_ORACLE_ROLE signer gives for a
    ///         permissionless transfer/burn claim. Field order matches LegacyClaim, plus a deadline.
    bytes32 public constant TRANSFER_CLAIM_TYPEHASH = keccak256(
        "TransferClaim(bytes32 sourceChainId,bytes32 sourceAddressHash,address evmWallet,bytes32 proofHash,bytes32 sourceTxHash,uint8 claimType,uint8 confidenceTier,uint256 lastSeenTimestamp,uint256 dormancySeconds,uint256 rewardAmount,uint256 campaignId,uint256 deadline)"
    );
    bytes32 private constant EIP712_DOMAIN_TYPEHASH = keccak256(
        "EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"
    );
    bytes32 private constant EIP712_NAME_HASH = keccak256("LegacyClaimRegistry");
    bytes32 private constant EIP712_VERSION_HASH = keccak256("1");

    /// @notice Proof type used to substantiate a legacy dormancy claim.
    enum LegacyClaimType {
        ERC20Stake,             // 0 — EVM ERC-20 token staked locally (hub only)
        TransferToVault,        // 1 — non-EVM coins sent to a known vault address
        BurnProof,              // 2 — non-EVM coins verifiably burned (OP_RETURN or equivalent)
        LockProof,              // 3 — coins locked to a time-lock or multisig script
        SignatureDormancyProof, // 4 — key-ownership signature over the canonical dormancy message
        PublicRpcEvidenceProof, // 5 — dormancy verified via public RPC/API (lower confidence)
        ExplorerEvidenceProof,  // 6 — dormancy verified via block explorer screenshot/API
        MultiSourceEvidenceProof, // 7 — multiple independent sources confirming dormancy
        ZkDormancyProof,        // 8 — SP1 Groth16 zero-knowledge proof (trustless)
        ManualReview            // 9 — flagged for human review; no automatic reward
    }

    /// @notice Lifecycle state of a claim ID.
    enum ClaimStatus {
        None,         // 0 — never submitted
        Pending,      // 1 — submitted by oracle; awaiting confirmation
        Verified,     // 2 — confirmed valid; reward minting approved
        Minted,       // 3 — RESURGE successfully minted to evmWallet
        Rejected,     // 4 — permanently rejected (invalid proof or policy violation)
        Quarantined,  // 5 — flagged for review; minting blocked until released or rejected
        Expired       // 6 — claim window elapsed without action
    }

    /// @notice Immutable record of a dormancy claim submission.
    struct LegacyClaim {
        /// @dev bytes32 encoding of the source chain name (e.g. keccak256("bitcoin")).
        bytes32 sourceChainId;
        /// @dev keccak256 hash of the non-EVM wallet address string.
        bytes32 sourceAddressHash;
        /// @dev EVM address that will receive minted RESURGE rewards.
        address evmWallet;
        /// @dev Hash of the proof payload (signature hex, SP1 proof hash, or tx hash).
        bytes32 proofHash;
        /// @dev Transaction hash on the source chain (for TransferToVault/BurnProof types).
        bytes32 sourceTxHash;
        /// @dev Proof type determining the reward multiplier and verification path.
        LegacyClaimType claimType;
        /// @dev ChronoNode confidence tier (1–9); higher = stronger evidence.
        uint8 confidenceTier;
        /// @dev Unix timestamp of the last detected outbound activity on the source chain.
        uint256 lastSeenTimestamp;
        /// @dev Duration of dormancy in seconds (currentTime - lastSeenTimestamp at submission).
        uint256 dormancySeconds;
        /// @dev Requested RESURGE reward amount (wei); subject to policy caps and multipliers.
        uint256 rewardAmount;
        /// @dev Campaign ID this claim is associated with (0 = no campaign).
        uint256 campaignId;
    }

    /// @notice Time-bounded reward distribution campaign.
    struct Campaign {
        uint256 id;
        bool active;
        /// @dev Unix timestamp when the campaign starts accepting claims.
        uint256 startTime;
        /// @dev Unix timestamp after which claims are rejected as CampaignExpired.
        uint256 endTime;
        /// @dev Total RESURGE budget for this campaign (wei).
        uint256 maxTotalRewards;
        /// @dev Running total of RESURGE minted under this campaign (wei).
        uint256 rewardsMinted;
    }

    /// @notice Per-chain or global policy controlling which claim types are accepted and their limits.
    struct ClaimPolicy {
        bool enabled;
        bool transferToVaultEnabled;
        bool burnProofEnabled;
        bool lockProofEnabled;
        bool signatureProofEnabled;
        bool rpcEvidenceEnabled;
        bool explorerEvidenceEnabled;
        bool zkProofEnabled;
        /// @dev Minimum dormancy window required by this policy (seconds).
        uint256 minDormancySeconds;
        /// @dev Deprecated and unused. The claim struct carries no historical-balance field, so
        ///      this cannot be enforced. It stays in storage for proxy layout compatibility and
        ///      governance sets it to 0.
        uint256 minHistoricalBalance;
        /// @dev Maximum RESURGE reward per single claim (wei).
        uint256 maxRewardPerClaim;
        /// @dev Maximum RESURGE reward per epoch across all claims of this policy (wei).
        uint256 maxRewardPerEpoch;
        /// @dev Minimum ChronoNode confidence tier accepted (1–9).
        uint8 minConfidenceTier;
    }

    // ── State Variables ───────────────────────────────────────────────────────

    /// @notice DormancyRewardController that handles SP1 proof verification and reward minting.
    address public rewardController;
    /// @notice Default policy applied when no chain-specific policy overrides exist.
    ClaimPolicy public defaultPolicy;

    /// @notice Prevents the same claim ID from being submitted twice.
    mapping(bytes32 => bool) public consumedClaims;
    /// @notice Prevents the same proof hash from being reused across multiple claims.
    mapping(bytes32 => bool) public consumedProofs;
    /// @notice Tracks the current lifecycle state of each claim ID.
    mapping(bytes32 => ClaimStatus) public claimStatus;
    /// @notice Active and historical reward campaigns.
    mapping(uint256 => Campaign) public campaigns;
    /// @notice Chain-specific policy overrides (key = sourceChainId bytes32).
    mapping(bytes32 => ClaimPolicy) public claimPolicies;
    /// @notice Full claim record indexed by claim ID.
    mapping(bytes32 => LegacyClaim) public claims;

    /// @notice Known vault addresses per chain (used to validate TransferToVault claims).
    mapping(bytes32 => string) public vaultAddresses;
    /// @notice Known burn addresses per chain (used to validate BurnProof claims).
    mapping(bytes32 => string) public burnAddresses;

    // ── Custom Errors ─────────────────────────────────────────────────────────

    /// @notice Claim with this ID has already been fully processed.
    error LegacyClaimRegistry_ClaimAlreadyConsumed(bytes32 claimId);
    /// @notice Proof hash has already been used in a previously processed claim.
    error LegacyClaimRegistry_ProofAlreadyConsumed(bytes32 proofHash);

    /// @notice Raised when a claim names a source transaction already used by another claim.
    error LegacyClaimRegistry_SourceTxAlreadyConsumed(bytes32 sourceTxHash);
    /// @notice Claim is quarantined and cannot be released without RISK_MANAGER_ROLE.
    error LegacyClaimRegistry_ClaimQuarantined(bytes32 claimId);
    /// @notice Claim status is incompatible with the requested operation.
    error LegacyClaimRegistry_ClaimStatusInvalid(bytes32 claimId);
    /// @notice The campaign referenced by this claim is not active.
    error LegacyClaimRegistry_CampaignInactive(uint256 campaignId);
    /// @notice The campaign has passed its endTime.
    error LegacyClaimRegistry_CampaignExpired(uint256 campaignId);
    /// @notice Caller does not hold DORMANCY_ORACLE_ROLE.
    error LegacyClaimRegistry_UnauthorizedOracle();
    /// @notice A required address parameter was zero.
    error LegacyClaimRegistry_InvalidAddress();
    /// @notice Claim failed one or more ClaimPolicy checks.
    error LegacyClaimRegistry_PolicyValidationFailed();
    /// @notice rewardController has not been set yet.
    error LegacyClaimRegistry_RewardControllerNotSet();
    /// @notice confidenceTier is out of the valid range (1–9).
    error LegacyClaimRegistry_InvalidConfidenceTier(uint8 tier);
    /// @notice Reward amount exceeds maxRewardPerClaim or maxRewardPerEpoch policy cap.
    error LegacyClaimRegistry_RewardCapExceeded();
    /// @notice The transfer-claim attestation is not signed by a DORMANCY_ORACLE_ROLE holder.
    error LegacyClaimRegistry_InvalidAttestation();
    /// @notice The transfer-claim attestation's deadline has passed.
    error LegacyClaimRegistry_AttestationExpired();
    /// @notice Minting this claim would exceed the campaign's reward budget.
    error LegacyClaimRegistry_CampaignBudgetExceeded(uint256 campaignId);
    /// @notice The claim's rewardAmount differs from the governance-set amount.
    error LegacyClaimRegistry_RewardAmountMismatch();
    /// @notice No zk reward amount is configured for this source chain.
    error LegacyClaimRegistry_ZkRewardNotSet();
    /// @notice zk dormancy claims must arrive with a proof through submitZkDormancyClaim.
    error LegacyClaimRegistry_ZkClaimRequiresProof();
    /// @notice The chain is not configured for the requested zk proof version.
    error LegacyClaimRegistry_ZkProofVersionMismatch(bytes32 sourceChainId, uint8 expected, uint8 actual);
    /// @notice setZkProofVersion accepts only 0 (off), 1 (v1), or 2 (v2).
    error LegacyClaimRegistry_InvalidZkProofVersion(uint8 version);
    /// @notice The v2 claim struct, legacy claim, and checkpoint disagree.
    error LegacyClaimRegistry_ZkClaimMismatch();
    /// @notice v2 requires a zero dormancy-seconds policy; the block threshold is the gate.
    error LegacyClaimRegistry_ZkPolicyRequiresZeroSeconds();

    // ── Events ────────────────────────────────────────────────────────────────

    /// @notice Emitted when a new claim is accepted and queued for minting.
    event LegacyClaimSubmitted(
        bytes32 indexed claimId,
        bytes32 indexed sourceChainId,
        address indexed evmWallet,
        LegacyClaimType claimType,
        uint256 rewardAmount
    );
    /// @notice Emitted when a claim is flagged and held pending risk review.
    event ClaimQuarantined(bytes32 indexed claimId, string reason);
    /// @notice Emitted when a quarantined claim is cleared for minting.
    event ClaimReleased(bytes32 indexed claimId);
    /// @notice Emitted when a claim is permanently rejected.
    event ClaimRejected(bytes32 indexed claimId);
    /// @notice Emitted when RESURGE is minted for an accepted claim.
    event ClaimMinted(bytes32 indexed claimId, address indexed to, uint256 amount);
    /// @notice Emitted when a campaign is created or its active flag changes.
    event CampaignUpdated(uint256 indexed campaignId, bool active);
    /// @notice Emitted when a chain-specific policy is updated.
    event PolicyUpdated(bytes32 indexed sourceChainId, bool enabled);
    /// @notice Emitted when the default claim policy is replaced.
    event DefaultPolicyUpdated();
    /// @notice Emitted when the DormancyRewardController address is updated.
    event RewardControllerUpdated(address indexed controller);
    /// @notice Emitted when a proof hash from a pre-LACE claim is grandfathered in.
    event ProofGrandfathered(bytes32 indexed proofHash);
    /// @notice Emitted when a claim ID from a pre-LACE claim is grandfathered in.
    event ClaimGrandfathered(bytes32 indexed claimId);
    /// @notice Emitted when the vault address for a source chain is updated.
    event VaultAddressUpdated(bytes32 indexed sourceChainId, string vaultAddress);
    /// @notice Emitted when the burn address for a source chain is updated.
    event BurnAddressUpdated(bytes32 indexed sourceChainId, string burnAddress);
    /// @notice Emitted when the fixed zk claim reward for a source chain is updated.
    event ZkRewardPerClaimUpdated(bytes32 indexed sourceChainId, uint256 amount);
    /// @notice Emitted when a chain moves between zk proof versions (0 off, 1 v1, 2 v2).
    event ZkProofVersionUpdated(bytes32 indexed sourceChainId, uint8 version);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initializes the registry proxy. Called once immediately after deployment.
    /// @param _timelock TimelockController address that will govern this contract.
    function initialize(address _timelock) public initializer {
        if (_timelock == address(0)) revert LegacyClaimRegistry_InvalidAddress();

        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();

        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);
        _grantRole(RISK_MANAGER_ROLE, _timelock);

        // Grant temporary roles to deployer for setup
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(TIMELOCK_ROLE, msg.sender);
        _grantRole(RISK_MANAGER_ROLE, msg.sender);
    }

    /// @notice Computes the canonical claim ID for a LegacyClaim struct.
    /// @dev Deterministic: same claim fields always produce the same ID.
    ///      Used as the key for consumedClaims, claimStatus, and claims mappings.
    /// @param claim The claim to hash.
    /// @return Keccak256 digest of the ABI-encoded claim fields.
    function getClaimId(LegacyClaim calldata claim) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                claim.sourceChainId,
                claim.sourceAddressHash,
                claim.evmWallet,
                claim.claimType,
                claim.proofHash,
                claim.sourceTxHash,
                claim.campaignId
            )
        );
    }

    /// @notice Submits a legacy claim verified by the dormancy oracle
    /// @dev The zk claim type is refused here on purpose: its reward is fixed per chain by
    ///      governance and it must arrive with an on-chain proof (submitZkDormancyClaim).
    ///      Otherwise the oracle path could mint a zk claim with a caller-chosen amount while
    ///      skipping the verifier entirely.
    function submitLegacyClaim(
        LegacyClaim calldata claim,
        bytes calldata /* baalsAttestation */
    ) external onlyRole(DORMANCY_ORACLE_ROLE) whenNotPaused {
        if (claim.claimType == LegacyClaimType.ZkDormancyProof) revert LegacyClaimRegistry_ZkClaimRequiresProof();
        _submitClaimInternal(claim, false);
    }

    /// @notice Submits a transfer-backed claim permissionlessly with a valid BaaLS attestation.
    /// Only TransferToVault and BurnProof claim types are allowed.
    function submitTransferClaim(
        LegacyClaim calldata claim,
        bytes calldata baalsAttestation
    ) external whenNotPaused {
        if (claim.claimType != LegacyClaimType.TransferToVault &&
            claim.claimType != LegacyClaimType.BurnProof) {
            revert LegacyClaimRegistry_PolicyValidationFailed();
        }
        _verifyBaalsAttestation(baalsAttestation, claim);
        _submitClaimInternal(claim, true);
    }

    function _submitClaimInternal(LegacyClaim calldata claim, bool permissionless) internal {
        bytes32 claimId = getClaimId(claim);

        // A claim ID that was ever seen (including quarantined or rejected) cannot be resubmitted.
        if (consumedClaims[claimId] || claimStatus[claimId] != ClaimStatus.None) {
            revert LegacyClaimRegistry_ClaimAlreadyConsumed(claimId);
        }
        if (claim.proofHash != bytes32(0) && consumedProofs[claim.proofHash]) {
            revert LegacyClaimRegistry_ProofAlreadyConsumed(claim.proofHash);
        }
        if (claim.sourceTxHash != bytes32(0) && consumedSourceTxHashes[claim.sourceTxHash]) {
            revert LegacyClaimRegistry_SourceTxAlreadyConsumed(claim.sourceTxHash);
        }

        if (claim.campaignId != 0) {
            Campaign memory campaign = campaigns[claim.campaignId];
            if (!campaign.active) revert LegacyClaimRegistry_CampaignInactive(claim.campaignId);
            if (block.timestamp < campaign.startTime || block.timestamp > campaign.endTime) {
                revert LegacyClaimRegistry_CampaignExpired(claim.campaignId);
            }
        }

        _validatePolicy(claim);

        if (rewardController == address(0)) revert LegacyClaimRegistry_RewardControllerNotSet();

        ClaimPolicy memory policy = _getPolicy(claim.sourceChainId);
        bool shouldQuarantine = (claim.claimType == LegacyClaimType.ManualReview) ||
                               (claim.rewardAmount > policy.maxRewardPerClaim);

        claims[claimId] = claim;

        if (shouldQuarantine) {
            claimStatus[claimId] = ClaimStatus.Quarantined;
            emit LegacyClaimSubmitted(claimId, claim.sourceChainId, claim.evmWallet, claim.claimType, claim.rewardAmount);
            emit ClaimQuarantined(claimId, "Auto-quarantine triggered");
        } else {
            _chargeEpoch(claim.sourceChainId, claim.rewardAmount);
            consumedClaims[claimId] = true;
            if (claim.proofHash != bytes32(0)) {
                consumedProofs[claim.proofHash] = true;
            }
            if (claim.sourceTxHash != bytes32(0)) {
                consumedSourceTxHashes[claim.sourceTxHash] = true;
            }

            claimStatus[claimId] = ClaimStatus.Minted;
            _chargeCampaign(claim.campaignId, claim.rewardAmount);
            emit LegacyClaimSubmitted(claimId, claim.sourceChainId, claim.evmWallet, claim.claimType, claim.rewardAmount);
            emit ClaimMinted(claimId, claim.evmWallet, claim.rewardAmount);

            IDormancyRewardController(rewardController).mintReward(claim.evmWallet, claim.rewardAmount, claim.sourceChainId);
        }
    }

    /// @notice EIP-712 domain separator for transfer-claim attestations.
    function domainSeparator() public view returns (bytes32) {
        return keccak256(abi.encode(
            EIP712_DOMAIN_TYPEHASH, EIP712_NAME_HASH, EIP712_VERSION_HASH, block.chainid, address(this)
        ));
    }

    /// @notice Typed-data digest a DORMANCY_ORACLE_ROLE signer signs to attest a transfer/burn claim.
    /// @dev LegacyClaim has only static fields, so abi.encode(claim) equals the flat field encoding.
    function hashTransferClaim(LegacyClaim calldata claim, uint256 deadline) public view returns (bytes32) {
        bytes32 structHash = keccak256(abi.encode(TRANSFER_CLAIM_TYPEHASH, claim, deadline));
        return MessageHashUtils.toTypedDataHash(domainSeparator(), structHash);
    }

    /// @notice Verifies the oracle attestation for a permissionless transfer/burn claim.
    /// @dev baalsAttestation = abi.encode(uint256 deadline, bytes signature), where signature is an
    ///      EIP-712 signature over the full claim (including rewardAmount) by a DORMANCY_ORACLE_ROLE holder.
    ///      The claimant therefore cannot choose the reward or any other claim field.
    function _verifyBaalsAttestation(
        bytes calldata baalsAttestation,
        LegacyClaim calldata claim
    ) internal view {
        if (claim.sourceTxHash == bytes32(0)) revert LegacyClaimRegistry_PolicyValidationFailed();
        if (baalsAttestation.length < 128) revert LegacyClaimRegistry_InvalidAttestation();
        (uint256 deadline, bytes memory signature) = abi.decode(baalsAttestation, (uint256, bytes));
        if (block.timestamp > deadline) revert LegacyClaimRegistry_AttestationExpired();

        (address signer, ECDSA.RecoverError err, ) = ECDSA.tryRecover(hashTransferClaim(claim, deadline), signature);
        if (err != ECDSA.RecoverError.NoError || !hasRole(DORMANCY_ORACLE_ROLE, signer)) {
            revert LegacyClaimRegistry_InvalidAttestation();
        }
    }

    /// @dev Adds to a campaign's minted total and enforces its budget. No-op for campaignId 0.
    function _chargeCampaign(uint256 campaignId, uint256 amount) internal {
        if (campaignId == 0) return;
        Campaign storage campaign = campaigns[campaignId];
        uint256 newTotal = campaign.rewardsMinted + amount;
        if (newTotal > campaign.maxTotalRewards) revert LegacyClaimRegistry_CampaignBudgetExceeded(campaignId);
        campaign.rewardsMinted = newTotal;
    }

    /// @notice Submits a zk-proof backed claim through the v1 verifier.
    /// @dev Version-gated: reverts unless zkProofVersion[chain] == 1. New deployments use v2.
    function submitZkDormancyClaim(
        bytes calldata groth16Proof,
        bytes calldata publicInputs,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        LegacyClaim calldata claim
    ) external whenNotPaused nonReentrant {
        _requireZkProofVersion(claim.sourceChainId, 1);
        bytes32 claimId = _prepareZkClaim(claim);

        IDormancyRewardController(rewardController).verifyZkProof(
            groth16Proof,
            publicInputs,
            walletAddress,
            dormantSinceBlock,
            currentBlock,
            thresholdBlocks,
            claim
        );

        _finalizeZkClaim(claimId, claim);
    }

    /// @notice Submits a checkpoint-anchored v2 dormancy proof.
    /// @dev Version-gated: reverts unless zkProofVersion[chain] == 2. The v2 claim fields,
    ///      the legacy claim record, and the signed checkpoint must agree. The reward is the
    ///      governance-set fixed bounty; the claimant never receives the dormant assets.
    function submitZkDormancyClaimV2(
        bytes calldata groth16Proof,
        bytes calldata publicInputs,
        ZkClaimV2 calldata zkClaim,
        ZkCheckpoint calldata checkpoint,
        bytes calldata checkpointSignature,
        LegacyClaim calldata claim
    ) external whenNotPaused nonReentrant {
        _requireZkProofVersion(claim.sourceChainId, 2);

        if (
            zkClaim.sourceChainId != claim.sourceChainId ||
            zkClaim.recipient != claim.evmWallet ||
            keccak256(bytes(zkClaim.walletAddress)) != claim.sourceAddressHash ||
            claim.lastSeenTimestamp != checkpoint.checkpointTime
        ) revert LegacyClaimRegistry_ZkClaimMismatch();

        ClaimPolicy memory policy = _getPolicy(claim.sourceChainId);
        if (policy.minDormancySeconds != 0 || claim.dormancySeconds != 0) {
            revert LegacyClaimRegistry_ZkPolicyRequiresZeroSeconds();
        }

        bytes32 claimId = _prepareZkClaim(claim);

        IDormancyRewardController(rewardController).verifyZkProofV2(
            groth16Proof,
            publicInputs,
            zkClaim,
            checkpoint,
            checkpointSignature,
            claim
        );

        _finalizeZkClaim(claimId, claim);
    }

    /// @dev Shared consumed/reward/policy checks and state reservation for zk claims.
    function _prepareZkClaim(LegacyClaim calldata claim) internal returns (bytes32 claimId) {
        claimId = getClaimId(claim);

        if (consumedClaims[claimId] || claimStatus[claimId] != ClaimStatus.None) {
            revert LegacyClaimRegistry_ClaimAlreadyConsumed(claimId);
        }
        if (claim.proofHash != bytes32(0) && consumedProofs[claim.proofHash]) {
            revert LegacyClaimRegistry_ProofAlreadyConsumed(claim.proofHash);
        }
        if (claim.sourceTxHash != bytes32(0) && consumedSourceTxHashes[claim.sourceTxHash]) {
            revert LegacyClaimRegistry_SourceTxAlreadyConsumed(claim.sourceTxHash);
        }

        // zk claims must be typed as zk claims (so zkProofEnabled applies) and the reward is
        // fixed by governance per chain, never chosen by the claimant.
        if (claim.claimType != LegacyClaimType.ZkDormancyProof) revert LegacyClaimRegistry_PolicyValidationFailed();
        uint256 fixedReward = zkRewardPerClaim[claim.sourceChainId];
        if (fixedReward == 0) revert LegacyClaimRegistry_ZkRewardNotSet();
        if (claim.rewardAmount != fixedReward) revert LegacyClaimRegistry_RewardAmountMismatch();

        if (claim.campaignId != 0) {
            Campaign memory campaign = campaigns[claim.campaignId];
            if (!campaign.active) revert LegacyClaimRegistry_CampaignInactive(claim.campaignId);
            if (block.timestamp < campaign.startTime || block.timestamp > campaign.endTime) {
                revert LegacyClaimRegistry_CampaignExpired(claim.campaignId);
            }
        }

        _validatePolicy(claim);

        // zk claims cannot enter the legacy quarantine/release flow: if the governance-fixed
        // reward exceeds the policy's per-claim cap, fail closed instead of minting past it.
        ClaimPolicy memory policy = _getPolicy(claim.sourceChainId);
        if (claim.rewardAmount > policy.maxRewardPerClaim) {
            revert LegacyClaimRegistry_PolicyValidationFailed();
        }

        if (rewardController == address(0)) revert LegacyClaimRegistry_RewardControllerNotSet();

        claims[claimId] = claim;
        // zk claims count toward the policy's per-epoch cap like every other minted claim.
        _chargeEpoch(claim.sourceChainId, claim.rewardAmount);
        consumedClaims[claimId] = true;
        if (claim.proofHash != bytes32(0)) {
            consumedProofs[claim.proofHash] = true;
        }
        if (claim.sourceTxHash != bytes32(0)) {
            consumedSourceTxHashes[claim.sourceTxHash] = true;
        }
        claimStatus[claimId] = ClaimStatus.Minted;
        _chargeCampaign(claim.campaignId, claim.rewardAmount);
    }

    /// @dev Emits claim events and mints the fixed reward after proof verification.
    function _finalizeZkClaim(bytes32 claimId, LegacyClaim calldata claim) internal {
        emit LegacyClaimSubmitted(claimId, claim.sourceChainId, claim.evmWallet, claim.claimType, claim.rewardAmount);
        emit ClaimMinted(claimId, claim.evmWallet, claim.rewardAmount);

        IDormancyRewardController(rewardController).mintReward(claim.evmWallet, claim.rewardAmount, claim.sourceChainId);
    }

    /// @dev Reverts unless the chain is pinned to the expected proof version.
    function _requireZkProofVersion(bytes32 sourceChainId, uint8 expected) internal view {
        uint8 actual = zkProofVersion[sourceChainId];
        if (actual != expected) revert LegacyClaimRegistry_ZkProofVersionMismatch(sourceChainId, expected, actual);
    }

    /// @notice Clears a quarantined claim and mints the reward. Claim must be Quarantined.
    /// @param claimId Claim ID to release.
    function releaseClaim(bytes32 claimId) external onlyRole(RISK_MANAGER_ROLE) whenNotPaused {
        if (claimStatus[claimId] != ClaimStatus.Quarantined) revert LegacyClaimRegistry_ClaimStatusInvalid(claimId);

        LegacyClaim memory claim = claims[claimId];
        if (claim.evmWallet == address(0)) revert LegacyClaimRegistry_InvalidAddress();

        // A quarantined claim does not reserve its proof or source transaction, so another claim
        // may have used either while this one waited. Check again before minting.
        if (claim.proofHash != bytes32(0) && consumedProofs[claim.proofHash]) {
            revert LegacyClaimRegistry_ProofAlreadyConsumed(claim.proofHash);
        }
        if (claim.sourceTxHash != bytes32(0) && consumedSourceTxHashes[claim.sourceTxHash]) {
            revert LegacyClaimRegistry_SourceTxAlreadyConsumed(claim.sourceTxHash);
        }

        _chargeEpoch(claim.sourceChainId, claim.rewardAmount);
        consumedClaims[claimId] = true;
        if (claim.proofHash != bytes32(0)) {
            consumedProofs[claim.proofHash] = true;
        }
        if (claim.sourceTxHash != bytes32(0)) {
            consumedSourceTxHashes[claim.sourceTxHash] = true;
        }

        claimStatus[claimId] = ClaimStatus.Minted;
        _chargeCampaign(claim.campaignId, claim.rewardAmount);
        emit ClaimReleased(claimId);
        emit ClaimMinted(claimId, claim.evmWallet, claim.rewardAmount);

        IDormancyRewardController(rewardController).mintReward(claim.evmWallet, claim.rewardAmount, claim.sourceChainId);
    }

    /// @notice Permanently rejects a quarantined claim. No reward is minted.
    /// @param claimId Claim ID to reject (must be in Quarantined state).
    function rejectClaim(bytes32 claimId) external onlyRole(RISK_MANAGER_ROLE) whenNotPaused {
        if (claimStatus[claimId] != ClaimStatus.Quarantined) revert LegacyClaimRegistry_ClaimStatusInvalid(claimId);

        claimStatus[claimId] = ClaimStatus.Rejected;
        emit ClaimRejected(claimId);
    }

    /// @notice Marks pre-LACE proof hashes as consumed so they cannot be re-submitted.
    /// @dev Used once during migration from submitDormancyProof() to LegacyClaimRegistry.
    /// @param proofHashes Array of proof hashes to grandfather in.
    function grandfatherProofs(bytes32[] calldata proofHashes) external onlyRole(TIMELOCK_ROLE) {
        for (uint256 i = 0; i < proofHashes.length; i++) {
            if (proofHashes[i] != bytes32(0)) {
                consumedProofs[proofHashes[i]] = true;
                emit ProofGrandfathered(proofHashes[i]);
            }
        }
    }

    /// @notice Marks pre-LACE claim IDs as consumed and sets status to Minted.
    /// @dev Used once during migration so historical claims cannot be replayed.
    /// @param claimIds Array of claim IDs to grandfather in.
    function grandfatherClaims(bytes32[] calldata claimIds) external onlyRole(TIMELOCK_ROLE) {
        for (uint256 i = 0; i < claimIds.length; i++) {
            if (claimIds[i] != bytes32(0)) {
                consumedClaims[claimIds[i]] = true;
                claimStatus[claimIds[i]] = ClaimStatus.Minted;
                emit ClaimGrandfathered(claimIds[i]);
            }
        }
    }

    /// @notice Sets a chain-specific ClaimPolicy, overriding the default for that chain.
    /// @param sourceChainId bytes32 chain identifier (e.g. keccak256("bitcoin")).
    /// @param policy        New policy to apply for this chain.
    function setClaimPolicy(
        bytes32 sourceChainId,
        ClaimPolicy calldata policy
    ) external onlyRole(TIMELOCK_ROLE) {
        claimPolicies[sourceChainId] = policy;
        claimPolicyConfigured[sourceChainId] = true;
        emit PolicyUpdated(sourceChainId, policy.enabled);
    }

    /// @notice Replaces the global default policy applied to chains without a specific override.
    /// @param policy New default ClaimPolicy.
    function setDefaultPolicy(ClaimPolicy calldata policy) external onlyRole(TIMELOCK_ROLE) {
        defaultPolicy = policy;
        emit DefaultPolicyUpdated();
    }

    /// @notice Updates the DormancyRewardController address used for proof verification and minting.
    /// @param controller New controller address; must be non-zero.
    function setRewardController(address controller) external onlyRole(TIMELOCK_ROLE) {
        if (controller == address(0)) revert LegacyClaimRegistry_InvalidAddress();
        rewardController = controller;
        emit RewardControllerUpdated(controller);
    }

    /// @notice Sets the known vault address for a non-EVM chain (used in TransferToVault validation).
    /// @param sourceChainId bytes32 chain identifier.
    /// @param vaultAddress  Native-chain address string (e.g. Bitcoin P2PKH).
    function setVaultAddress(
        bytes32 sourceChainId,
        string calldata vaultAddress
    ) external onlyRole(TIMELOCK_ROLE) {
        vaultAddresses[sourceChainId] = vaultAddress;
        emit VaultAddressUpdated(sourceChainId, vaultAddress);
    }

    /// @notice Sets the known unspendable burn address for a non-EVM chain (BurnProof validation).
    /// @param sourceChainId bytes32 chain identifier.
    /// @param burnAddress   Native-chain address string (e.g. "1111111111111111111114oLvT2" for BTC).
    function setBurnAddress(
        bytes32 sourceChainId,
        string calldata burnAddress
    ) external onlyRole(TIMELOCK_ROLE) {
        burnAddresses[sourceChainId] = burnAddress;
        emit BurnAddressUpdated(sourceChainId, burnAddress);
    }

    /// @notice Sets the fixed RESURGE reward for a zk dormancy claim on a source chain.
    /// @dev 0 disables zk claims for that chain.
    function setZkRewardPerClaim(bytes32 sourceChainId, uint256 amount) external onlyRole(TIMELOCK_ROLE) {
        zkRewardPerClaim[sourceChainId] = amount;
        emit ZkRewardPerClaimUpdated(sourceChainId, amount);
    }

    /// @notice Creates or updates a reward campaign.
    /// @param id       Campaign ID (1-based; 0 means no campaign affiliation).
    /// @param campaign Campaign struct with timing and reward cap parameters.
    function setCampaign(uint256 id, Campaign calldata campaign) external onlyRole(TIMELOCK_ROLE) {
        campaigns[id] = campaign;
        emit CampaignUpdated(id, campaign.active);
    }

    // ── Internal Helpers ──────────────────────────────────────────────────────

    /// @dev Charges one claim's reward against its per-epoch cap. A cap of 0 means uncapped.
    function _chargeEpoch(bytes32 sourceChainId, uint256 amount) internal {
        ClaimPolicy memory policy = _getPolicy(sourceChainId);
        if (policy.maxRewardPerEpoch == 0) {
            return;
        }
        // A chain-specific policy is capped per chain; claims that fall back to the default
        // policy share one global cap, matching "across all claims of this policy".
        bytes32 scope = claimPolicyConfigured[sourceChainId] ? sourceChainId : bytes32(0);
        uint256 epoch = block.timestamp / REWARD_EPOCH_DURATION;
        uint256 minted = epochRewardsMinted[scope][epoch];
        if (minted + amount > policy.maxRewardPerEpoch) {
            revert LegacyClaimRegistry_RewardCapExceeded();
        }
        epochRewardsMinted[scope][epoch] = minted + amount;
    }

    /// @notice Pins a source chain to a zk proof version: 0 off, 1 v1, 2 v2.
    /// @dev Both zk entrypoints are gated; setting 0 disables them without touching the policy.
    function setZkProofVersion(bytes32 sourceChainId, uint8 version) external onlyRole(TIMELOCK_ROLE) {
        if (version > 2) revert LegacyClaimRegistry_InvalidZkProofVersion(version);
        zkProofVersion[sourceChainId] = version;
        emit ZkProofVersionUpdated(sourceChainId, version);
    }

    /// @dev Returns the effective policy for a chain: chain-specific once configured, else default.
    ///      A configured-but-disabled chain policy is returned as-is, so setting enabled=false
    ///      really disables the chain instead of silently falling back to the default policy.
    function _getPolicy(bytes32 sourceChainId) internal view returns (ClaimPolicy memory) {
        if (claimPolicyConfigured[sourceChainId]) {
            return claimPolicies[sourceChainId];
        }
        return defaultPolicy;
    }

    /// @dev Reverts with PolicyValidationFailed if any policy constraint is violated by the claim.
    function _validatePolicy(LegacyClaim calldata claim) internal view {
        ClaimPolicy memory policy = _getPolicy(claim.sourceChainId);
        if (!policy.enabled) revert LegacyClaimRegistry_PolicyValidationFailed();

        if (claim.claimType == LegacyClaimType.TransferToVault && !policy.transferToVaultEnabled) {
            revert LegacyClaimRegistry_PolicyValidationFailed();
        }
        if (claim.claimType == LegacyClaimType.BurnProof && !policy.burnProofEnabled) {
            revert LegacyClaimRegistry_PolicyValidationFailed();
        }
        if (claim.claimType == LegacyClaimType.LockProof && !policy.lockProofEnabled) {
            revert LegacyClaimRegistry_PolicyValidationFailed();
        }
        if (claim.claimType == LegacyClaimType.SignatureDormancyProof && !policy.signatureProofEnabled) {
            revert LegacyClaimRegistry_PolicyValidationFailed();
        }
        if (claim.claimType == LegacyClaimType.PublicRpcEvidenceProof && !policy.rpcEvidenceEnabled) {
            revert LegacyClaimRegistry_PolicyValidationFailed();
        }
        if (claim.claimType == LegacyClaimType.ExplorerEvidenceProof && !policy.explorerEvidenceEnabled) {
            revert LegacyClaimRegistry_PolicyValidationFailed();
        }
        if (claim.claimType == LegacyClaimType.ZkDormancyProof && !policy.zkProofEnabled) {
            revert LegacyClaimRegistry_PolicyValidationFailed();
        }

        if (claim.dormancySeconds < policy.minDormancySeconds) revert LegacyClaimRegistry_PolicyValidationFailed();
        if (claim.confidenceTier < policy.minConfidenceTier) revert LegacyClaimRegistry_PolicyValidationFailed();
    }

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(TIMELOCK_ROLE) {}

    /// @notice Pauses claim submissions, releases and rejections. Timelock governance only.
    function pause() external onlyRole(TIMELOCK_ROLE) {
        _pause();
    }

    /// @notice Unpauses claim operations. Timelock governance only.
    function unpause() external onlyRole(TIMELOCK_ROLE) {
        _unpause();
    }

    // ── Storage appended in the mint-authorization hardening upgrade ─────────
    // Keep new state variables below this line to preserve the proxy storage layout.

    /// @notice Fixed RESURGE reward (wei) per zk dormancy claim, by source chain. 0 = disabled.
    mapping(bytes32 => uint256) public zkRewardPerClaim;

    /// @notice Prevents two claims from naming the same source-chain transaction.
    mapping(bytes32 => bool) public consumedSourceTxHashes;
    /// @notice True once setClaimPolicy has been called for a chain, even if it disabled the chain.
    /// @dev Distinguishes "never configured" (fall back to default) from "configured as disabled".
    mapping(bytes32 => bool) public claimPolicyConfigured;

    /// @notice RESURGE minted per source chain per epoch, for maxRewardPerEpoch enforcement.
    mapping(bytes32 => mapping(uint256 => uint256)) public epochRewardsMinted;

    /// @notice Length of a reward-cap epoch. A policy with maxRewardPerEpoch == 0 is uncapped.
    uint256 public constant REWARD_EPOCH_DURATION = 1 days;

    // ── Storage appended in the zk v2 upgrade ────────────────────────────────
    // Keep new state variables below this line to preserve the proxy storage layout.

    /// @notice zk proof version per source chain: 0 = off, 1 = v1, 2 = v2.
    mapping(bytes32 => uint8) public zkProofVersion;
}

interface IDormancyRewardController {
    function calculateAndVerifyReward(LegacyClaimRegistry.LegacyClaim calldata claim) external view returns (uint256);
    function mintReward(address user, uint256 amount, bytes32 sourceChainId) external;
    function verifyZkProof(
        bytes calldata proof,
        bytes calldata publicInputs,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        LegacyClaimRegistry.LegacyClaim calldata claim
    ) external;

    function verifyZkProofV2(
        bytes calldata proof,
        bytes calldata publicInputs,
        ZkClaimV2 calldata zkClaim,
        ZkCheckpoint calldata checkpoint,
        bytes calldata checkpointSignature,
        LegacyClaimRegistry.LegacyClaim calldata claim
    ) external;
}
