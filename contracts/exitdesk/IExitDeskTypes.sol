// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Read-only view of the dead-token allow-list used by the ExitDesk.
interface IDeadTokenRegistry {
    /// @return True when `token` is listed and not paused, so the desk may buy it.
    function isEligible(address token) external view returns (bool);
}

/// @notice Historical stake lookups used to split fees between RESURGE stakers.
/// @dev Implemented by ResurgeStakingPool. Block numbers follow the pool's own clock (block.number).
interface IStakeHistory {
    function getPastUserStake(address account, uint256 blockNumber) external view returns (uint256);
    function getPastTotalStakedSupply(uint256 blockNumber) external view returns (uint256);
}

/// @notice Minimal sanctions oracle interface (same shape as the widely used on-chain sanctions list oracles).
interface ISanctionsList {
    function isSanctioned(address addr) external view returns (bool);
}
