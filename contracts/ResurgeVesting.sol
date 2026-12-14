// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/finance/VestingWalletCliff.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/governance/utils/IVotes.sol";

/// @title ResurgeVesting - non-revocable vesting for the bootstrap premint
/// @notice Holds the 990,000 RESURGE premint for the DAO treasury. Tokens vest linearly over
///         four years after a one-year cliff; the beneficiary is the owner (the timelock after
///         setup), and anyone may call `release(token)` to send the vested portion to it.
/// @dev Built on OpenZeppelin's audited `VestingWalletCliff`. The owner can delegate the
///      contract's ERC20Votes balance, so the locked premint can vote without leaving custody.
contract ResurgeVesting is VestingWalletCliff {
    /// @notice The RESURGE token held by this vesting contract.
    IERC20 public immutable token;

    /// @param beneficiary      Treasury/timelock that receives vested tokens (initial owner).
    /// @param startTimestamp   Unix timestamp when vesting starts.
    /// @param durationSeconds  Total vesting duration in seconds (four years).
    /// @param cliffSeconds     Cliff after `startTimestamp` before anything vests (one year).
    /// @param token_           RESURGE token address.
    constructor(
        address beneficiary,
        uint64 startTimestamp,
        uint64 durationSeconds,
        uint64 cliffSeconds,
        address token_
    )
        VestingWallet(beneficiary, startTimestamp, durationSeconds)
        VestingWalletCliff(cliffSeconds)
    {
        require(token_ != address(0), "ResurgeVesting: token required");
        token = IERC20(token_);
    }

    /// @notice Delegates the vesting contract's voting power.
    /// @dev Callable only by the owner, so after setup only the timelock can change it.
    /// @param delegatee Address that will hold the vesting contract's votes.
    function delegate(address delegatee) external onlyOwner {
        IVotes(address(token)).delegate(delegatee);
    }
}
