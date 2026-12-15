// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Test-only Uniswap v3 pool exposing just what the TWAP price source reads.
///         The test writes the two cumulative observations directly.
contract MockUniswapV3Pool {
    address public immutable token0;
    address public immutable token1;

    int56 public tickCum0;
    int56 public tickCum1;
    uint160 public splCum0;
    uint160 public splCum1;
    /// @dev Oldest age `observe` can answer for, like a pool's recorded history.
    uint32 public history;

    constructor(address tokenA, address tokenB) {
        (token0, token1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
    }

    function setObservations(int56 _tickCum0, int56 _tickCum1, uint160 _splCum0, uint160 _splCum1, uint32 _history)
        external
    {
        tickCum0 = _tickCum0;
        tickCum1 = _tickCum1;
        splCum0 = _splCum0;
        splCum1 = _splCum1;
        history = _history;
    }

    /// @dev Answers only `[window, 0]`, which is all the price source asks for.
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s)
    {
        require(secondsAgos.length == 2 && secondsAgos[1] == 0, "mock: [window, 0] only");
        require(secondsAgos[0] <= history, "OLD");
        tickCumulatives = new int56[](2);
        secondsPerLiquidityCumulativeX128s = new uint160[](2);
        tickCumulatives[0] = tickCum0;
        tickCumulatives[1] = tickCum1;
        secondsPerLiquidityCumulativeX128s[0] = splCum0;
        secondsPerLiquidityCumulativeX128s[1] = splCum1;
    }
}

/// @notice Test-only Uniswap v3 factory: `getPool` in either token order.
contract MockUniswapV3Factory {
    mapping(address => mapping(address => mapping(uint24 => address))) public getPool;

    function setPool(address a, address b, uint24 fee, address pool) external {
        getPool[a][b][fee] = pool;
        getPool[b][a][fee] = pool;
    }
}
