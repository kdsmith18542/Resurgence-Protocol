// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "./LegacyClaimRegistry.sol";
import "./interfaces/IRewardDistributor.sol";
import "./interfaces/ISP1DormancyVerifier.sol";
import "./interfaces/ISP1DormancyVerifierV2.sol";

/// @title DormancyRewardController
/// @author Resurgence Protocol
/// @notice Validates dormancy claims, enforces per-wallet/per-chain epoch caps, and routes
///         SP1 Groth16 proof verification before minting RESURGE rewards.
/// @dev UUPS upgradeable proxy. Only `LegacyClaimRegistry` (the registry) may call
///      `mintReward` and `verifyZkProof`. All limit/config changes require TIMELOCK_ROLE.
contract DormancyRewardController is Initializable, AccessControlUpgradeable, PausableUpgradeable, UUPSUpgradeable, IDormancyRewardController {
    /// @notice Role required for all governance/config functions and UUPS upgrades.
    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");

    /// @notice Address of the LegacyClaimRegistry that is allowed to call mintReward/verifyZkProof.
    address public registry;

    /// @notice RewardDistributor contract used for RESURGE minting.
    IRewardDistributor public distributor;

    /// @notice Unix timestamp when the current epoch started.
    uint256 public epochStart;

    /// @notice Duration of each epoch in seconds (default: 7 days).
    uint256 public epochDuration;

    /// @notice Monotonically increasing index of the current epoch.
    uint256 public currentEpochIndex;

    /// @notice Maximum RESURGE (in wei) any single EVM wallet may receive per epoch.
    uint256 public maxRewardPerWalletPerEpoch;

    /// @notice Maximum RESURGE (in wei) that may be minted for a single source chain per epoch.
    uint256 public maxRewardPerChainPerEpoch;

    /// @notice Tracks how much RESURGE has been minted to each wallet in each epoch.
    /// @dev epochIndex => evmWallet => amountMinted
    mapping(uint256 => mapping(address => uint256)) public walletEpochMinted;

    /// @notice Tracks how much RESURGE has been minted for each source chain in each epoch.
    /// @dev epochIndex => sourceChainId => amountMinted
    mapping(uint256 => mapping(bytes32 => uint256)) public chainEpochMinted;

    /// @notice Maximum RESURGE (in wei) minted through this controller per epoch across all wallets and chains.
    /// @dev 0 means minting is disabled. Per-wallet and per-chain caps alone can be split across many
    ///      wallets and chain IDs, so this is the cap that bounds total issuance per epoch.
    uint256 public maxRewardGlobalPerEpoch;

    /// @notice Tracks total RESURGE minted per epoch. epochIndex => amountMinted
    mapping(uint256 => uint256) public globalEpochMinted;

    /// @notice One-time claim marker per source wallet: keccak256(abi.encode(chainId, walletAddress)).
    /// @dev This lives in the minting path, not in the replaceable verifier, so swapping the
    ///      verifier can never reset which source wallets have already been paid.
    mapping(bytes32 => bool) public claimedWallets;

    // ── Custom Errors ─────────────────────────────────────────────────────────

    /// @notice Caller is not the authorized LegacyClaimRegistry.
    error DormancyRewardController_OnlyRegistry();

    /// @notice Minting this amount would exceed the per-wallet epoch cap.
    error DormancyRewardController_UserCapExceeded();
    /// @notice Epoch duration is outside the supported range.
    error DormancyRewardController_InvalidEpochDuration();

    /// @notice Minting this amount would exceed the per-chain epoch cap.
    error DormancyRewardController_ChainCapExceeded();

    /// @notice Minting this amount would exceed the global epoch cap (or the cap is unset).
    error DormancyRewardController_GlobalCapExceeded();

    /// @notice A zero address was provided for a required address parameter.
    error DormancyRewardController_InvalidAddress();

    /// @notice The walletAddress argument does not hash to claim.sourceAddressHash.
    error DormancyRewardController_AddressMismatch();

    /// @notice The computed proof hash does not match claim.proofHash.
    error DormancyRewardController_ProofHashMismatch();

    /// @notice RewardDistributor has no SP1DormancyVerifier set.
    error DormancyRewardController_VerifierNotSet();

    /// @notice The source wallet has already been rewarded through this controller.
    error DormancyRewardController_WalletAlreadyClaimed();
    /// @notice The v2 claim and legacy claim describe different source chains.
    error DormancyRewardController_ChainMismatch();
    /// @notice The v2 claim recipient differs from the legacy claim recipient.
    error DormancyRewardController_RecipientMismatch();

    // ── Events ────────────────────────────────────────────────────────────────

    /// @notice Emitted when a new epoch begins.
    /// @param newEpochIndex The index of the newly started epoch.
    /// @param newEpochStart The block timestamp when the new epoch started.
    event EpochReset(uint256 indexed newEpochIndex, uint256 newEpochStart);

    /// @notice Emitted when per-wallet or per-chain epoch limits are updated.
    /// @param maxPerWallet New maximum RESURGE per wallet per epoch (wei).
    /// @param maxPerChain  New maximum RESURGE per chain per epoch (wei).
    event LimitsUpdated(uint256 maxPerWallet, uint256 maxPerChain);

    /// @notice Emitted when the global per-epoch cap is updated.
    event GlobalLimitUpdated(uint256 maxGlobalPerEpoch);

    /// @notice Emitted when the LegacyClaimRegistry address is updated.
    event RegistryUpdated(address indexed newRegistry);

    /// @notice Emitted when the RewardDistributor address is updated.
    event DistributorUpdated(address indexed newDistributor);

    // ── Modifiers ─────────────────────────────────────────────────────────────

    modifier onlyRegistry() {
        if (msg.sender != registry) revert DormancyRewardController_OnlyRegistry();
        _;
    }

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    // ── Initializer ───────────────────────────────────────────────────────────

    /// @notice Initializes the proxy. Called once by the deployer immediately after deployment.
    /// @param _registry   Address of the LegacyClaimRegistry.
    /// @param _distributor Address of the RewardDistributor.
    /// @param _timelock    Address of the TimelockController that governs this contract.
    function initialize(
        address _registry,
        address _distributor,
        address _timelock
    ) public initializer {
        if (_registry == address(0) || _distributor == address(0) || _timelock == address(0)) {
            revert DormancyRewardController_InvalidAddress();
        }

        __AccessControl_init();
        __Pausable_init();

        registry = _registry;
        distributor = IRewardDistributor(_distributor);
        emit RegistryUpdated(_registry);
        emit DistributorUpdated(_distributor);

        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);

        // Grant temporary roles to deployer for setup
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(TIMELOCK_ROLE, msg.sender);

        epochStart = block.timestamp;
        epochDuration = 7 days;
        maxRewardPerWalletPerEpoch = 100000 * 10**18; // 100k RESURGE
        maxRewardPerChainPerEpoch = 1000000 * 10**18; // 1M RESURGE
        maxRewardGlobalPerEpoch = 1000000 * 10**18; // 1M RESURGE across all chains and wallets
        emit GlobalLimitUpdated(maxRewardGlobalPerEpoch);
    }

    // ── Internal ──────────────────────────────────────────────────────────────

    /// @notice Advances the epoch index if the current epoch duration has elapsed.
    function _checkAndResetEpoch() internal {
        if (block.timestamp >= epochStart + epochDuration) {
            epochStart = block.timestamp;
            currentEpochIndex++;
            emit EpochReset(currentEpochIndex, epochStart);
        }
    }

    // ── View / Pure ───────────────────────────────────────────────────────────

    /// @notice Computes the effective reward after applying the confidence multiplier for the claim type.
    /// @param claim The LegacyClaim whose rewardAmount and claimType are used.
    /// @return Adjusted reward amount in wei.
    function calculateAndVerifyReward(
        LegacyClaimRegistry.LegacyClaim calldata claim
    ) external view returns (uint256) {
        uint256 multiplier = getConfidenceMultiplier(claim.claimType);
        return (claim.rewardAmount * multiplier) / 100;
    }

    /// @notice Returns the reward multiplier (as an integer percentage) for a given claim type.
    /// @dev 100 = 1.00x, 110 = 1.10x, 80 = 0.80x, etc. ManualReview returns 0 (no reward).
    /// @param claimType The LegacyClaimType enum value.
    /// @return Multiplier as integer percentage (divide by 100 to get the rate).
    function getConfidenceMultiplier(
        LegacyClaimRegistry.LegacyClaimType claimType
    ) public pure returns (uint256) {
        if (claimType == LegacyClaimRegistry.LegacyClaimType.TransferToVault) {
            return 100;
        }
        if (claimType == LegacyClaimRegistry.LegacyClaimType.BurnProof) {
            return 110;
        }
        if (claimType == LegacyClaimRegistry.LegacyClaimType.LockProof) {
            return 90;
        }
        if (claimType == LegacyClaimRegistry.LegacyClaimType.ZkDormancyProof) {
            return 100;
        }
        if (claimType == LegacyClaimRegistry.LegacyClaimType.SignatureDormancyProof) {
            return 80;
        }
        if (claimType == LegacyClaimRegistry.LegacyClaimType.PublicRpcEvidenceProof) {
            return 60;
        }
        if (claimType == LegacyClaimRegistry.LegacyClaimType.ExplorerEvidenceProof) {
            return 40;
        }
        if (claimType == LegacyClaimRegistry.LegacyClaimType.MultiSourceEvidenceProof) {
            return 70;
        }
        if (claimType == LegacyClaimRegistry.LegacyClaimType.ManualReview) {
            return 0;
        }
        if (claimType == LegacyClaimRegistry.LegacyClaimType.ERC20Stake) {
            return 100;
        }
        return 50;
    }

    // ── Registry-only ─────────────────────────────────────────────────────────

    /// @notice Verifies an SP1 Groth16 dormancy proof via the system SP1DormancyVerifier.
    /// @dev Called exclusively by LegacyClaimRegistry during ZkDormancyProof claim submission.
    ///      Reverts if walletAddress doesn't match claim.sourceAddressHash, if the computed
    ///      proof hash doesn't match claim.proofHash, or if the SP1 verifier rejects the proof.
    /// @param proof             Raw Groth16 proof bytes generated by the SP1 prover.
    /// @param publicInputs      Public inputs committed by the SP1 guest program.
    /// @param walletAddress     Non-EVM wallet address that the proof covers.
    /// @param dormantSinceBlock Block height when the wallet's dormancy window started.
    /// @param currentBlock      Block height at proof generation time.
    /// @param thresholdBlocks   Minimum dormancy window required. BTC produces about 52,560
    ///                          blocks a year, so ~5 years is about 262,800 blocks
    ///                          (governance sets this via setMinThresholdBlocks).
    /// @param claim             The LegacyClaim being submitted; proofHash must match computed hash.
    function verifyZkProof(
        bytes calldata proof,
        bytes calldata publicInputs,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        LegacyClaimRegistry.LegacyClaim calldata claim
    ) external onlyRegistry {
        if (keccak256(abi.encodePacked(walletAddress)) != claim.sourceAddressHash) {
            revert DormancyRewardController_AddressMismatch();
        }

        // One reward per source wallet, regardless of the proof's block range or which
        // verifier implementation is currently installed.
        if (claimedWallets[keccak256(abi.encode(claim.sourceChainId, walletAddress))]) {
            revert DormancyRewardController_WalletAlreadyClaimed();
        }

        bytes32 calculatedProofHash = keccak256(
            abi.encodePacked(
                claim.sourceChainId,
                walletAddress,
                dormantSinceBlock,
                currentBlock,
                thresholdBlocks
            )
        );

        if (calculatedProofHash != claim.proofHash) {
            revert DormancyRewardController_ProofHashMismatch();
        }

        address verifierAddress = distributor.sp1DormancyVerifier();
        if (verifierAddress == address(0)) revert DormancyRewardController_VerifierNotSet();

        bytes32 returnedProofHash = ISP1DormancyVerifier(verifierAddress).verifyDormancyProof(
            proof,
            publicInputs,
            claim.sourceChainId,
            walletAddress,
            dormantSinceBlock,
            currentBlock,
            thresholdBlocks,
            claim.evmWallet
        );

        if (returnedProofHash != claim.proofHash) {
            revert DormancyRewardController_ProofHashMismatch();
        }

        // Verification and minting happen in the same transaction, so marking here cannot
        // burn a wallet whose mint later fails: the whole transaction reverts together.
        claimedWallets[keccak256(abi.encode(claim.sourceChainId, walletAddress))] = true;
    }

    /// @notice Verifies a checkpoint-anchored v2 dormancy proof via the V2 verifier.
    /// @dev Called exclusively by LegacyClaimRegistry during submitZkDormancyClaimV2.
    ///      The claim and the v2 struct must agree, and one source wallet can be paid once.
    /// @param proof               Raw SP1 Groth16 proof bytes.
    /// @param publicInputs        Public values committed by the v2 guest.
    /// @param zkClaim             Claim fields proven by the guest.
    /// @param checkpoint          BaaLS-signed activity checkpoint.
    /// @param checkpointSignature EIP-712 signature by the checkpoint signer.
    /// @param claim               Stored legacy claim; proofHash must equal proofHashV2.
    function verifyZkProofV2(
        bytes calldata proof,
        bytes calldata publicInputs,
        ZkClaimV2 calldata zkClaim,
        ZkCheckpoint calldata checkpoint,
        bytes calldata checkpointSignature,
        LegacyClaimRegistry.LegacyClaim calldata claim
    ) external onlyRegistry {
        if (zkClaim.sourceChainId != claim.sourceChainId) revert DormancyRewardController_ChainMismatch();
        if (zkClaim.recipient != claim.evmWallet || claim.evmWallet == address(0)) {
            revert DormancyRewardController_RecipientMismatch();
        }
        if (keccak256(bytes(zkClaim.walletAddress)) != claim.sourceAddressHash) {
            revert DormancyRewardController_AddressMismatch();
        }

        bytes32 walletKey = keccak256(abi.encode(claim.sourceChainId, zkClaim.walletAddress));
        if (claimedWallets[walletKey]) revert DormancyRewardController_WalletAlreadyClaimed();

        address verifierAddress = distributor.sp1DormancyVerifier();
        if (verifierAddress == address(0)) revert DormancyRewardController_VerifierNotSet();

        bytes32 returnedProofHash = ISP1DormancyVerifierV2(verifierAddress).verifyDormancyProofV2(
            proof,
            publicInputs,
            zkClaim,
            checkpoint,
            checkpointSignature
        );
        if (returnedProofHash != claim.proofHash) revert DormancyRewardController_ProofHashMismatch();

        // Verification and minting happen in the same transaction, so marking here cannot
        // burn a wallet whose mint later fails: the whole transaction reverts together.
        claimedWallets[walletKey] = true;
    }

    /// @notice Returns whether a source wallet has already been rewarded through this controller.
    function isWalletClaimed(bytes32 chainId, string calldata walletAddress) external view returns (bool) {
        return claimedWallets[keccak256(abi.encode(chainId, walletAddress))];
    }

    /// @notice Mints RESURGE to a user after checking epoch caps. Called only by the registry.
    /// @dev Advances the epoch if needed, then checks per-wallet and per-chain caps before minting.
    ///      Reverts if either cap would be exceeded.
    /// @param user         EVM address receiving the RESURGE reward.
    /// @param amount       Amount of RESURGE to mint (wei).
    /// @param sourceChainId bytes32 identifier of the non-EVM source chain (e.g. keccak of "bitcoin").
    function mintReward(
        address user,
        uint256 amount,
        bytes32 sourceChainId
    ) external onlyRegistry whenNotPaused {
        _checkAndResetEpoch();

        uint256 newWalletMinted = walletEpochMinted[currentEpochIndex][user] + amount;
        if (newWalletMinted > maxRewardPerWalletPerEpoch) revert DormancyRewardController_UserCapExceeded();

        uint256 newChainMinted = chainEpochMinted[currentEpochIndex][sourceChainId] + amount;
        if (newChainMinted > maxRewardPerChainPerEpoch) revert DormancyRewardController_ChainCapExceeded();

        uint256 newGlobalMinted = globalEpochMinted[currentEpochIndex] + amount;
        if (newGlobalMinted > maxRewardGlobalPerEpoch) revert DormancyRewardController_GlobalCapExceeded();

        walletEpochMinted[currentEpochIndex][user] = newWalletMinted;
        chainEpochMinted[currentEpochIndex][sourceChainId] = newChainMinted;
        globalEpochMinted[currentEpochIndex] = newGlobalMinted;

        bool success = distributor.mintAndDistribute(user, amount);
        require(success, "Mint failed");
    }

    // ── Governance ────────────────────────────────────────────────────────────

    /// @notice Updates the epoch duration. Takes effect at the start of the next epoch reset.
    /// @dev A zero duration would make _checkAndResetEpoch() advance on every call, silently
    ///      disabling every epoch cap, so durations below one hour are refused. The upper bound
    ///      keeps a typo from freezing the caps for years.
    /// @param duration New epoch duration in seconds.
    function setEpochDuration(uint256 duration) external onlyRole(TIMELOCK_ROLE) {
        if (duration < 1 hours || duration > 365 days) revert DormancyRewardController_InvalidEpochDuration();
        epochDuration = duration;
    }

    /// @notice Updates the maximum RESURGE any single wallet may earn per epoch.
    /// @param limit New cap in wei.
    function setMaxRewardPerWalletPerEpoch(uint256 limit) external onlyRole(TIMELOCK_ROLE) {
        maxRewardPerWalletPerEpoch = limit;
        emit LimitsUpdated(maxRewardPerWalletPerEpoch, maxRewardPerChainPerEpoch);
    }

    /// @notice Updates the maximum RESURGE that may be minted for any single source chain per epoch.
    /// @param limit New cap in wei.
    function setMaxRewardPerChainPerEpoch(uint256 limit) external onlyRole(TIMELOCK_ROLE) {
        maxRewardPerChainPerEpoch = limit;
        emit LimitsUpdated(maxRewardPerWalletPerEpoch, maxRewardPerChainPerEpoch);
    }

    /// @notice Updates the maximum RESURGE minted per epoch across all wallets and chains.
    /// @dev Must be set after upgrading an existing proxy: it starts at 0, which blocks minting.
    /// @param limit New cap in wei.
    function setMaxRewardGlobalPerEpoch(uint256 limit) external onlyRole(TIMELOCK_ROLE) {
        maxRewardGlobalPerEpoch = limit;
        emit GlobalLimitUpdated(limit);
    }

    /// @notice Replaces the LegacyClaimRegistry address. Use only when redeploying the registry.
    /// @param _registry New registry address; must be non-zero.
    function setRegistry(address _registry) external onlyRole(TIMELOCK_ROLE) {
        if (_registry == address(0)) revert DormancyRewardController_InvalidAddress();
        registry = _registry;
        emit RegistryUpdated(_registry);
    }

    /// @notice Replaces the RewardDistributor address.
    /// @param _distributor New distributor address; must be non-zero.
    function setDistributor(address _distributor) external onlyRole(TIMELOCK_ROLE) {
        if (_distributor == address(0)) revert DormancyRewardController_InvalidAddress();
        distributor = IRewardDistributor(_distributor);
        emit DistributorUpdated(_distributor);
    }

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(TIMELOCK_ROLE) {}

    /// @notice Pauses reward minting. Timelock governance only.
    function pause() external onlyRole(TIMELOCK_ROLE) {
        _pause();
    }

    /// @notice Unpauses reward minting. Timelock governance only.
    function unpause() external onlyRole(TIMELOCK_ROLE) {
        _unpause();
    }
}
