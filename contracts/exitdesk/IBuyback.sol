// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @notice Swaps an exact amount of one asset for RESURGE on a market.
/// @dev Approved by the timelock on the BuybackBurner. The burner never trusts the return value:
///      it checks its own balances before and after. `assetIn` is address(0) for native ETH, sent
///      as msg.value; for an ERC-20 the adapter pulls exactly `amountIn` from the caller.
interface IBuybackSwapAdapter {
    function swapExactIn(address assetIn, uint256 amountIn, uint256 minOut, address recipient)
        external
        payable
        returns (uint256 amountOut);
}

/// @notice Manipulation-resistant estimate of how much RESURGE `amountIn` of `asset` is worth.
/// @dev Approved by the timelock on the BuybackBurner. It must NOT read the pool's current spot
///      price, which one transaction can move. A Uniswap v3 time-weighted average over at least
///      30 minutes, with a minimum-liquidity check, is the intended source. It must revert rather
///      than return a price it can't vouch for (too little history or liquidity).
///      Returns RESURGE in wei, before pool fees and price impact.
interface IBuybackPriceSource {
    function quoteResurgeOut(address asset, uint256 amountIn) external view returns (uint256 resurgeOut);
}
