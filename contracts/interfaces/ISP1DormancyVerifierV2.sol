// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Claim fields proven by the v2 dormancy guest. ABI-encoded as a tuple.
struct ZkClaimV2 {
    bytes32 sourceChainId;
    string walletAddress;
    uint64 dormantSince;
    uint64 current;
    uint64 threshold;
    address recipient;
    uint64 lastActivity;
    uint64 firstSeen;
}

/// @notice BaaLS/ChronoNode-signed checkpoint anchoring the v2 activity index.
/// @dev EIP-712 typed data signed by the checkpoint signer (EOA or EIP-1271 contract).
///      See docs/zk-plan-v2.md §2.
struct ZkCheckpoint {
    bytes32 sourceChainId;
    uint64 tipHeight;
    bytes32 tipHash;
    uint64 indexedFromHeight;
    uint64 indexedHeight;
    bytes32 activityRoot;
    uint64 checkpointTime;
    uint64 nonce;
}

/// @title ISP1DormancyVerifierV2 - Checkpoint-anchored dormancy bounty verifier (v2)
/// @notice Implemented by SP1DormancyVerifierV2; called only by the authorized
///         DormancyRewardController. Do not overload the v1 interface.
interface ISP1DormancyVerifierV2 {
    function verifyDormancyProofV2(
        bytes calldata proof,
        bytes calldata publicInputs,
        ZkClaimV2 calldata claim,
        ZkCheckpoint calldata checkpoint,
        bytes calldata checkpointSignature
    ) external returns (bytes32 proofHash);
}
