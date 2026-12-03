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
    
    /// @notice Custom errors
    error SP1DormancyVerifier_InvalidProof();
    error SP1DormancyVerifier_InvalidProgramId();
    error SP1DormancyVerifier_ProofAlreadyVerified();
    error SP1DormancyVerifier_VerifierNotSet();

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

    /// @notice Verifies an SP1 Groth16 dormancy proof
    /// @param proof Hex-encoded SP1 Groth16 proof bytes
    /// @param publicInputs Hex-encoded public inputs from the proof (commitments)
    /// @param chainId The blockchain chain ID (e.g., "bitcoin", "dogecoin")
    /// @param walletAddress The watched address that is claimed dormant
    /// @param dormantSinceBlock The block height when dormancy window started
    /// @param currentBlock The current block height
    /// @param thresholdBlocks The minimum dormancy window required
    /// @return proofHash The keccak256 hash of the proof for tracking
    function verifyDormancyProof(
        bytes calldata proof,
        bytes calldata publicInputs,
        bytes32 chainId,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks
    ) external returns (bytes32 proofHash) {
        if (address(sp1Verifier) == address(0)) revert SP1DormancyVerifier_VerifierNotSet();

        // Call Succinct SP1 on-chain verifier — reverts if proof is invalid
        try sp1Verifier.verifyProof(dormancyProgramId, publicInputs, proof) {} catch {
            revert SP1DormancyVerifier_InvalidProof();
        }
        
        // Compute proof hash for deduplication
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
        
        emit DormancyProofVerified(
            proofHash,
            chainId,
            walletAddress,
            dormantSinceBlock,
            currentBlock,
            thresholdBlocks
        );
        
        return proofHash;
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

    /// @notice Updates the dormancy program ID
    /// @dev Only callable by owner (timelock post-setup); emits DormancyProgramIdUpdated
    /// @param newProgramId The new program ID (hash of compiled ELF)
    function setDormancyProgramId(bytes32 newProgramId) external onlyOwner {
        require(newProgramId != bytes32(0), "SP1DormancyVerifier_InvalidProgramId");
        dormancyProgramId = newProgramId;
        emit DormancyProgramIdUpdated(newProgramId);
    }
}
