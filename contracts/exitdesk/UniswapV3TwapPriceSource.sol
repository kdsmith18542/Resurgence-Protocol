// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {IBuybackPriceSource} from "./IBuyback.sol";
import {TickMath} from "./lib/TickMath.sol";
import {FullMath} from "./lib/FullMath.sol";

/// @notice The parts of UniswapV3SwapAdapter this source reads.
interface ITwapSourceAdapter {
    function router() external view returns (address);
    function pathFor(address asset) external view returns (bytes memory);
}

/// @notice SwapRouter02 exposes the Uniswap v3 factory it routes through.
interface ITwapSourceRouter {
    function factory() external view returns (address);
}

interface ITwapSourceFactory {
    function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address);
}

/// @notice The one Uniswap v3 pool function this source calls. Never `slot0` or `liquidity()`.
interface ITwapSourcePool {
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
}

error PriceSource_ZeroAddress();
error PriceSource_BadWindow(uint32 window);
error PriceSource_BadLength();
error PriceSource_NoRoute(address asset);
error PriceSource_DuplicateAsset(address asset);
error PriceSource_PoolMissing(address tokenA, address tokenB, uint24 fee);
error PriceSource_ZeroFloor(address pool);
error PriceSource_DuplicateFloor(address pool);
error PriceSource_MissingFloor(address pool);
error PriceSource_UnusedFloor(address pool);
error PriceSource_UnknownAsset(address asset);
error PriceSource_ZeroAmount();
error PriceSource_AmountTooLarge();
error PriceSource_NotEnoughHistory(address pool);
error PriceSource_LowLiquidity(address pool, uint256 have, uint256 need);
error PriceSource_BadTick(address pool);
error PriceSource_ZeroQuote();

