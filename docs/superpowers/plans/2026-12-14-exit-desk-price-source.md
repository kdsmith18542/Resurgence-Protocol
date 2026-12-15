# Exit Desk TWAP Price Source Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An ownerless `IBuybackPriceSource` that quotes RESURGE out from Uniswap v3 30-minute TWAPs of the exact pools `UniswapV3SwapAdapter` trades through.

**Architecture:** One immutable view contract reads each asset's route from the adapter, resolves pools through the Uniswap v3 factory (`router.factory()`), and chains per-hop mean-tick quotes, refusing on short history, low harmonic-mean liquidity or a zero result. Maths comes from two MIT functions copied from Uniswap v4-core.

**Tech Stack:** Solidity 0.8.24 (Hardhat; `^0.8.20` pragma), Hardhat + Mocha/Chai tests, ethers v6.

**Spec:** `docs/superpowers/specs/2026-12-14-exit-desk-price-source-design.md`

## Global Constraints

- No owner, no setters, not upgradeable. All configuration in the constructor.
- `twapWindow` in `[1800, 86400]` seconds (`MIN_TWAP_WINDOW = 1800`, `MAX_TWAP_WINDOW = 86400`).
- Never read `slot0` or `liquidity()`; only `observe`.
- Copied code keeps its `SPDX-License-Identifier: MIT` and a source line naming Uniswap v4-core.
  Nothing from v3 periphery (`OracleLibrary`, GPL-2.0).
- Error names prefixed `PriceSource_`, matching the `Buyback_` / `SwapAdapter_` style.

## Review Focus

