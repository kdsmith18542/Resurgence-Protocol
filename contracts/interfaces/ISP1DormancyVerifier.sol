// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title ISP1DormancyVerifier - Canonical dormancy-proof verifier interface (single declaration)
/// @notice Implemented by SP1DormancyVerifier; called by DormancyRewardController and RewardDistributor.
/// @dev Previously declared in DormancyRewardController.sol and (identically) in
///      RewardDistributor.sol — the duplicate caused forge Error 2333 on any file
///      importing both. Do NOT redeclare elsewhere; import this file instead.
interface ISP1DormancyVerifier {
    function verifyDormancyProof(
        bytes calldata proof,
        bytes calldata publicInputs,
        bytes32 chainId,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        address recipient
    ) external returns (bytes32);
}
