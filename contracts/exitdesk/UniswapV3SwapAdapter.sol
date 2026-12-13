// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IBuybackSwapAdapter} from "./IBuyback.sol";

/// @notice The part of Uniswap's SwapRouter02 (IV3SwapRouter) this adapter calls. SwapRouter02's
///         params have no deadline field, unlike the older SwapRouter.
interface IUniswapV3SwapRouter02 {
    struct ExactInputParams {
        bytes path;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    function exactInput(ExactInputParams calldata params) external payable returns (uint256 amountOut);
}

error SwapAdapter_ZeroAddress();
error SwapAdapter_BadLength();
error SwapAdapter_BadPath(address asset);
error SwapAdapter_NoPath(address asset);
error SwapAdapter_WrongEthValue(uint256 expected, uint256 sent);

/// @title UniswapV3SwapAdapter - fixed Uniswap v3 routes from USDC or ETH to RESURGE
/// @notice Used by the BuybackBurner once a RESURGE market exists. Every route is fixed at deploy
///         and checked to start at the asset (WETH for ETH) and end at RESURGE. There are no setters
///         and no owner: a different route means a new adapter, approved by the timelock.
/// @dev Holds no funds between calls. The minimum out is passed through to the router, and the
///      BuybackBurner checks its own balances again afterwards.
contract UniswapV3SwapAdapter is IBuybackSwapAdapter {
    using SafeERC20 for IERC20;

    address public constant ETH = address(0);
    /// @dev Uniswap v3 path encoding: token (20 bytes), then (fee (3 bytes), token (20 bytes)) per hop.
    uint256 private constant ADDR = 20;
    uint256 private constant HOP = 23;

    IUniswapV3SwapRouter02 public immutable router;
    address public immutable weth;
    address public immutable resurge;

    /// @notice Route for each input asset (address(0) for ETH).
    mapping(address => bytes) public pathFor;

    constructor(address _router, address _weth, address _resurge, address[] memory assets, bytes[] memory paths) {
        if (_router == address(0) || _weth == address(0) || _resurge == address(0)) revert SwapAdapter_ZeroAddress();
        if (assets.length == 0 || assets.length != paths.length) revert SwapAdapter_BadLength();
        router = IUniswapV3SwapRouter02(_router);
        weth = _weth;
        resurge = _resurge;
        for (uint256 i = 0; i < assets.length; i++) {
            address asset = assets[i];
            bytes memory path = paths[i];
            address first = asset == ETH ? _weth : asset;
            if (
                asset == _resurge || path.length < ADDR + HOP || (path.length - ADDR) % HOP != 0
                    || _addressAt(path, 0) != first || _addressAt(path, path.length - ADDR) != _resurge
                    || pathFor[asset].length != 0
            ) revert SwapAdapter_BadPath(asset);
            pathFor[asset] = path;
        }
    }

    /// @inheritdoc IBuybackSwapAdapter
    function swapExactIn(address assetIn, uint256 amountIn, uint256 minOut, address recipient)
        external
        payable
        returns (uint256 amountOut)
    {
        bytes memory path = pathFor[assetIn];
        if (path.length == 0) revert SwapAdapter_NoPath(assetIn);
        if (recipient == address(0)) revert SwapAdapter_ZeroAddress();

        if (assetIn == ETH) {
            // SwapRouter02 wraps msg.value into WETH when the path starts at WETH.
            if (msg.value != amountIn) revert SwapAdapter_WrongEthValue(amountIn, msg.value);
        } else {
            if (msg.value != 0) revert SwapAdapter_WrongEthValue(0, msg.value);
            IERC20(assetIn).safeTransferFrom(msg.sender, address(this), amountIn);
            IERC20(assetIn).forceApprove(address(router), amountIn);
        }

        amountOut = router.exactInput{value: msg.value}(
            IUniswapV3SwapRouter02.ExactInputParams({
                path: path,
                recipient: recipient,
                amountIn: amountIn,
                amountOutMinimum: minOut
            })
        );

        if (assetIn != ETH) IERC20(assetIn).forceApprove(address(router), 0);
    }

    function _addressAt(bytes memory b, uint256 start) private pure returns (address a) {
        assembly {
            a := shr(96, mload(add(add(b, 32), start)))
        }
    }
}
