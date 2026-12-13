// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "../utils/ReentrancyGuardUpgradeable.sol";
import {IBuybackSwapAdapter, IBuybackPriceSource} from "./IBuyback.sol";

/// @notice The one RESURGE function the burner uses (ERC20Burnable on ResurgeToken).
interface IResurgeBurnable is IERC20 {
    function burn(uint256 value) external;
}

error Buyback_ZeroAddress();
error Buyback_NotReady();
error Buyback_AssetNotEnabled(address asset);
error Buyback_TooSoon(uint256 nextBuyAt);
error Buyback_NothingToBuy();
error Buyback_BadQuote();
error Buyback_SlippageTooHigh();
error Buyback_ForbiddenAsset();
error Buyback_OverSpent(uint256 allowed, uint256 spent);
error Buyback_TooLittleOut(uint256 minOut, uint256 received);
error Buyback_EthTransferFailed();
error Buyback_AmountTooHigh(uint256 requested, uint256 available);

/// @title BuybackBurner - buys RESURGE with the exit desk's burn share of fees and burns it
/// @notice The ExitDesk forwards half of its fees (USDC or ETH) here. Anyone may call
///         `buyAndBurn(asset)`, but each call is held to limits the timelock set:
///         - a swap route (adapter) and a price source the timelock approved,
///         - at most `maxAmountPerBuy` of the asset per call, and at most one call per `minInterval`,
///           so buys are small and spread out,
///         - a minimum RESURGE out of the price source's estimate minus `maxSlippageBps`
///           (never more than 5%), and never less than the timelock's floor price, if set.
///         Everything bought is burned in the same transaction. Until a RESURGE market exists and the
///         timelock approves a route and a price source, the fees simply wait here.
/// @dev Never mints: holds no role on ResurgeToken or RewardDistributor. The only way funds leave
///      other than a buy is `returnToTreasury` through the timelock, and RESURGE can only be burned.
///      UUPS upgradeable through the timelock.
contract BuybackBurner is
    Initializable,
    AccessControlUpgradeable,
    PausableUpgradeable,
    ReentrancyGuardUpgradeable,
    UUPSUpgradeable
{
    using SafeERC20 for IERC20;

    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");
    bytes32 public constant EMERGENCY_PAUSER = keccak256("EMERGENCY_PAUSER");

    /// @notice address(0) stands for native ETH.
    address public constant ETH = address(0);
    uint256 public constant BPS = 10_000;
    /// @notice Hard cap on the slippage governance can allow below the price source's estimate.
    uint256 public constant MAX_SLIPPAGE_BPS = 500;
    /// @notice Scale of `minResurgePerUnit`.
    uint256 public constant FLOOR_SCALE = 1e18;

    struct AssetConfig {
        bool enabled;
        /// @dev Most of the asset spent in one call.
        uint128 maxAmountPerBuy;
        /// @dev Seconds that must pass between two buys with this asset.
        uint64 minInterval;
        /// @dev Allowed shortfall below the price source's estimate (covers pool fees and price impact).
        uint16 maxSlippageBps;
        /// @dev Optional worst price: RESURGE wei per asset wei, times 1e18. 0 turns it off.
        uint256 minResurgePerUnit;
    }

    IResurgeBurnable public resurge;
    /// @notice Treasury that `returnToTreasury` pays. Set by the timelock.
    address public treasury;
    IBuybackSwapAdapter public swapAdapter;
    IBuybackPriceSource public priceSource;

    mapping(address => AssetConfig) public assetConfig;
    mapping(address => uint256) public lastBuyAt;

    /// @notice Running totals, for dashboards.
    mapping(address => uint256) public totalSpent;
    uint256 public totalBurned;

    event BoughtAndBurned(
        address indexed caller, address indexed asset, uint256 spent, uint256 minOut, uint256 bought, uint256 burned
    );
    event HeldResurgeBurned(address indexed caller, uint256 amount);
    event AssetConfigured(
        address indexed asset,
        bool enabled,
        uint256 maxAmountPerBuy,
        uint256 minInterval,
        uint256 maxSlippageBps,
        uint256 minResurgePerUnit
    );
    event SwapAdapterUpdated(address adapter);
    event PriceSourceUpdated(address source);
    event TreasuryUpdated(address treasury);
    event ReturnedToTreasury(address indexed asset, uint256 amount);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @dev The deployer gets no role. Adapter and price source start unset, so nothing can be
    ///      bought until the timelock approves both.
    function initialize(address _timelock, address _emergencyPauser, address _resurge, address _treasury)
        external
        initializer
    {
        if (_timelock == address(0) || _emergencyPauser == address(0) || _resurge == address(0) || _treasury == address(0))
        {
            revert Buyback_ZeroAddress();
        }
        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();

        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);
        _grantRole(EMERGENCY_PAUSER, _timelock);
        _grantRole(EMERGENCY_PAUSER, _emergencyPauser);

        resurge = IResurgeBurnable(_resurge);
        treasury = _treasury;
    }

    /// @notice Accepts ETH (the exit desk's burn share, or anyone's donation to the burn).
    receive() external payable {}

    // ── Views ─────────────────────────────────────────────────────────────

    /// @notice Balance of `asset` waiting to be spent on buys.
    function pending(address asset) public view returns (uint256) {
        return asset == ETH ? address(this).balance : IERC20(asset).balanceOf(address(this));
    }

    /// @notice What the next `buyAndBurn(asset)` would spend and the least RESURGE it would accept.
    ///         Reverts with the reason if a buy isn't possible right now.
    function previewBuy(address asset) public view returns (uint256 amountIn, uint256 minOut) {
        if (address(swapAdapter) == address(0) || address(priceSource) == address(0)) revert Buyback_NotReady();
        AssetConfig memory c = assetConfig[asset];
        if (!c.enabled) revert Buyback_AssetNotEnabled(asset);
        uint256 last = lastBuyAt[asset];
        if (last != 0 && block.timestamp < last + c.minInterval) revert Buyback_TooSoon(last + c.minInterval);

        amountIn = pending(asset);
        if (amountIn > c.maxAmountPerBuy) amountIn = c.maxAmountPerBuy;
        if (amountIn == 0) revert Buyback_NothingToBuy();

        uint256 expected = priceSource.quoteResurgeOut(asset, amountIn);
        if (expected == 0) revert Buyback_BadQuote();
        minOut = (expected * (BPS - c.maxSlippageBps)) / BPS;
        if (c.minResurgePerUnit != 0) {
            uint256 floorOut = (amountIn * c.minResurgePerUnit) / FLOOR_SCALE;
            if (floorOut > minOut) minOut = floorOut;
        }
        if (minOut == 0) revert Buyback_BadQuote();
    }

    // ── Buying and burning (anyone can call) ──────────────────────────────

    /// @notice Spends up to `maxAmountPerBuy` of `asset` on RESURGE through the approved route,
    ///         checks at least the minimum came back, and burns all RESURGE this contract holds.
    function buyAndBurn(address asset) external nonReentrant whenNotPaused {
        (uint256 amountIn, uint256 minOut) = previewBuy(asset);
        lastBuyAt[asset] = block.timestamp;

        (uint256 spent, uint256 bought) = _swap(asset, amountIn, minOut);
        totalSpent[asset] += spent;

        uint256 toBurn = resurge.balanceOf(address(this));
        resurge.burn(toBurn);
        totalBurned += toBurn;
        emit BoughtAndBurned(msg.sender, asset, spent, minOut, bought, toBurn);
    }

    /// @dev Runs the swap through the approved adapter and checks balances, not the adapter's word:
    ///      no more than `amountIn` of the asset may leave, and at least `minOut` RESURGE must arrive.
    function _swap(address asset, uint256 amountIn, uint256 minOut) internal returns (uint256 spent, uint256 bought) {
        IBuybackSwapAdapter adapter = swapAdapter;
        uint256 resurgeBefore = resurge.balanceOf(address(this));
        uint256 assetBefore = pending(asset);

        if (asset == ETH) {
            adapter.swapExactIn{value: amountIn}(ETH, amountIn, minOut, address(this));
        } else {
            IERC20(asset).forceApprove(address(adapter), amountIn);
            adapter.swapExactIn(asset, amountIn, minOut, address(this));
            IERC20(asset).forceApprove(address(adapter), 0);
        }

        uint256 assetAfter = pending(asset);
        spent = assetBefore > assetAfter ? assetBefore - assetAfter : 0;
        if (spent > amountIn) revert Buyback_OverSpent(amountIn, spent);
        uint256 resurgeAfter = resurge.balanceOf(address(this));
        bought = resurgeAfter > resurgeBefore ? resurgeAfter - resurgeBefore : 0;
        if (bought < minOut) revert Buyback_TooLittleOut(minOut, bought);
    }

    /// @notice Burns any RESURGE this contract holds (for example, RESURGE someone sent to the burn).
    function burnHeld() external nonReentrant whenNotPaused {
        uint256 amount = resurge.balanceOf(address(this));
        if (amount == 0) return;
        resurge.burn(amount);
        totalBurned += amount;
        emit HeldResurgeBurned(msg.sender, amount);
    }

    // ── Governance (timelock) ─────────────────────────────────────────────

    /// @notice Sets the buy limits for one asset (USDC, ETH).
    function configureAsset(
        address asset,
        bool enabled,
        uint128 maxAmountPerBuy,
        uint64 minInterval,
        uint16 maxSlippageBps,
        uint256 minResurgePerUnit
    ) external onlyRole(TIMELOCK_ROLE) {
        if (asset == address(resurge)) revert Buyback_ForbiddenAsset();
        if (maxSlippageBps > MAX_SLIPPAGE_BPS) revert Buyback_SlippageTooHigh();
        assetConfig[asset] = AssetConfig({
            enabled: enabled,
            maxAmountPerBuy: maxAmountPerBuy,
            minInterval: minInterval,
            maxSlippageBps: maxSlippageBps,
            minResurgePerUnit: minResurgePerUnit
        });
        emit AssetConfigured(asset, enabled, maxAmountPerBuy, minInterval, maxSlippageBps, minResurgePerUnit);
    }

    /// @param _adapter Approved swap route, or address(0) to stop all buys.
    function setSwapAdapter(address _adapter) external onlyRole(TIMELOCK_ROLE) {
        swapAdapter = IBuybackSwapAdapter(_adapter);
        emit SwapAdapterUpdated(_adapter);
    }

    /// @param _source Approved price source, or address(0) to stop all buys.
    function setPriceSource(address _source) external onlyRole(TIMELOCK_ROLE) {
        priceSource = IBuybackPriceSource(_source);
        emit PriceSourceUpdated(_source);
    }

    function setTreasury(address _treasury) external onlyRole(TIMELOCK_ROLE) {
        if (_treasury == address(0)) revert Buyback_ZeroAddress();
        treasury = _treasury;
        emit TreasuryUpdated(_treasury);
    }

    /// @notice Sends waiting fees to the treasury, for example if governance ends the buyback.
    ///         RESURGE can never leave this way; it can only be burned.
    function returnToTreasury(address asset, uint256 amount) external onlyRole(TIMELOCK_ROLE) nonReentrant {
        if (asset == address(resurge)) revert Buyback_ForbiddenAsset();
        uint256 available = pending(asset);
        if (amount > available) revert Buyback_AmountTooHigh(amount, available);
        if (asset == ETH) {
            (bool ok,) = payable(treasury).call{value: amount}("");
            if (!ok) revert Buyback_EthTransferFailed();
        } else {
            IERC20(asset).safeTransfer(treasury, amount);
        }
        emit ReturnedToTreasury(asset, amount);
    }

    function pause() external onlyRole(EMERGENCY_PAUSER) {
        _pause();
    }

    function unpause() external onlyRole(TIMELOCK_ROLE) {
        _unpause();
    }

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(address) internal override onlyRole(TIMELOCK_ROLE) {}

    uint256[40] private __gap;
}
