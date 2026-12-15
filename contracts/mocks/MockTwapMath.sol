// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {TickMath} from "../exitdesk/lib/TickMath.sol";
import {FullMath} from "../exitdesk/lib/FullMath.sol";

/// @notice Test-only harness exposing the copied Uniswap maths.
contract MockTwapMath {
    error TickMath_InvalidTick(int24 tick);

    function getSqrtPriceAtTick(int24 tick) external pure returns (uint160) {
        return TickMath.getSqrtPriceAtTick(tick);
    }

    function mulDiv(uint256 a, uint256 b, uint256 d) external pure returns (uint256) {
        return FullMath.mulDiv(a, b, d);
    }
}
