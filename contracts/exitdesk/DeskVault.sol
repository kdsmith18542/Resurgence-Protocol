// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "../utils/ReentrancyGuardUpgradeable.sol";

error DeskVault_ZeroAmount();
error DeskVault_MissingEvidence();
error DeskVault_BurnNotReceived();

/// @title DeskVault - holds the dead tokens the ExitDesk bought
/// @notice The ExitDesk sends bought tokens straight here from the seller. The vault has exactly
///         one way out in phase 1: a burn through the timelock, with a hash of the published
///         evidence that the token has no realistic way back. It accepts no ETH and has no
///         withdraw, sweep or approve function. Phase 2 (revival windows) would add a release
///         path through a timelock-approved upgrade.
contract DeskVault is Initializable, AccessControlUpgradeable, ReentrancyGuardUpgradeable, UUPSUpgradeable {
    using SafeERC20 for IERC20;

    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");

    /// @notice Burn destination. Many ERC-20s refuse transfers to address(0), so the common
    ///         dead address is used instead.
    address public constant BURN_ADDRESS = 0x000000000000000000000000000000000000dEaD;

    event Burned(address indexed token, uint256 amount, bytes32 evidenceHash);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(address _timelock) external initializer {
        require(_timelock != address(0), "Invalid timelock");
        __AccessControl_init();
        __ReentrancyGuard_init();
        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);
    }

    /// @notice Current holding of `token`.
    function holdings(address token) external view returns (uint256) {
        return IERC20(token).balanceOf(address(this));
    }

    /// @notice Burns part or all of the vault's holding of one token.
    /// @param evidenceHash Hash of the published reason (drained contract, unlimited owner mint,
    ///        all liquidity gone, ...). Required so every burn has a public record.
    function burn(address token, uint256 amount, bytes32 evidenceHash)
        external
        onlyRole(TIMELOCK_ROLE)
        nonReentrant
    {
        if (amount == 0) revert DeskVault_ZeroAmount();
        if (evidenceHash == bytes32(0)) revert DeskVault_MissingEvidence();
        uint256 before = IERC20(token).balanceOf(address(this));
        IERC20(token).safeTransfer(BURN_ADDRESS, amount);
        if (before - IERC20(token).balanceOf(address(this)) != amount) revert DeskVault_BurnNotReceived();
        emit Burned(token, amount, evidenceHash);
    }

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(address) internal override onlyRole(TIMELOCK_ROLE) {}

    uint256[49] private __gap;
}
