// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./interfaces/ISP1DormancyVerifierV2.sol";
import { ISP1Verifier } from "./SP1Verifier.sol";
import "@openzeppelin/contracts/access/Ownable2Step.sol";
import "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import "@openzeppelin/contracts/interfaces/IERC1271.sol";

/// @title SP1DormancyVerifierV2
/// @notice Verifies checkpoint-anchored SP1 Groth16 dormancy proofs (v2).
/// @dev The checkpoint is EIP-712 signed by `checkpointSigner` (EOA on testnet or an
///      EIP-1271 contract/Safe on production). The claim submitter key is separate and
///      never signs checkpoints. Ownership must be transferred to the timelock after
///      deployment. See docs/zk-plan-v2.md §2, §4, §6.1.
contract SP1DormancyVerifierV2 is ISP1DormancyVerifierV2, Ownable2Step, EIP712 {
    /// @notice EIP-712 type hash for ZkCheckpoint.
    bytes32 public constant CHECKPOINT_TYPEHASH = keccak256(
        "ZkCheckpoint(bytes32 sourceChainId,uint64 tipHeight,bytes32 tipHash,uint64 indexedFromHeight,uint64 indexedHeight,bytes32 activityRoot,uint64 checkpointTime,uint64 nonce)"
    );

    /// @notice Bounds for maxCheckpointAge.
    uint64 public constant MIN_CHECKPOINT_AGE = 5 minutes;
    uint64 public constant MAX_CHECKPOINT_AGE = 1 hours;

    /// @notice Upper bound for nonceLag.
    uint64 public constant MAX_NONCE_LAG = 10;

    bytes4 private constant EIP1271_MAGIC_VALUE = 0x1626ba7e;

    /// @notice Succinct SP1 Groth16 verifier.
    ISP1Verifier public sp1Verifier;

    /// @notice Program ID (vkey) of the v2 dormancy guest program.
    bytes32 public dormancyProgramIdV2;

    /// @notice Contracts allowed to consume proofs (DormancyRewardController only).
    mapping(address => bool) public authorizedCallers;

    /// @notice Minimum dormancy window in source-chain blocks per chain. 0 disables the chain.
    mapping(bytes32 => uint64) public minThresholdBlocks;

    /// @notice EOA or EIP-1271 contract that signs ZkCheckpoint values.
    address public checkpointSigner;

    /// @notice Maximum accepted checkpoint age in seconds (5 minutes .. 1 hour).
    uint64 public maxCheckpointAge;

    /// @notice Number of nonces behind latestNonce still accepted.
    uint64 public nonceLag;

    /// @notice Highest checkpoint nonce accepted per source chain.
    mapping(bytes32 => uint64) public latestNonce;

    /// @notice Replay guard for v2 proof hashes.
    mapping(bytes32 => bool) public verifiedProofsV2;

    event DormancyProofVerifiedV2(
        bytes32 indexed proofHash,
        bytes32 indexed chainId,
        string indexed walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        uint64 lastActivity,
        uint64 firstSeen,
        uint64 checkpointNonce,
        bytes32 activityRoot
    );
    event SP1VerifierUpdated(address indexed newVerifier);
    event DormancyProgramIdV2Updated(bytes32 indexed newProgramId);
    event AuthorizedCallerSet(address indexed caller, bool allowed);
    event MinThresholdBlocksSet(bytes32 indexed chainId, uint64 minBlocks);
    event CheckpointSignerUpdated(address indexed newSigner);
    event MaxCheckpointAgeUpdated(uint64 newAge);
    event NonceLagUpdated(uint64 newLag);

    error SP1DormancyVerifierV2_UnauthorizedCaller();
    error SP1DormancyVerifierV2_VerifierNotSet();
    error SP1DormancyVerifierV2_InvalidProof();
    error SP1DormancyVerifierV2_ProofAlreadyVerified();
    error SP1DormancyVerifierV2_PublicValuesMismatch();
    error SP1DormancyVerifierV2_ChainNotEnabled();
    error SP1DormancyVerifierV2_ThresholdTooLow();
    error SP1DormancyVerifierV2_InvalidBlockRange();
    error SP1DormancyVerifierV2_InvalidRecipient();
    error SP1DormancyVerifierV2_InvalidWalletLength();
    error SP1DormancyVerifierV2_InvalidActivity();
    error SP1DormancyVerifierV2_InvalidCheckpointChain();
    error SP1DormancyVerifierV2_InvalidCheckpointTip();
    error SP1DormancyVerifierV2_InvalidCheckpointCoverage();
    error SP1DormancyVerifierV2_InvalidCheckpointHash();
    error SP1DormancyVerifierV2_InvalidCheckpointTime();
    error SP1DormancyVerifierV2_StaleCheckpoint();
    error SP1DormancyVerifierV2_CheckpointNonceOutOfWindow();
    error SP1DormancyVerifierV2_CheckpointSignerNotSet();
    error SP1DormancyVerifierV2_InvalidCheckpointSignature();
    error SP1DormancyVerifierV2_InvalidAddress();
    error SP1DormancyVerifierV2_InvalidProgramId();
    error SP1DormancyVerifierV2_InvalidCheckpointAge();
    error SP1DormancyVerifierV2_InvalidNonceLag();

    constructor(address _sp1Verifier, bytes32 _dormancyProgramIdV2)
        Ownable(msg.sender)
        EIP712("BaaLSCheckpoint", "1")
    {
        require(_sp1Verifier != address(0), "SP1DormancyVerifierV2_InvalidVerifier");
        require(_dormancyProgramIdV2 != bytes32(0), "SP1DormancyVerifierV2_InvalidProgramId");
        sp1Verifier = ISP1Verifier(_sp1Verifier);
        dormancyProgramIdV2 = _dormancyProgramIdV2;
        maxCheckpointAge = 1 hours;
        nonceLag = 3;
    }

    /// @notice Public values the v2 guest commits (docs/zk-plan-v2.md §4.1).
    function expectedPublicValuesV2(
        bytes32 sourceChainId,
        string memory walletAddress,
        uint64 dormantSince,
        uint64 current,
        uint64 threshold,
        address recipient,
        bytes32 tipHash,
        bytes32 activityRoot,
        uint64 lastActivity,
        uint64 firstSeen
    ) public pure returns (bytes memory) {
        return abi.encode(
            sourceChainId,
            walletAddress,
            dormantSince,
            current,
            threshold,
            recipient,
            tipHash,
            activityRoot,
            lastActivity,
            firstSeen
        );
    }

    /// @notice Canonical sourceAddressHash = keccak256(bytes(canonicalWallet)).
    function computeSourceAddressHash(string memory canonicalWallet) public pure returns (bytes32) {
        return keccak256(bytes(canonicalWallet));
    }

    /// @notice Canonical proofHashV2 binding the checkpoint tip and activity root.
    function computeProofHashV2(
        bytes32 sourceChainId,
        string memory canonicalWallet,
        uint64 dormantSince,
        uint64 current,
        uint64 threshold,
        bytes32 tipHash,
        bytes32 activityRoot
    ) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                sourceChainId,
                canonicalWallet,
                dormantSince,
                current,
                threshold,
                tipHash,
                activityRoot
            )
        );
    }

    /// @notice EIP-712 digest of a ZkCheckpoint; public for tests and BaaLS.
    function checkpointDigest(ZkCheckpoint calldata checkpoint) external view returns (bytes32) {
        return _checkpointDigest(checkpoint);
    }

    /// @notice EIP-712 domain separator.
    function domainSeparator() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    /// @notice Verifies a v2 checkpoint-anchored dormancy proof.
    function verifyDormancyProofV2(
        bytes calldata proof,
        bytes calldata publicInputs,
        ZkClaimV2 calldata claim,
        ZkCheckpoint calldata checkpoint,
        bytes calldata checkpointSignature
    ) external override returns (bytes32 proofHash) {
        if (!authorizedCallers[msg.sender]) revert SP1DormancyVerifierV2_UnauthorizedCaller();
        if (address(sp1Verifier) == address(0)) revert SP1DormancyVerifierV2_VerifierNotSet();

        _checkClaimParams(claim);
        _checkCheckpoint(claim, checkpoint, checkpointSignature);
        _checkPublicValues(publicInputs, claim, checkpoint);
        _verifySp1Proof(proof, publicInputs);

        proofHash = _recordProof(claim, checkpoint);
    }

    /// @dev Binds the proof's committed public values to the claim and checkpoint.
    function _checkPublicValues(
        bytes calldata publicInputs,
        ZkClaimV2 calldata claim,
        ZkCheckpoint calldata checkpoint
    ) internal pure {
        bytes memory expected = abi.encode(
            claim.sourceChainId,
            claim.walletAddress,
            claim.dormantSince,
            claim.current,
            claim.threshold,
            claim.recipient,
            checkpoint.tipHash,
            checkpoint.activityRoot,
            claim.lastActivity,
            claim.firstSeen
        );
        if (keccak256(publicInputs) != keccak256(expected)) {
            revert SP1DormancyVerifierV2_PublicValuesMismatch();
        }
    }

    /// @dev Marks the proof used and emits the verification event.
    function _recordProof(ZkClaimV2 calldata claim, ZkCheckpoint calldata checkpoint)
        internal
        returns (bytes32 proofHash)
    {
        proofHash = computeProofHashV2(
            claim.sourceChainId,
            claim.walletAddress,
            claim.dormantSince,
            claim.current,
            claim.threshold,
            checkpoint.tipHash,
            checkpoint.activityRoot
        );
        if (verifiedProofsV2[proofHash]) revert SP1DormancyVerifierV2_ProofAlreadyVerified();
        verifiedProofsV2[proofHash] = true;

        emit DormancyProofVerifiedV2(
            proofHash,
            claim.sourceChainId,
            claim.walletAddress,
            claim.dormantSince,
            claim.current,
            claim.threshold,
            claim.lastActivity,
            claim.firstSeen,
            checkpoint.nonce,
            checkpoint.activityRoot
        );
    }

    /// @dev Validates claim-local bounds and activity fields.
    function _checkClaimParams(ZkClaimV2 calldata claim) internal view {
        if (claim.recipient == address(0)) revert SP1DormancyVerifierV2_InvalidRecipient();

        uint256 walletLen = bytes(claim.walletAddress).length;
        if (walletLen == 0 || walletLen > 128) revert SP1DormancyVerifierV2_InvalidWalletLength();

        uint64 minBlocks = minThresholdBlocks[claim.sourceChainId];
        if (minBlocks == 0) revert SP1DormancyVerifierV2_ChainNotEnabled();
        if (claim.threshold < minBlocks) revert SP1DormancyVerifierV2_ThresholdTooLow();

        if (claim.current < claim.dormantSince) revert SP1DormancyVerifierV2_InvalidBlockRange();
        if (claim.current - claim.dormantSince < claim.threshold) {
            revert SP1DormancyVerifierV2_InvalidBlockRange();
        }

        // Empty leaf / invented address and post-dormancy activity are rejected.
        if (claim.firstSeen == 0) revert SP1DormancyVerifierV2_InvalidActivity();
        if (claim.firstSeen > claim.dormantSince) revert SP1DormancyVerifierV2_InvalidActivity();
        if (claim.lastActivity > claim.dormantSince) revert SP1DormancyVerifierV2_InvalidActivity();
    }

    /// @dev Validates checkpoint coverage, freshness, nonce window, and signature.
    function _checkCheckpoint(
        ZkClaimV2 calldata claim,
        ZkCheckpoint calldata checkpoint,
        bytes calldata signature
    ) internal {
        if (checkpoint.sourceChainId != claim.sourceChainId) {
            revert SP1DormancyVerifierV2_InvalidCheckpointChain();
        }
        if (checkpoint.tipHeight != checkpoint.indexedHeight) {
            revert SP1DormancyVerifierV2_InvalidCheckpointTip();
        }
        if (
            checkpoint.indexedHeight < claim.current ||
            checkpoint.indexedFromHeight > claim.dormantSince
        ) {
            revert SP1DormancyVerifierV2_InvalidCheckpointCoverage();
        }
        if (checkpoint.tipHash == bytes32(0) || checkpoint.activityRoot == bytes32(0)) {
            revert SP1DormancyVerifierV2_InvalidCheckpointHash();
        }
        if (checkpoint.checkpointTime > block.timestamp) {
            revert SP1DormancyVerifierV2_InvalidCheckpointTime();
        }
        if (block.timestamp - checkpoint.checkpointTime > maxCheckpointAge) {
            revert SP1DormancyVerifierV2_StaleCheckpoint();
        }

        bytes32 chainId = checkpoint.sourceChainId;
        uint64 latest = latestNonce[chainId];
        if (uint256(latest) > uint256(checkpoint.nonce) + uint256(nonceLag)) {
            revert SP1DormancyVerifierV2_CheckpointNonceOutOfWindow();
        }

        if (checkpointSigner == address(0)) revert SP1DormancyVerifierV2_CheckpointSignerNotSet();
        bytes32 digest = _checkpointDigest(checkpoint);
        if (!_isValidCheckpointSignature(digest, signature)) {
            revert SP1DormancyVerifierV2_InvalidCheckpointSignature();
        }

        if (checkpoint.nonce > latest) {
            latestNonce[chainId] = checkpoint.nonce;
        }
    }

    function _checkpointDigest(ZkCheckpoint calldata checkpoint) internal view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    CHECKPOINT_TYPEHASH,
                    checkpoint.sourceChainId,
                    checkpoint.tipHeight,
                    checkpoint.tipHash,
                    checkpoint.indexedFromHeight,
                    checkpoint.indexedHeight,
                    checkpoint.activityRoot,
                    checkpoint.checkpointTime,
                    checkpoint.nonce
                )
            )
        );
    }

    /// @dev EOA signatures use ECDSA; contract signers must return the EIP-1271 magic value.
    function _isValidCheckpointSignature(bytes32 digest, bytes calldata signature)
        internal
        view
        returns (bool)
    {
        address signer = checkpointSigner;
        if (signer.code.length > 0) {
            (bool ok, bytes memory result) = signer.staticcall(
                abi.encodeWithSelector(IERC1271.isValidSignature.selector, digest, signature)
            );
            if (!ok || result.length < 32) return false;
            return abi.decode(result, (bytes4)) == EIP1271_MAGIC_VALUE;
        }
        (address recovered, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, signature);
        return err == ECDSA.RecoverError.NoError && recovered == signer;
    }

    function _verifySp1Proof(bytes calldata proof, bytes calldata publicInputs) internal view {
        try sp1Verifier.verifyProof(dormancyProgramIdV2, publicInputs, proof) {} catch {
            revert SP1DormancyVerifierV2_InvalidProof();
        }
    }

    // ── Admin (timelock after setup) ──────────────────────────────────────────

    function setSP1Verifier(address newVerifier) external onlyOwner {
        if (newVerifier == address(0)) revert SP1DormancyVerifierV2_InvalidAddress();
        sp1Verifier = ISP1Verifier(newVerifier);
        emit SP1VerifierUpdated(newVerifier);
    }

    function setDormancyProgramIdV2(bytes32 newProgramId) external onlyOwner {
        if (newProgramId == bytes32(0)) revert SP1DormancyVerifierV2_InvalidProgramId();
        dormancyProgramIdV2 = newProgramId;
        emit DormancyProgramIdV2Updated(newProgramId);
    }

    function setAuthorizedCaller(address caller, bool allowed) external onlyOwner {
        if (caller == address(0)) revert SP1DormancyVerifierV2_InvalidAddress();
        authorizedCallers[caller] = allowed;
        emit AuthorizedCallerSet(caller, allowed);
    }

    function setMinThresholdBlocks(bytes32 chainId, uint64 minBlocks) external onlyOwner {
        minThresholdBlocks[chainId] = minBlocks;
        emit MinThresholdBlocksSet(chainId, minBlocks);
    }

    function setCheckpointSigner(address newSigner) external onlyOwner {
        if (newSigner == address(0)) revert SP1DormancyVerifierV2_InvalidAddress();
        checkpointSigner = newSigner;
        emit CheckpointSignerUpdated(newSigner);
    }

    function setMaxCheckpointAge(uint64 newAge) external onlyOwner {
        if (newAge < MIN_CHECKPOINT_AGE || newAge > MAX_CHECKPOINT_AGE) {
            revert SP1DormancyVerifierV2_InvalidCheckpointAge();
        }
        maxCheckpointAge = newAge;
        emit MaxCheckpointAgeUpdated(newAge);
    }

    function setNonceLag(uint64 newLag) external onlyOwner {
        if (newLag > MAX_NONCE_LAG) revert SP1DormancyVerifierV2_InvalidNonceLag();
        nonceLag = newLag;
        emit NonceLagUpdated(newLag);
    }
}
