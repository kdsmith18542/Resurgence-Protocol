// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./DormancyRewardController.sol";
import { Ownable2Step, Ownable } from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title ISP1Verifier - Interface matching Succinct Labs SP1 Groth16 on-chain verifier
/// @notice Reverts on invalid proof; no return value. Parameter order: (programVKey, publicValues, proofBytes)
interface ISP1Verifier {
    /// @notice Verifies an SP1 Groth16 proof; reverts if invalid
    /// @param programVKey The verification key (SHA256 of compiled ELF program)
    /// @param publicValues The public inputs committed by the guest program
    /// @param proofBytes The Groth16 proof bytes
    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external view;
}

/// @title SP1DormancyVerifier - Verifies SP1 Groth16 dormancy proofs
/// @notice Implements SP1 proof verification for non-EVM dormancy oracle
/// @dev Deployed on Arbitrum Sepolia testnet and mainnet for Resurgence Protocol.
///      Access control: OpenZeppelin {Ownable2Step}. The deployer is the initial
///      owner ONLY for setup — ownership MUST be transferred to the
///      ResurgenceTimelockController (via transferOwnership + acceptOwnership by
///      the timelock through governance) immediately after deployment, so that
///      setSP1Verifier / setDormancyProgramId become timelock-gated. Direct EOA
///      ownership must never persist past setup; it would let a single key swap
///      the verifier or program ID and forge dormancy attestations.
///      Every program-ID / verifier rotation emits DormancyProgramIdUpdated /
///      SP1VerifierUpdated for off-chain monitoring.
contract SP1DormancyVerifier is ISP1DormancyVerifier, Ownable2Step {
    /// @notice Reference to the SP1 Groth16 verifier contract
    ISP1Verifier public sp1Verifier;
    
    /// @notice Program ID for the dormancy calculation guest program
    /// @dev This is the hash of the compiled SP1 ELF program (chrononode-zkvm-program)
    bytes32 public dormancyProgramId;
    
    /// @notice Cached list of verified proof hashes (prevents re-verification)
    mapping(bytes32 => bool) public verifiedProofs;

    /// @notice Contracts allowed to consume proofs (RewardDistributor, DormancyRewardController).
    /// @dev Restricting callers stops third parties from burning a wallet's one-time claim slot
    ///      by verifying a proof without minting.
    mapping(address => bool) public authorizedCallers;

    /// @notice Minimum dormancy window (in source-chain blocks) accepted per chain.
    /// @dev 0 means the chain is not enabled for zk dormancy claims.
    mapping(bytes32 => uint64) public minThresholdBlocks;

    /// @notice One-time claim marker per source wallet: keccak256(abi.encode(chainId, walletAddress)).
    /// @dev A dormant wallet can be rewarded once, no matter which block range a proof covers.
    mapping(bytes32 => bool) public claimedWallets;
    
    /// @notice Emitted when a dormancy proof is verified
    event DormancyProofVerified(
        bytes32 indexed proofHash,
        bytes32 indexed chainId,
        string indexed walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks
    );
    
    /// @notice Emitted when SP1 verifier is updated
    event SP1VerifierUpdated(address indexed newVerifier);
    
    /// @notice Emitted when dormancy program ID is updated
    event DormancyProgramIdUpdated(bytes32 indexed newProgramId);

    /// @notice Emitted when a caller is allowed or disallowed to consume proofs
    event AuthorizedCallerSet(address indexed caller, bool allowed);

    /// @notice Emitted when the minimum dormancy window for a chain changes
    event MinThresholdBlocksSet(bytes32 indexed chainId, uint64 minBlocks);
    
    /// @notice Custom errors
    error SP1DormancyVerifier_InvalidProof();
    error SP1DormancyVerifier_InvalidProgramId();
    error SP1DormancyVerifier_ProofAlreadyVerified();
    error SP1DormancyVerifier_VerifierNotSet();
    error SP1DormancyVerifier_UnauthorizedCaller();
    error SP1DormancyVerifier_PublicValuesMismatch();
    error SP1DormancyVerifier_ChainNotEnabled();
    error SP1DormancyVerifier_ThresholdTooLow();
    error SP1DormancyVerifier_InvalidBlockRange();
    error SP1DormancyVerifier_WalletAlreadyClaimed();
    error SP1DormancyVerifier_InvalidRecipient();

    /// @notice Initializes the SP1DormancyVerifier
    /// @param _sp1Verifier Address of the SP1 Groth16 verifier contract
    /// @param _dormancyProgramId Program ID for the dormancy guest program
    /// @dev initialOwner = msg.sender (deployer) for setup; transfer to the
    ///      timelock via Ownable2Step.transferOwnership + acceptOwnership
    ///      immediately after deployment (see contract NatSpec).
    constructor(address _sp1Verifier, bytes32 _dormancyProgramId) Ownable(msg.sender) {
        require(_sp1Verifier != address(0), "SP1DormancyVerifier_InvalidVerifier");
        sp1Verifier = ISP1Verifier(_sp1Verifier);
        dormancyProgramId = _dormancyProgramId;
    }

    /// @notice Public values the SP1 guest program must commit for a dormancy claim.
    /// @dev The guest program must commit exactly
    ///      abi.encode(chainId, walletAddress, dormantSinceBlock, currentBlock, thresholdBlocks, recipient)
    ///      so that every claim parameter, including the reward recipient, is covered by the proof.
    function expectedPublicValues(
        bytes32 chainId,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        address recipient
    ) public pure returns (bytes memory) {
        return abi.encode(chainId, walletAddress, dormantSinceBlock, currentBlock, thresholdBlocks, recipient);
    }

    /// @notice Verifies an SP1 Groth16 dormancy proof
    /// @dev Only callable by authorized contracts. The claim parameters must match the
    ///      proof's committed public values, the dormancy window must meet the chain's
    ///      minimum, and each source wallet can be claimed once.
    /// @param proof Hex-encoded SP1 Groth16 proof bytes
    /// @param publicInputs Public values committed by the guest program (see expectedPublicValues)
    /// @param chainId The blockchain chain ID (e.g., "bitcoin", "dogecoin")
    /// @param walletAddress The watched address that is claimed dormant
    /// @param dormantSinceBlock The block height when dormancy window started
    /// @param currentBlock The current block height
    /// @param thresholdBlocks The minimum dormancy window required
    /// @param recipient EVM address that will receive the reward; must be committed by the proof
    /// @return proofHash The keccak256 hash of the proof for tracking
    function verifyDormancyProof(
        bytes calldata proof,
        bytes calldata publicInputs,
        bytes32 chainId,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        address recipient
    ) external returns (bytes32 proofHash) {
        if (!authorizedCallers[msg.sender]) revert SP1DormancyVerifier_UnauthorizedCaller();
        if (address(sp1Verifier) == address(0)) revert SP1DormancyVerifier_VerifierNotSet();
        _checkClaim(publicInputs, chainId, walletAddress, dormantSinceBlock, currentBlock, thresholdBlocks, recipient);
        _verifySp1Proof(proof, publicInputs);
        proofHash = _recordProof(chainId, walletAddress, dormantSinceBlock, currentBlock, thresholdBlocks);
    }

    /// @dev Checks the claim parameters and binds them to the proof's committed public values.
    function _checkClaim(
        bytes calldata publicInputs,
        bytes32 chainId,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        address recipient
    ) internal view {
        if (recipient == address(0)) revert SP1DormancyVerifier_InvalidRecipient();

        uint64 minBlocks = minThresholdBlocks[chainId];
        if (minBlocks == 0) revert SP1DormancyVerifier_ChainNotEnabled();
        if (thresholdBlocks < minBlocks) revert SP1DormancyVerifier_ThresholdTooLow();
        if (uint256(currentBlock) < uint256(dormantSinceBlock) + uint256(thresholdBlocks)) {
            revert SP1DormancyVerifier_InvalidBlockRange();
        }

        // Bind every claim parameter to what the proof actually attests to.
        bytes32 expectedHash = keccak256(expectedPublicValues(
            chainId, walletAddress, dormantSinceBlock, currentBlock, thresholdBlocks, recipient
        ));
        if (keccak256(publicInputs) != expectedHash) revert SP1DormancyVerifier_PublicValuesMismatch();

        // One reward per source wallet, regardless of the block range proven.
        if (claimedWallets[keccak256(abi.encode(chainId, walletAddress))]) {
            revert SP1DormancyVerifier_WalletAlreadyClaimed();
        }
    }

    /// @dev Calls the Succinct SP1 on-chain verifier, which reverts if the proof is invalid.
    function _verifySp1Proof(bytes calldata proof, bytes calldata publicInputs) internal view {
        try sp1Verifier.verifyProof(dormancyProgramId, publicInputs, proof) {} catch {
            revert SP1DormancyVerifier_InvalidProof();
        }
    }

    /// @dev Marks the proof and the source wallet as used and emits DormancyProofVerified.
    function _recordProof(
        bytes32 chainId,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks
    ) internal returns (bytes32 proofHash) {
        proofHash = keccak256(abi.encodePacked(
            chainId,
            walletAddress,
            dormantSinceBlock,
            currentBlock,
            thresholdBlocks
        ));

        // Prevent re-verification of same proof
        if (verifiedProofs[proofHash]) revert SP1DormancyVerifier_ProofAlreadyVerified();
        verifiedProofs[proofHash] = true;
        claimedWallets[keccak256(abi.encode(chainId, walletAddress))] = true;

        emit DormancyProofVerified(
            proofHash,
            chainId,
            walletAddress,
            dormantSinceBlock,
            currentBlock,
            thresholdBlocks
        );
    }

    /// @notice Returns whether a source wallet has already been rewarded
    function isWalletClaimed(bytes32 chainId, string calldata walletAddress) external view returns (bool) {
        return claimedWallets[keccak256(abi.encode(chainId, walletAddress))];
    }

    /// @notice Checks if a dormancy proof has already been verified
    /// @param chainId The blockchain chain ID
    /// @param walletAddress The watched address
    /// @param dormantSinceBlock Block when dormancy started
    /// @param currentBlock Current block height
    /// @param thresholdBlocks Dormancy threshold
    /// @return True if the proof has been verified
    function isProofVerified(
        bytes32 chainId,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks
    ) external view returns (bool) {
        bytes32 proofHash = keccak256(abi.encodePacked(
            chainId,
            walletAddress,
            dormantSinceBlock,
            currentBlock,
            thresholdBlocks
        ));
        return verifiedProofs[proofHash];
    }

    /// @notice Updates the SP1 Groth16 verifier contract address
    /// @dev Only callable by owner (timelock post-setup); emits SP1VerifierUpdated
    /// @param newVerifier Address of the new SP1 verifier
    function setSP1Verifier(address newVerifier) external onlyOwner {
        require(newVerifier != address(0), "SP1DormancyVerifier_InvalidVerifier");
        sp1Verifier = ISP1Verifier(newVerifier);
        emit SP1VerifierUpdated(newVerifier);
    }

    /// @notice Allows or disallows a contract to consume proofs
    /// @dev Only callable by owner (timelock post-setup)
    function setAuthorizedCaller(address caller, bool allowed) external onlyOwner {
        require(caller != address(0), "SP1DormancyVerifier_InvalidCaller");
        authorizedCallers[caller] = allowed;
        emit AuthorizedCallerSet(caller, allowed);
    }

    /// @notice Sets the minimum dormancy window for a chain; 0 disables zk claims for that chain
    /// @dev Only callable by owner (timelock post-setup)
    function setMinThresholdBlocks(bytes32 chainId, uint64 minBlocks) external onlyOwner {
        minThresholdBlocks[chainId] = minBlocks;
        emit MinThresholdBlocksSet(chainId, minBlocks);
    }

    /// @notice Updates the dormancy program ID
    /// @dev Only callable by owner (timelock post-setup); emits DormancyProgramIdUpdated
    /// @param newProgramId The new program ID (hash of compiled ELF)
    function setDormancyProgramId(bytes32 newProgramId) external onlyOwner {
        require(newProgramId != bytes32(0), "SP1DormancyVerifier_InvalidProgramId");
        dormancyProgramId = newProgramId;
        emit DormancyProgramIdUpdated(newProgramId);
    }
}
