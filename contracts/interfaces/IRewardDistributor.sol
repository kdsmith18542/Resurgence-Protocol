// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title IRewardDistributor - Canonical distributor interface (single declaration)
/// @notice Union of the distributor functions used across the protocol:
///         DeadCoinStakingPool needs mintAndDistribute + authorizedStakingPools;
///         DormancyRewardController needs mintAndDistribute + sp1DormancyVerifier.
///         RewardDistributor implements all three (mapping getters included), so this
///         union is ABI-safe wherever the old per-file copies were used.
/// @dev Previously declared separately in DeadCoinStakingPool.sol and
///      DormancyRewardController.sol with divergent members — a latent drift bug
///      (forge Error 2333 on any file importing both). Do NOT redeclare elsewhere.
interface IRewardDistributor {
    function mintAndDistribute(address _to, uint256 _amount) external returns (bool);
    function authorizedStakingPools(address pool) external view returns (bool);
    function sp1DormancyVerifier() external view returns (address);
}
