// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @notice Test-only price source: quote = amountIn * rate / 1e18, set per asset.
contract MockBuybackPriceSource {
    mapping(address => uint256) public rate;

    function setRate(address asset, uint256 r) external {
        rate[asset] = r;
    }

    function quoteResurgeOut(address asset, uint256 amountIn) external view returns (uint256) {
        uint256 r = rate[asset];
        require(r != 0, "no price");
        return (amountIn * r) / 1e18;
    }
}

/// @notice Test-only stand-in for Uniswap's SwapRouter02 `exactInput`. Pays out RESURGE it holds at a
///         set rate per input asset; pulls the input token named first in the path, or takes ETH.
contract MockSwapRouter02 {
    using SafeERC20 for IERC20;

    struct ExactInputParams {
        bytes path;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    address public immutable resurge;
    /// @dev First token of the path => RESURGE wei per input wei, times 1e18.
    mapping(address => uint256) public rate;
    bytes public lastPath;
    /// @dev Uniswap v3 factory, as SwapRouter02 exposes it; read by the TWAP price source.
    address public factory;

    constructor(address _resurge) {
        resurge = _resurge;
    }

    function setFactory(address _factory) external {
        factory = _factory;
    }

    function setRate(address tokenIn, uint256 r) external {
        rate[tokenIn] = r;
    }

    function exactInput(ExactInputParams calldata p) external payable returns (uint256 amountOut) {
        address tokenIn = address(bytes20(p.path[0:20]));
        if (msg.value == 0) {
            IERC20(tokenIn).safeTransferFrom(msg.sender, address(this), p.amountIn);
        } else {
            require(msg.value == p.amountIn, "value");
        }
        lastPath = p.path;
        amountOut = (p.amountIn * rate[tokenIn]) / 1e18;
        require(amountOut >= p.amountOutMinimum, "Too little received");
        IERC20(resurge).safeTransfer(p.recipient, amountOut);
    }
}

/// @notice Test-only adapter that misbehaves: ignores the minimum and pays a set share of what it
///         should, or tries to take more than it was given.
contract MockBadSwapAdapter {
    using SafeERC20 for IERC20;

    address public immutable resurge;
    uint256 public rate;
    uint256 public payBps = 10_000;
    uint256 public extraPull;

    constructor(address _resurge) {
        resurge = _resurge;
    }

    function setBehaviour(uint256 _rate, uint256 _payBps, uint256 _extraPull) external {
        rate = _rate;
        payBps = _payBps;
        extraPull = _extraPull;
    }

    function swapExactIn(address assetIn, uint256 amountIn, uint256, address recipient)
        external
        payable
        returns (uint256 amountOut)
    {
        if (assetIn != address(0)) IERC20(assetIn).safeTransferFrom(msg.sender, address(this), amountIn + extraPull);
        amountOut = (amountIn * rate) / 1e18;
        IERC20(resurge).safeTransfer(recipient, (amountOut * payBps) / 10_000);
        // Claims the full amount, whatever it paid.
    }
}