1. Negative tick-cumulative deltas not divisible by the window must round toward −∞ (Task 3 test `rounds a negative mean tick down`).
2. A pool shared by two routes (WETH/RESURGE) gets one floor and is checked on both routes (Task 3 test `checks the shared pool's floor on both routes`).
3. Token order: quoting token1→token0 must invert the price (Task 3 test `prices both token orders`).
4. `observe` reverting inside the pool (Uniswap's `"OLD"`) must surface as `PriceSource_NotEnoughHistory(pool)`, not a bare revert (Task 3).
5. Very large `amountIn` (> `uint128`) must revert cleanly with `PriceSource_AmountTooLarge` rather than overflow (Task 3).

---

### Task 1: Copied maths libraries

**Files:**
- Create: `contracts/exitdesk/lib/TickMath.sol` (only `MIN_TICK`, `MAX_TICK`, `getSqrtPriceAtTick`; replace v4's `CustomRevert` with a plain `revert TickMath_InvalidTick(tick)`)
- Create: `contracts/exitdesk/lib/FullMath.sol` (only `mulDiv`)
- Create: `contracts/mocks/MockTwapMath.sol` (test harness exposing both)
- Test: `test/UniswapV3TwapPriceSource.test.js` (`describe("TWAP maths")`)

**Interfaces:**
- Produces: `TickMath.getSqrtPriceAtTick(int24) returns (uint160)`, `FullMath.mulDiv(uint256,uint256,uint256) returns (uint256)`.

- [ ] Step 1: Test `getSqrtPriceAtTick` returns `2n**96n` at tick 0, `4295128739` at −887272, `1461446703485210103287273052203988822378723970342` at 887272, and reverts at ±887273. Test `mulDiv(2n**200n, 2n**100n, 2n**150n) == 2n**150n`.
- [ ] Step 2: Run `npx hardhat test test/UniswapV3TwapPriceSource.test.js` — fails (no contract).
- [ ] Step 3: Add the libraries and harness.
- [ ] Step 4: Run again — passes.

### Task 2: Mocks

**Files:**
- Create: `contracts/mocks/MockUniswapV3.sol` with `MockUniswapV3Pool` and `MockUniswapV3Factory`
- Modify: `contracts/mocks/MockBuybackParts.sol` — `MockSwapRouter02` gains `address public factory` and `setFactory(address)`

**Interfaces:**
- `MockUniswapV3Pool(address tokenA, address tokenB)` sorts into `token0`/`token1`;
  `setObservations(int56 tickCum0, int56 tickCum1, uint160 splCum0, uint160 splCum1, uint32 history)`;
  `observe(uint32[] secondsAgos)` reverts `"OLD"` if `secondsAgos[0] > history`, else returns
  `([tickCum0, tickCum1], [splCum0, splCum1])`.
- `MockUniswapV3Factory.setPool(address a, address b, uint24 fee, address pool)` (both orders);
  `getPool(address, address, uint24) returns (address)`.

(No separate test cycle; exercised by Task 3.)

### Task 3: `UniswapV3TwapPriceSource`

**Files:**
- Create: `contracts/exitdesk/UniswapV3TwapPriceSource.sol`
- Test: `test/UniswapV3TwapPriceSource.test.js`

**Interfaces:**
- `constructor(address adapter, address[] assets, uint32 twapWindow, address[] pools, uint128[] minLiquidity)`
- `quoteResurgeOut(address asset, uint256 amountIn) external view returns (uint256)`
- Views: `adapter()`, `factory()`, `twapWindow()`, `minLiquidity(address pool)`,
  `routeLength(address asset)`, `routeHop(address asset, uint256 i) returns (address pool, address tokenIn, address tokenOut)`
- Errors: `PriceSource_ZeroAddress`, `PriceSource_BadWindow(uint32)`, `PriceSource_BadLength`,
  `PriceSource_NoRoute(address)`, `PriceSource_DuplicateAsset(address)`,
  `PriceSource_PoolMissing(address,address,uint24)`, `PriceSource_ZeroFloor(address)`,
  `PriceSource_DuplicateFloor(address)`, `PriceSource_MissingFloor(address)`,
  `PriceSource_UnusedFloor(address)`, `PriceSource_UnknownAsset(address)`, `PriceSource_ZeroAmount`,
  `PriceSource_AmountTooLarge`, `PriceSource_NotEnoughHistory(address)`,
  `PriceSource_LowLiquidity(address pool, uint256 have, uint256 need)`, `PriceSource_ZeroQuote`

Per hop, with `w = twapWindow`:

```
(tc, spl) = pool.observe([w, 0])            // try/catch -> NotEnoughHistory(pool)
d = tc[1] - tc[0]; tick = d / w; if (d < 0 && d % w != 0) tick--;
dl = spl[1] - spl[0] (unchecked uint160); L = (uint256(w) << 128) / dl   // dl == 0 -> LowLiquidity(pool, 0, floor)
L < floor -> LowLiquidity(pool, L, floor)
sqrt = getSqrtPriceAtTick(tick)
if sqrt <= uint128.max: r = sqrt*sqrt;  out = tokenIn < tokenOut ? mulDiv(r, amt, 2^192) : mulDiv(2^192, amt, r)
else:                   r = mulDiv(sqrt, sqrt, 2^64); out = tokenIn < tokenOut ? mulDiv(r, amt, 2^128) : mulDiv(2^128, amt, r)
```

Amount into each hop must be `<= type(uint128).max` (`AmountTooLarge`).

Tests (JS helper `setTwap(pool, tick, liquidity)` writes cumulatives `tick*w` and `w*2^128/L`, history `w`):
- [ ] Step 1: Write tests:
  - `quotes exactly 1:1 at tick 0` (one hop, ETH route: 1e18 in → 1e18 out)
  - `prices both token orders` (tick 6931 ≈ ×2: token0→token1 ≈ 2×, token1→token0 ≈ 0.5×, 1e-6 relative)
  - `chains the two-hop USDC route` (expected = product of per-hop `1.0001^±tick`, 1e-6 relative)
  - `rounds a negative mean tick down` (cumulative delta `−(w*10)−1` gives the tick −11 price)
  - `refuses short history` (`history = w − 1` → `PriceSource_NotEnoughHistory(pool)`)
  - `refuses low liquidity` and `checks the shared pool's floor on both routes`
  - `refuses unknown asset, zero amount, amount above uint128, zero quote` (zero quote: tiny amount at a very negative tick)
  - constructor: window 1799 / 86401, missing factory pool, missing / extra / zero / duplicate floor, duplicate asset, asset with no route
  - `has no owner or setters` (ABI has no non-view functions)
- [ ] Step 2: Run — fails.
- [ ] Step 3: Implement.
- [ ] Step 4: Run — passes.

### Task 4: Burner integration and fork test

**Files:**
- Modify: `test/UniswapV3TwapPriceSource.test.js` — `describe("with BuybackBurner")`: approve source + adapter, `previewBuy(usdc)` returns `minOut == quote * (10000 − 100) / 10000`, and `buyAndBurn` succeeds against `MockSwapRouter02`.
- Create: `test/UniswapV3TwapPriceSourceFork.test.js` — gated `FORK_ARBITRUM=true`; adapter over the real SwapRouter02 `0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45` with RESURGE stood in by WETH `0x82aF…Bab1` and path USDC `0xaf88…5831` →(500)→ WETH; real pool floor 1; quote 1,000 USDC and require it within 2% of the pool's spot (`slot0`, read in the test only).

- [ ] Steps: write, run (unit passes; fork skipped by default), run fork once if an RPC is reachable.

### Task 5: Full verification and docs

- [ ] `npx hardhat test`, `forge test`, `npx hardhat run scripts/checkUpgrades.js`, `node scripts/checkAuditRefs.js` all pass.
- [ ] `docs/audit-scope.md`: add the contract and two libraries to §2 (High, "None (immutable, no owner)"), update §6 issue 11 (price source written; needs own review), add the two known issues from the spec, update test counts in §7/§9.
- [ ] `docs/exit-desk-launch-values.md` timeline step 2 and `TODO.md` exit-desk line: price source written; liquidity floors and observation-cardinality call happen when the pool is seeded.
- [ ] Commit.