/// @title UniswapV3TwapPriceSource - the buyback's price, from Uniswap v3 time-weighted averages
/// @notice Estimates how much RESURGE `amountIn` of USDC or ETH is worth, for BuybackBurner's
///         minimum out. It prices **the same pools the swap adapter trades through**: each asset's
///         route is read from the adapter at deploy and every hop's pool is looked up in the
///         Uniswap v3 factory, so a look-alike pool cannot be substituted.
///         For each hop it uses the pool's own recorded history (`observe`) over `twapWindow`
///         (at least 30 minutes): the mean tick for the price, and the harmonic-mean liquidity
///         for a floor set at deploy. It never reads the current price or current liquidity,
///         which one transaction can move.
///         It reverts rather than answer when a pool has too little history or liquidity, or the
///         answer rounds to zero. The result is before pool fees and price impact; the burner's
///         slippage allowance covers those.
/// @dev No owner, no setters, not upgradeable. A different route, window or floor means a new
///      deployment that the timelock approves with `BuybackBurner.setPriceSource`.
contract UniswapV3TwapPriceSource is IBuybackPriceSource {
    uint32 public constant MIN_TWAP_WINDOW = 30 minutes;
    uint32 public constant MAX_TWAP_WINDOW = 24 hours;

    /// @dev Uniswap v3 path encoding: token (20 bytes), then (fee (3 bytes), token (20 bytes)) per hop.
    uint256 private constant ADDR = 20;
    uint256 private constant HOP = 23;

    struct Hop {
        address pool;
        address tokenIn;
        address tokenOut;
    }

    address public immutable adapter;
    address public immutable factory;
    uint32 public immutable twapWindow;

    /// @notice Least harmonic-mean liquidity each route pool must have had over the window.
    mapping(address => uint128) public minLiquidity;

    mapping(address => Hop[]) private _routes;
    mapping(address => bool) private _isRoutePool;

    /// @param _adapter      The UniswapV3SwapAdapter the burner trades through.
    /// @param assets        Assets to price (address(0) for ETH); each must have a route in the adapter.
    /// @param _twapWindow   Averaging window in seconds, 30 minutes to 24 hours.
    /// @param pools         Every pool on every route, once each ...
    /// @param floors        ... with its liquidity floor (in that pool's liquidity units, > 0).
    constructor(
        address _adapter,
        address[] memory assets,
        uint32 _twapWindow,
        address[] memory pools,
        uint128[] memory floors
    ) {
        if (_adapter == address(0)) revert PriceSource_ZeroAddress();
        if (_twapWindow < MIN_TWAP_WINDOW || _twapWindow > MAX_TWAP_WINDOW) revert PriceSource_BadWindow(_twapWindow);
        if (assets.length == 0 || pools.length != floors.length) revert PriceSource_BadLength();

        address _factory = ITwapSourceRouter(ITwapSourceAdapter(_adapter).router()).factory();
        if (_factory == address(0)) revert PriceSource_ZeroAddress();
        adapter = _adapter;
        factory = _factory;
        twapWindow = _twapWindow;

        for (uint256 i = 0; i < pools.length; i++) {
            if (pools[i] == address(0)) revert PriceSource_ZeroAddress();
            if (floors[i] == 0) revert PriceSource_ZeroFloor(pools[i]);
            if (minLiquidity[pools[i]] != 0) revert PriceSource_DuplicateFloor(pools[i]);
            minLiquidity[pools[i]] = floors[i];
        }

        for (uint256 i = 0; i < assets.length; i++) {
            address asset = assets[i];
            if (_routes[asset].length != 0) revert PriceSource_DuplicateAsset(asset);
            bytes memory path = ITwapSourceAdapter(_adapter).pathFor(asset);
            // The adapter already checked the shape (starts at the asset, ends at RESURGE).
            if (path.length < ADDR + HOP) revert PriceSource_NoRoute(asset);
            uint256 hops = (path.length - ADDR) / HOP;
            for (uint256 k = 0; k < hops; k++) {
                address a = _addressAt(path, k * HOP);
                uint24 fee = _feeAt(path, k * HOP + ADDR);
                address b = _addressAt(path, (k + 1) * HOP);
                address pool = ITwapSourceFactory(_factory).getPool(a, b, fee);
                if (pool == address(0)) revert PriceSource_PoolMissing(a, b, fee);
                if (minLiquidity[pool] == 0) revert PriceSource_MissingFloor(pool);
                _isRoutePool[pool] = true;
                _routes[asset].push(Hop({pool: pool, tokenIn: a, tokenOut: b}));
            }
        }

        for (uint256 i = 0; i < pools.length; i++) {
            if (!_isRoutePool[pools[i]]) revert PriceSource_UnusedFloor(pools[i]);
        }
    }

    // ── Views ─────────────────────────────────────────────────────────────

    function routeLength(address asset) external view returns (uint256) {
        return _routes[asset].length;
    }

    function routeHop(address asset, uint256 i) external view returns (address pool, address tokenIn, address tokenOut) {
        Hop memory h = _routes[asset][i];
        return (h.pool, h.tokenIn, h.tokenOut);
    }

    /// @inheritdoc IBuybackPriceSource
    function quoteResurgeOut(address asset, uint256 amountIn) external view returns (uint256 resurgeOut) {
        Hop[] storage route = _routes[asset];
        uint256 n = route.length;
        if (n == 0) revert PriceSource_UnknownAsset(asset);
        if (amountIn == 0) revert PriceSource_ZeroAmount();

        uint256 amount = amountIn;
        for (uint256 k = 0; k < n; k++) {
            Hop memory h = route[k];
            if (amount > type(uint128).max) revert PriceSource_AmountTooLarge();
            int24 tick = _consult(h.pool);
            amount = _quoteAtTick(tick, amount, h.tokenIn < h.tokenOut);
        }
        if (amount == 0) revert PriceSource_ZeroQuote();
        return amount;
    }

    // ── Internals ─────────────────────────────────────────────────────────

    /// @dev Mean tick over the window, after checking history and harmonic-mean liquidity.
    function _consult(address pool) internal view returns (int24) {
        uint32 w = twapWindow;
        uint32[] memory ago = new uint32[](2);
        ago[0] = w;
        ago[1] = 0;

        int56[] memory tc;
        uint160[] memory spl;
        try ITwapSourcePool(pool).observe(ago) returns (int56[] memory t, uint160[] memory s) {
            tc = t;
            spl = s;
        } catch {
            revert PriceSource_NotEnoughHistory(pool);
        }

        // Harmonic-mean liquidity: window / Σ(dt / L), with the sum kept by the pool in Q128.
        // The accumulator may wrap, so the difference is taken modulo 2^160.
        uint160 dl;
        unchecked {
            dl = spl[1] - spl[0];
        }
        uint256 floor = minLiquidity[pool];
        if (dl == 0) revert PriceSource_LowLiquidity(pool, 0, floor);
        uint256 liquidity = (uint256(w) << 128) / dl;
        if (liquidity < floor) revert PriceSource_LowLiquidity(pool, liquidity, floor);

        // Mean tick, rounded toward negative infinity.
        int56 delta = tc[1] - tc[0];
        int56 mean = delta / int56(uint56(w));
        if (delta < 0 && delta % int56(uint56(w)) != 0) mean--;
        if (mean < TickMath.MIN_TICK || mean > TickMath.MAX_TICK) revert PriceSource_BadTick(pool);
        return int24(mean);
    }

    /// @dev `amount` of the input token converted at `tick`. The price at a tick is token1 per
    ///      token0 = 1.0001^tick = (sqrtPriceX96 / 2^96)^2. Squares in 512-bit maths, splitting at
    ///      uint128 so the square never overflows.
    function _quoteAtTick(int24 tick, uint256 amount, bool zeroForOne) internal pure returns (uint256) {
        uint256 sqrtP = TickMath.getSqrtPriceAtTick(tick);
        if (sqrtP <= type(uint128).max) {
            uint256 ratioX192 = sqrtP * sqrtP;
            return zeroForOne ? FullMath.mulDiv(ratioX192, amount, 1 << 192) : FullMath.mulDiv(1 << 192, amount, ratioX192);
        }
        uint256 ratioX128 = FullMath.mulDiv(sqrtP, sqrtP, 1 << 64);
        return zeroForOne ? FullMath.mulDiv(ratioX128, amount, 1 << 128) : FullMath.mulDiv(1 << 128, amount, ratioX128);
    }

    function _addressAt(bytes memory b, uint256 start) private pure returns (address a) {
        assembly {
            a := shr(96, mload(add(add(b, 32), start)))
        }
    }

    function _feeAt(bytes memory b, uint256 start) private pure returns (uint24 f) {
        assembly {
            f := shr(232, mload(add(add(b, 32), start)))
        }
    }
}
