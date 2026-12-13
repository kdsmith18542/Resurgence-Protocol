// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import {IDeadTokenRegistry} from "./IExitDeskTypes.sol";

error DeadTokenRegistry_ZeroAddress();
error DeadTokenRegistry_ForbiddenToken();
error DeadTokenRegistry_AlreadyListed();
error DeadTokenRegistry_NotListed();
error DeadTokenRegistry_MissingEvidence();

/// @title DeadTokenRegistry - allow-list of failed-project tokens the ExitDesk may buy
/// @notice Listing is slow and deliberate (TIMELOCK_ROLE, with a hash of the published evidence).
///         Stopping is fast: GUARDIAN_ROLE can pause or delist a token at once, because buying
///         less is always the safe direction. Un-pausing goes back through the timelock.
/// @dev UUPS upgradeable, same role pattern as the rest of the protocol. Holds no funds.
contract DeadTokenRegistry is Initializable, AccessControlUpgradeable, UUPSUpgradeable, IDeadTokenRegistry {
    /// @notice Governance timelock: lists tokens, unpauses, upgrades.
    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");
    /// @notice Fast-stop role: pauses or delists a token (for example the off-chain
    ///         monitor that delists a token whose price recovered above the floor).
    bytes32 public constant GUARDIAN_ROLE = keccak256("GUARDIAN_ROLE");

    struct Listing {
        bool listed;
        bool paused;
        uint64 listedAt;
        /// @dev SHA-256 (or keccak-256) hash of the published listing evidence bundle.
        bytes32 evidenceHash;
    }

    mapping(address => Listing) private _listings;
    /// @notice Tokens that can never be listed (RESURGE itself, the desk's price and fee assets).
    mapping(address => bool) public forbidden;

    event TokenListed(address indexed token, bytes32 evidenceHash);
    event TokenDelisted(address indexed token, bytes32 reasonHash);
    event TokenPaused(address indexed token, bool paused);
    event TokenForbidden(address indexed token);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @param _timelock       Governance timelock.
    /// @param _guardian       Fast-stop key (should be a multisig smart account). May equal the timelock.
    /// @param _forbiddenTokens Tokens that can never be listed (RESURGE, USDC, WETH, ...).
    function initialize(address _timelock, address _guardian, address[] calldata _forbiddenTokens)
        external
        initializer
    {
        if (_timelock == address(0) || _guardian == address(0)) revert DeadTokenRegistry_ZeroAddress();
        __AccessControl_init();

        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);
        _grantRole(GUARDIAN_ROLE, _guardian);
        _grantRole(GUARDIAN_ROLE, _timelock);

        for (uint256 i = 0; i < _forbiddenTokens.length; i++) {
            _forbid(_forbiddenTokens[i]);
        }
    }

    // ── Views ─────────────────────────────────────────────────────────────

    /// @inheritdoc IDeadTokenRegistry
    function isEligible(address token) external view returns (bool) {
        Listing storage l = _listings[token];
        return l.listed && !l.paused;
    }

    function getListing(address token) external view returns (Listing memory) {
        return _listings[token];
    }

    // ── Governance (timelock) ─────────────────────────────────────────────

    /// @notice Lists a token after the off-chain checks in the spec (180 days under the price
    ///         floor, no admin activity, plain ERC-20, not tied to a theft) were published.
    function listToken(address token, bytes32 evidenceHash) external onlyRole(TIMELOCK_ROLE) {
        if (token == address(0)) revert DeadTokenRegistry_ZeroAddress();
        if (forbidden[token]) revert DeadTokenRegistry_ForbiddenToken();
        if (evidenceHash == bytes32(0)) revert DeadTokenRegistry_MissingEvidence();
        if (_listings[token].listed) revert DeadTokenRegistry_AlreadyListed();
        _listings[token] = Listing({
            listed: true,
            paused: false,
            listedAt: uint64(block.timestamp),
            evidenceHash: evidenceHash
        });
        emit TokenListed(token, evidenceHash);
    }

    /// @notice Lifts a per-token pause. Only the timelock can turn buying back on.
    function unpauseToken(address token) external onlyRole(TIMELOCK_ROLE) {
        Listing storage l = _listings[token];
        if (!l.listed) revert DeadTokenRegistry_NotListed();
        l.paused = false;
        emit TokenPaused(token, false);
    }

    /// @notice Adds a token to the never-list set (and delists it if it was listed).
    function forbidToken(address token) external onlyRole(TIMELOCK_ROLE) {
        _forbid(token);
        if (_listings[token].listed) {
            delete _listings[token];
            emit TokenDelisted(token, bytes32(0));
        }
    }

    // ── Fast stop (guardian or timelock) ──────────────────────────────────

    /// @notice Stops buying one token at once (sanctions news, exploit, price recovery under review).
    function pauseToken(address token) external onlyRole(GUARDIAN_ROLE) {
        Listing storage l = _listings[token];
        if (!l.listed) revert DeadTokenRegistry_NotListed();
        l.paused = true;
        emit TokenPaused(token, true);
    }

    /// @notice Removes a token from the list, for example after its price stayed above the floor
    ///         for 7 days. Relisting needs a new timelock listing with fresh evidence.
    function delistToken(address token, bytes32 reasonHash) external onlyRole(GUARDIAN_ROLE) {
        if (!_listings[token].listed) revert DeadTokenRegistry_NotListed();
        delete _listings[token];
        emit TokenDelisted(token, reasonHash);
    }

    function _forbid(address token) internal {
        if (token == address(0)) revert DeadTokenRegistry_ZeroAddress();
        forbidden[token] = true;
        emit TokenForbidden(token);
    }

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(address) internal override onlyRole(TIMELOCK_ROLE) {}

    uint256[48] private __gap;
}
