# Exit desk price source — design (2026-12-14)

## Why

`BuybackBurner` buys RESURGE with the burn half of exit desk fees, but it refuses to buy until the
timelock approves both a swap route and an `IBuybackPriceSource` (`BuybackBurner.previewBuy`). The
route exists (`UniswapV3SwapAdapter`); the price source does not. The burner sets the least
RESURGE it accepts at the price source's estimate minus `maxSlippageBps` (2% at launch), so the
price source is what protects each buy from a sandwiched or manipulated market. It can be written
and reviewed now; it only goes live once a RESURGE pool exists on Arbitrum.

## Goals

- Implement `IBuybackPriceSource.quoteResurgeOut(asset, amountIn)` for the two launch assets:
  USDC (route USDC → WETH → RESURGE) and native ETH (route WETH → RESURGE).
- Price from Uniswap v3 time-weighted averages of **the same pools the adapter trades through**,
  over a window of at least 30 minutes.
- Refuse (revert) rather than return a price it cannot vouch for: too little pool history, too
  little liquidity over the window, or a zero result.

## Non-goals

- Other venues (Camelot, Uniswap v4, Sushi/Pancake-specific code). Venue decided: Uniswap v3.
- Pool fees and price impact: the interface returns the price before both; the burner's slippage
  allowance covers them.
- Chainlink feeds or a sequencer-uptime check (see known issues).

## Anti-goals

- Reading the pool's current price (`slot0`) or current liquidity: one transaction can move both.
- Any owner, setter or upgrade path: changing the source must mean deploying a new one and having
  the timelock approve it, the same as the adapter.
- Pricing through a pool the adapter does not trade through.

## Approaches considered

1. **Fixed, ownerless contract (chosen).** Routes, window and liquidity floors are set at deploy;
   no setters. Matches `UniswapV3SwapAdapter`, smallest audit surface, and the timelock already
   controls which source the burner uses.
2. Upgradeable and timelock-configurable. Easier tuning, but more audit surface and redundant
   with the timelock's ability to swap the source.
3. Chainlink for USDC/ETH plus a TWAP only on WETH/RESURGE. Drops one TWAP leg but adds a second
   trust model and staleness logic; Arbitrum's USDC/WETH v3 pool is deep enough to average.

Venue: Uniswap v3 chosen by the owner over Camelot and others (2026-12-14), because the adapter
already exists and is in audit scope and v3's oracle is the best studied.

## Design

Contract `contracts/exitdesk/UniswapV3TwapPriceSource.sol`, implements `IBuybackPriceSource`.

**Constructor** `(address adapter, address[] assets, uint32 twapWindow, address[] pools, uint128[] minLiquidity)`:

- Reads `router`, `weth`, `resurge` from the adapter and the Uniswap v3 factory from
  `router.factory()`.
- For each supported asset (USDC, and ETH as `address(0)`) reads `adapter.pathFor(asset)`,
  decodes each hop (token, fee, token) and resolves the pool with `factory.getPool`. A hop whose
  pool does not exist reverts. So the source prices exactly the pools the adapter trades through,
  and a pool can't be swapped for an imitation.
- The asset list comes from the constructor too (`address[] assets`) so the source does not
  assume which assets the adapter has.
- `twapWindow` must be within 30 minutes and 24 hours.
- Every pool on every route must have a liquidity floor in `pools`/`minLiquidity` (> 0); extra
  floors for unused pools revert. Floors are per pool because liquidity units differ by pair.
  WETH/RESURGE is shared by both routes and has one floor.

**`quoteResurgeOut(asset, amountIn)`** (view):

- Unknown asset reverts. Zero amount reverts.
- For each hop: `pool.observe([twapWindow, 0])`. If it reverts (not enough recorded history),
  revert `PriceSource_NotEnoughHistory(pool)`.
  - Mean tick = tick-cumulative delta / window, rounded toward negative infinity.
  - Harmonic-mean liquidity over the window from the seconds-per-liquidity delta; below the
    pool's floor reverts `PriceSource_LowLiquidity(pool, have, need)`.
  - Convert the running amount at the mean tick (direction from token order).
- Result zero reverts `PriceSource_ZeroQuote`. Intermediate amounts above `uint128` revert.

**Maths**: `TickMath.getSqrtPriceAtTick` and `FullMath.mulDiv` copied from Uniswap v4-core
(both MIT, `pragma ^0.8.0`, confirmed 2026-12-14) into `contracts/exitdesk/lib/` with attribution.
The quote-at-tick and harmonic-liquidity steps are written here rather than copied from v3
periphery's `OracleLibrary`, which is GPL-2.0.

**Values at deploy**: window 1,800 s. Liquidity floors are chosen when the RESURGE pool is seeded;
the deploy notes must say how they were derived. Pools need enough observation slots for 30
minutes (`increaseObservationCardinalityNext`); the deploy runbook must include that call.

## Tests

- Unit (`test/UniswapV3TwapPriceSource.test.js`) with a mock pool exposing `observe`, `token0`,
  `token1`, a mock factory, and the real `UniswapV3SwapAdapter` over a mock router with
  `factory()`:
  - one-hop and two-hop quotes match independently computed values, both token orders
  - negative ticks round down
  - refuses: short history, low liquidity per pool, unknown asset, zero amount, zero quote
  - constructor refuses: window out of range, missing pool, missing or extra floor
  - TickMath spot checks against known Uniswap values (tick 0 = 2^96, MIN/MAX ticks)
- Integration with `BuybackBurner`: approve the source, run `buyAndBurn`, and check `minOut` is
  quote × (1 − slippage).
- Fork (gated by `FORK_ARBITRUM=true`, like `ExitDeskFork.test.js`): quote the real USDC/WETH 0.05%
  pool and compare against its spot price within a tolerance.

## Known issues to record

- After an Arbitrum sequencer outage the 30-minute average can include the outage and be stale.
  Each buy is capped ($50 or 0.03 ETH per hour) and the timelock can set a floor price, so the
  exposure is small. A sequencer-uptime check can be added in a later source.
- A TWAP over a thin new pool can still be moved by an attacker who holds the price for the whole
  window; the liquidity floor and per-buy cap bound how much that is worth.

## Left to the builder

- Error names, event-less design (it is a view contract), NatSpec.
- Exact tolerance in the fork test.
