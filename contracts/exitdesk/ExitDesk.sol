// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "../utils/ReentrancyGuardUpgradeable.sol";
import {IDeadTokenRegistry, ISanctionsList} from "./IExitDeskTypes.sol";

error ExitDesk_ZeroAddress();
error ExitDesk_BadLength();
error ExitDesk_TooManyItems();
error ExitDesk_DuplicateToken();
error ExitDesk_TokenNotEligible(address token);
error ExitDesk_ZeroAmount();
error ExitDesk_AmountMismatch(address token, uint256 sent, uint256 received);
error ExitDesk_DailyCapReached(address token);
error ExitDesk_FeeAssetNotAccepted(address asset);
error ExitDesk_WrongEthValue(uint256 expected, uint256 sent);
error ExitDesk_FeeNotReceived(uint256 expected, uint256 received);
error ExitDesk_FloatTooLow(uint256 needed, uint256 available);
error ExitDesk_SellerSanctioned();
error ExitDesk_AboveHardCap();
error ExitDesk_BadSplit();
error ExitDesk_EthTransferFailed();
error ExitDesk_FeeCapLocked();
error ExitDesk_ForbiddenAsset();

/// @title ExitDesk - one-way desk that buys allow-listed dead tokens for a fixed tiny price
/// @notice A holder sells the whole lot of one or more allow-listed tokens in one transaction.
///         For each token the desk pulls the tokens straight into the DeskVault, checks the vault
///         received exactly the amount sent, pays a fixed price per lot from its float, and charges
///         a flat fee (first token, then a lower fee for each extra token). One Sale event per
///         token is the on-chain sale record.
///
///         Fees: when the fee is paid in the price token, the part that covers the sale price goes
///         back into the float, so the desk keeps paying sellers without top-ups. What is left is
///         split between the treasury and buy-and-burn (forwarded to the BuybackBurner, which buys
///         RESURGE on the market and burns it). Stakers get no share of fees.
/// @dev No minting anywhere: this contract holds no role on ResurgeToken or RewardDistributor
///      and never calls them. No price feed: the price per lot is fixed by governance under a
///      hard cap set at initialization. UUPS upgradeable through the timelock.
contract ExitDesk is
    Initializable,
    AccessControlUpgradeable,
    PausableUpgradeable,
    ReentrancyGuardUpgradeable,
    UUPSUpgradeable
{
    using SafeERC20 for IERC20;

    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");
    bytes32 public constant EMERGENCY_PAUSER = keccak256("EMERGENCY_PAUSER");

    /// @notice address(0) stands for native ETH as a fee asset.
    address public constant ETH = address(0);

    uint256 public constant BPS = 10_000;
    /// @notice Hard cap on tokens per sale, to keep gas predictable.
    uint256 public constant HARD_MAX_ITEMS = 50;

    struct FeeConfig {
        bool enabled;
        uint128 firstTokenFee;
        uint128 extraTokenFee;
        /// @dev Set the first time the asset is configured; can only be lowered afterwards.
        uint128 maxFee;
    }

    IDeadTokenRegistry public registry;
    address public vault;
    /// @notice BuybackBurner that receives the buy-and-burn share of fees.
    address public buyback;
    address public treasury;

    /// @notice Asset the sale price is paid in (USDC on Arbitrum).
    IERC20 public priceToken;
    /// @notice Price paid for the whole lot of one token, in priceToken units.
    uint256 public pricePerLot;
    /// @notice Hard cap on pricePerLot, fixed at initialization.
    uint256 public maxPricePerLot;

    mapping(address => FeeConfig) public feeConfig;

    /// @notice Share of fees (after the float refill) that goes to buy-and-burn; the treasury gets the rest.
    uint256 public burnBps;

    uint256 public maxItemsPerSale;
    /// @notice Max lots bought per token per UTC day (the per-token daily budget for the price).
    uint256 public maxLotsPerTokenPerDay;
    /// @notice token => day index (timestamp / 1 days) => lots bought.
    mapping(address => mapping(uint256 => uint256)) public lotsSold;

    /// @notice Optional sanctions oracle; address(0) disables the check.
    ISanctionsList public sanctionsList;

    /// @notice Balances held by the desk, per asset, by purpose.
    mapping(address => uint256) public floatBalance;
    mapping(address => uint256) public burnOwed;
    mapping(address => uint256) public treasuryOwed;

    uint256 public nextSaleId;

    event Sale(
        uint256 indexed saleId,
        address indexed seller,
        address indexed token,
        uint256 amount,
        address priceToken,
        uint256 price,
        address feeAsset,
        uint256 fee
    );
    event FeeSplit(address indexed asset, uint256 toFloat, uint256 toTreasury, uint256 toBurn);
    event FloatFunded(address indexed from, uint256 amount);
    event FloatWithdrawn(address indexed asset, address indexed to, uint256 amount);
    event BurnShareForwarded(address indexed asset, uint256 amount);
    event TreasuryPaid(address indexed asset, uint256 amount);
    event PriceUpdated(uint256 pricePerLot);
    event FeeAssetConfigured(address indexed asset, bool enabled, uint256 firstTokenFee, uint256 extraTokenFee, uint256 maxFee);
    event FeeSplitUpdated(uint256 burnBps);
    event LimitsUpdated(uint256 maxItemsPerSale, uint256 maxLotsPerTokenPerDay);
    event TreasuryUpdated(address treasury);
    event BuybackUpdated(address buyback);
    event SanctionsListUpdated(address sanctionsList);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    struct InitParams {
        address timelock;
        address emergencyPauser;
        address registry;
        address vault;
        address buyback;
        address treasury;
        address priceToken;
        uint256 pricePerLot;
        uint256 maxPricePerLot;
        uint256 burnBps;
        uint256 maxItemsPerSale;
        uint256 maxLotsPerTokenPerDay;
    }

    /// @dev Fee assets are configured afterwards with configureFeeAsset. The deployer gets no role:
    ///      every role goes to the timelock (and the pause role also to emergencyPauser).
    function initialize(InitParams calldata p) external initializer {
        if (
            p.timelock == address(0) || p.emergencyPauser == address(0) || p.registry == address(0)
                || p.vault == address(0) || p.buyback == address(0) || p.treasury == address(0)
                || p.priceToken == address(0)
        ) revert ExitDesk_ZeroAddress();
        if (p.pricePerLot > p.maxPricePerLot) revert ExitDesk_AboveHardCap();

        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();

        _grantRole(DEFAULT_ADMIN_ROLE, p.timelock);
        _grantRole(TIMELOCK_ROLE, p.timelock);
        _grantRole(EMERGENCY_PAUSER, p.timelock);
        _grantRole(EMERGENCY_PAUSER, p.emergencyPauser);

        registry = IDeadTokenRegistry(p.registry);
        vault = p.vault;
        buyback = p.buyback;
        treasury = p.treasury;
        priceToken = IERC20(p.priceToken);
        maxPricePerLot = p.maxPricePerLot;
        pricePerLot = p.pricePerLot;
        _setFeeSplit(p.burnBps);
        _setLimits(p.maxItemsPerSale, p.maxLotsPerTokenPerDay);
    }

    // ── Views ─────────────────────────────────────────────────────────────

    /// @notice Fee for selling `count` tokens in one transaction, paid in `asset`.
    function quoteFee(address asset, uint256 count) public view returns (uint256) {
        FeeConfig memory c = feeConfig[asset];
        if (!c.enabled) revert ExitDesk_FeeAssetNotAccepted(asset);
        if (count == 0) return 0;
        return uint256(c.firstTokenFee) + uint256(c.extraTokenFee) * (count - 1);
    }

    /// @notice Sale price paid to the seller for `count` tokens.
    function quotePrice(uint256 count) external view returns (uint256) {
        return pricePerLot * count;
    }

    // ── Selling ───────────────────────────────────────────────────────────

    /// @notice Sells `amounts[i]` of each `tokens[i]` to the desk.
    /// @param feeAsset address(0) to pay the fee in ETH (send it as msg.value), or an accepted ERC-20
    ///        (approve the desk for the fee first). Each token must be approved for its amount.
    function sell(address[] calldata tokens, uint256[] calldata amounts, address feeAsset)
        external
        payable
        nonReentrant
        whenNotPaused
    {
        uint256 n = tokens.length;
        if (n == 0 || n != amounts.length) revert ExitDesk_BadLength();
        if (n > maxItemsPerSale) revert ExitDesk_TooManyItems();
        if (address(sanctionsList) != address(0) && sanctionsList.isSanctioned(msg.sender)) {
            revert ExitDesk_SellerSanctioned();
        }

        // ── Checks and effects ──
        uint256 fee = quoteFee(feeAsset, n);
        if (feeAsset == ETH) {
            if (msg.value != fee) revert ExitDesk_WrongEthValue(fee, msg.value);
        } else if (msg.value != 0) {
            revert ExitDesk_WrongEthValue(0, msg.value);
        }
        uint256 totalPrice = _reserveFloat(n);
        _splitFee(feeAsset, fee, totalPrice);
        _checkAndCount(tokens, amounts);

        // ── Interactions ──
        // Fee first, so nothing is paid out before the fee is in.
        if (feeAsset != ETH && fee > 0) _collectFee(feeAsset, fee);
        _moveTokensAndRecord(tokens, amounts, feeAsset);
        if (totalPrice > 0) priceToken.safeTransfer(msg.sender, totalPrice);
    }

    function _reserveFloat(uint256 n) internal returns (uint256 totalPrice) {
        totalPrice = pricePerLot * n;
        address pt = address(priceToken);
        uint256 available = floatBalance[pt];
        if (available < totalPrice) revert ExitDesk_FloatTooLow(totalPrice, available);
        floatBalance[pt] = available - totalPrice;
    }

    function _checkAndCount(address[] calldata tokens, uint256[] calldata amounts) internal {
        address pt = address(priceToken);
        uint256 day = block.timestamp / 1 days;
        for (uint256 i = 0; i < tokens.length; i++) {
            address token = tokens[i];
            if (amounts[i] == 0) revert ExitDesk_ZeroAmount();
            if (token == pt || feeConfig[token].maxFee != 0) revert ExitDesk_ForbiddenAsset();
            if (!registry.isEligible(token)) revert ExitDesk_TokenNotEligible(token);
            for (uint256 j = 0; j < i; j++) {
                if (tokens[j] == token) revert ExitDesk_DuplicateToken();
            }
            uint256 sold = lotsSold[token][day] + 1;
            if (sold > maxLotsPerTokenPerDay) revert ExitDesk_DailyCapReached(token);
            lotsSold[token][day] = sold;
        }
    }

    function _collectFee(address feeAsset, uint256 fee) internal {
        IERC20 fa = IERC20(feeAsset);
        uint256 beforeFee = fa.balanceOf(address(this));
        fa.safeTransferFrom(msg.sender, address(this), fee);
        uint256 gotFee = fa.balanceOf(address(this)) - beforeFee;
        if (gotFee != fee) revert ExitDesk_FeeNotReceived(fee, gotFee);
    }

    function _moveTokensAndRecord(address[] calldata tokens, uint256[] calldata amounts, address feeAsset) internal {
        uint256 firstId = nextSaleId;
        nextSaleId = firstId + tokens.length;
        FeeConfig memory c = feeConfig[feeAsset];
        for (uint256 i = 0; i < tokens.length; i++) {
            _pullToVault(tokens[i], amounts[i]);
            _recordSale(firstId + i, tokens[i], amounts[i], feeAsset, i == 0 ? c.firstTokenFee : c.extraTokenFee);
        }
    }

    function _recordSale(uint256 saleId, address token, uint256 amount, address feeAsset, uint256 itemFee) internal {
        emit Sale(saleId, msg.sender, token, amount, address(priceToken), pricePerLot, feeAsset, itemFee);
    }

    /// @dev Moves `amount` of `token` from the seller straight to the vault and checks the vault
    ///      received exactly that much (rejects transfer fees, rebasing quirks and lying tokens).
    function _pullToVault(address token, uint256 amount) internal {
        IERC20 t = IERC20(token);
        address v = vault;
        uint256 before = t.balanceOf(v);
        t.safeTransferFrom(msg.sender, v, amount);
        uint256 afterBal = t.balanceOf(v);
        uint256 received = afterBal > before ? afterBal - before : 0;
        if (received != amount) revert ExitDesk_AmountMismatch(token, amount, received);
    }

    /// @dev A fee paid in the price token first puts back what the sale paid out (`totalPrice`), so
    ///      the float stays level. The rest is split: `burnBps` to buy-and-burn, the remainder to the
    ///      treasury. A fee in another asset (ETH) can't refill the float and is split whole.
    function _splitFee(address asset, uint256 fee, uint256 totalPrice) internal {
        if (fee == 0) return;
        uint256 toFloat;
        if (asset == address(priceToken)) toFloat = fee < totalPrice ? fee : totalPrice;
        uint256 rest = fee - toFloat;
        uint256 toBurn = (rest * burnBps) / BPS;
        uint256 toTreasury = rest - toBurn;
        floatBalance[asset] += toFloat;
        burnOwed[asset] += toBurn;
        treasuryOwed[asset] += toTreasury;
        emit FeeSplit(asset, toFloat, toTreasury, toBurn);
    }

    // ── Moving collected fees (anyone can call) ───────────────────────────

    /// @notice Sends the buy-and-burn share of `asset` to the BuybackBurner, where it waits until
    ///         a buy is allowed (market, swap route and price source approved by the timelock).
    function forwardBurnShare(address asset) external nonReentrant {
        uint256 amount = burnOwed[asset];
        if (amount == 0) return;
        burnOwed[asset] = 0;
        _send(asset, buyback, amount);
        emit BurnShareForwarded(asset, amount);
    }

    /// @notice Sends the treasury's share of `asset` to the treasury address.
    function payTreasury(address asset) external nonReentrant {
        uint256 amount = treasuryOwed[asset];
        if (amount == 0) return;
        treasuryOwed[asset] = 0;
        _send(asset, treasury, amount);
        emit TreasuryPaid(asset, amount);
    }

    /// @notice Adds priceToken to the float that pays sale prices. Anyone may fund it.
    function fundFloat(uint256 amount) external nonReentrant {
        IERC20 pt = priceToken;
        uint256 before = pt.balanceOf(address(this));
        pt.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = pt.balanceOf(address(this)) - before;
        floatBalance[address(pt)] += received;
        emit FloatFunded(msg.sender, received);
    }

    // ── Governance (timelock) ─────────────────────────────────────────────

    function withdrawFloat(address asset, address to, uint256 amount)
        external
        onlyRole(TIMELOCK_ROLE)
        nonReentrant
    {
        if (to == address(0)) revert ExitDesk_ZeroAddress();
        uint256 available = floatBalance[asset];
        if (amount > available) revert ExitDesk_FloatTooLow(amount, available);
        floatBalance[asset] = available - amount;
        _send(asset, to, amount);
        emit FloatWithdrawn(asset, to, amount);
    }

    function setPricePerLot(uint256 newPrice) external onlyRole(TIMELOCK_ROLE) {
        if (newPrice > maxPricePerLot) revert ExitDesk_AboveHardCap();
        pricePerLot = newPrice;
        emit PriceUpdated(newPrice);
    }

    /// @notice Accepts `asset` as a fee asset, or changes its fees.
    /// @param maxFee Hard cap for this asset's per-token fees. Used only the first time the asset is
    ///        configured; afterwards pass 0 to keep the cap, or a lower value to lower it.
    function configureFeeAsset(address asset, bool enabled, uint128 firstTokenFee, uint128 extraTokenFee, uint128 maxFee)
        external
        onlyRole(TIMELOCK_ROLE)
    {
        FeeConfig storage c = feeConfig[asset];
        uint128 cap = c.maxFee;
        if (cap == 0) {
            if (maxFee == 0) revert ExitDesk_AboveHardCap();
            cap = maxFee;
        } else if (maxFee != 0) {
            if (maxFee > cap) revert ExitDesk_FeeCapLocked();
            cap = maxFee;
        }
        if (firstTokenFee > cap || extraTokenFee > cap) revert ExitDesk_AboveHardCap();
        c.maxFee = cap;
        c.enabled = enabled;
        c.firstTokenFee = firstTokenFee;
        c.extraTokenFee = extraTokenFee;
        emit FeeAssetConfigured(asset, enabled, firstTokenFee, extraTokenFee, cap);
    }

    /// @param _burnBps Share of fees (after the float refill) for buy-and-burn, out of 10,000.
    ///        The treasury gets the rest. Launch value: 5,000 (half and half).
    function setFeeSplit(uint256 _burnBps) external onlyRole(TIMELOCK_ROLE) {
        _setFeeSplit(_burnBps);
    }

    function setLimits(uint256 _maxItemsPerSale, uint256 _maxLotsPerTokenPerDay) external onlyRole(TIMELOCK_ROLE) {
        _setLimits(_maxItemsPerSale, _maxLotsPerTokenPerDay);
    }

    function setTreasury(address _treasury) external onlyRole(TIMELOCK_ROLE) {
        if (_treasury == address(0)) revert ExitDesk_ZeroAddress();
        treasury = _treasury;
        emit TreasuryUpdated(_treasury);
    }

    function setBuyback(address _buyback) external onlyRole(TIMELOCK_ROLE) {
        if (_buyback == address(0)) revert ExitDesk_ZeroAddress();
        buyback = _buyback;
        emit BuybackUpdated(_buyback);
    }

    /// @param _sanctionsList Oracle address, or address(0) to turn screening off.
    function setSanctionsList(address _sanctionsList) external onlyRole(TIMELOCK_ROLE) {
        sanctionsList = ISanctionsList(_sanctionsList);
        emit SanctionsListUpdated(_sanctionsList);
    }

    function pause() external onlyRole(EMERGENCY_PAUSER) {
        _pause();
    }

    function unpause() external onlyRole(TIMELOCK_ROLE) {
        _unpause();
    }

    // ── Internals ─────────────────────────────────────────────────────────

    function _setFeeSplit(uint256 _burnBps) internal {
        if (_burnBps > BPS) revert ExitDesk_BadSplit();
        burnBps = _burnBps;
        emit FeeSplitUpdated(_burnBps);
    }

    function _setLimits(uint256 _maxItemsPerSale, uint256 _maxLotsPerTokenPerDay) internal {
        if (_maxItemsPerSale == 0 || _maxItemsPerSale > HARD_MAX_ITEMS) revert ExitDesk_TooManyItems();
        maxItemsPerSale = _maxItemsPerSale;
        maxLotsPerTokenPerDay = _maxLotsPerTokenPerDay;
        emit LimitsUpdated(_maxItemsPerSale, _maxLotsPerTokenPerDay);
    }

    function _send(address asset, address to, uint256 amount) internal {
        if (asset == ETH) {
            (bool ok,) = payable(to).call{value: amount}("");
            if (!ok) revert ExitDesk_EthTransferFailed();
        } else {
            IERC20(asset).safeTransfer(to, amount);
        }
    }

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(address) internal override onlyRole(TIMELOCK_ROLE) {}

    uint256[30] private __gap;
}
