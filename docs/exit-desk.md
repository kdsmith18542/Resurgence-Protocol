# Exit desk (phase 1)

> **Status: design; not deployed on the fresh hub.** There is no RESURGE market and no deployed price
> source or buyback route yet (the price source is written: `UniswapV3TwapPriceSource`). Treat this as the phase-1 design, not a live product.

A one-way desk that buys tokens from failed projects for a tiny fixed price and charges a flat fee.
Fees go half to the treasury and half to buying RESURGE on the market and burning it. Stakers
get no share of fees. Nothing in the desk mints RESURGE.

Phase 1 is Arbitrum only, ERC-20 only, and has no market for dead tokens. Revival windows are phase 2 and not built.

## Contracts (`contracts/exitdesk/`)

| Contract | Job |
| --- | --- |
| `DeadTokenRegistry` | Allow-list. The timelock lists a token with a hash of the published evidence. The guardian can pause or delist a token at once; only the timelock can unpause. RESURGE and the price token are never listable. |
| `ExitDesk` | `sell(tokens, amounts, feeAsset)`. Pulls each token straight into the vault and checks the vault got exactly the amount sent, pays `pricePerLot` per token from its float, charges `firstTokenFee + extraTokenFee * (n - 1)`, and emits one `Sale` event per token (the on-chain sale record). A USDC fee first puts back the price the sale paid out (capped at the fee, so the float stays level whenever the fee is at least the price); the rest is split `burnBps` to buy-and-burn and the remainder to the treasury (launch: 50/50). An ETH fee can't refill the USDC float, so all of it is split. `payTreasury` and `forwardBurnShare` (anyone can call) move the shares out. |
| `DeskVault` | Holds bought tokens. The only way out is `burn` through the timelock, with an evidence hash. No ETH, no withdraw. |
| `BuybackBurner` | Receives the burn share. `buyAndBurn(asset)` (anyone can call) spends up to a per-buy cap of USDC or ETH on RESURGE through a timelock-approved swap route, accepts no less than a timelock-approved price source's estimate minus the allowed slippage (hard cap 5%) and never less than an optional floor price, allows one buy per asset per interval, checks its own balances rather than the route's word, and burns every RESURGE it holds. Until the timelock approves both a route and a price source, the fees wait here. The timelock can send waiting USDC or ETH to the treasury; RESURGE can only be burned. |
| `UniswapV3SwapAdapter` | A swap route for the burner: fixed Uniswap v3 paths (USDC or ETH to RESURGE) through SwapRouter02, checked at deploy to start at the asset and end at RESURGE. No owner and no setters; a new route means a new adapter approved by the timelock. |

The price source is `UniswapV3TwapPriceSource`: a time-weighted average over at least 30 minutes of
the same Uniswap v3 pools the adapter trades through, with a per-pool minimum-liquidity check, never
the pool's current spot price. No owner and no setters. It is written and tested but needs its own
review and audit, and a RESURGE pool to price, before the timelock approves it
(design: `docs/superpowers/specs/2026-12-14-exit-desk-price-source-design.md`).

### Why the buyback is built this way

- **Sandwiches and price moves.** Every buy has a minimum out taken from the time-weighted price, not
  from the pool, so pushing the pool's price before a buy makes the buy fail instead of overpaying.
  What a sandwich can take is bounded by the allowed slippage on one capped buy.
- **Thin markets.** Small capped buys, at most one per hour per asset, keep price impact low and stop
  anyone from draining the burn share in one go. The floor price is a backstop if the price source fails.
- **Untrusted routes.** The burner approves the adapter for exactly one buy's amount, resets the
  approval afterwards, and checks that no more than that left and at least the minimum arrived.
- **Anyone can run it.** Calling `buyAndBurn` needs no role, so buys don't depend on one key holder,
  but the caller can't choose the amount, the route or the price.
- **Burning and the supply cap.** Every RESURGE burn lowers `ResurgeToken.cap()` by the burned
  amount (`cap() = initialCap() - totalBurned`), so burned tokens can never be minted again. This
  covers every burn, including the staking pool's early-unstake penalty. On a token that is already
  deployed it takes effect after the timelock upgrades `ResurgeToken`; burns before that upgrade
  are not counted.

## Safety properties

- Reentrancy guard on every function that moves funds; checks and accounting happen before token calls.
- Exact-amount check on every token pulled (rejects transfer fees and similar quirks) and on fees collected.
- Fixed price, no price feed. Per-token daily lot cap, per-sale item cap (hard max 50).
- Hard caps written into the contract: price per lot (set at deploy), each fee asset's fee cap (set once, can only go down), buyback slippage at most 5%.
- Contract-wide pause (emergency role); per-token pause (guardian). Unpausing needs the timelock.
- Optional sanctions screening of the seller.
- The deployer gets no role. No desk contract, the burner included, holds any role on `ResurgeToken` or `RewardDistributor`; tests check this. The burner can only lower RESURGE's supply.

## Deployment order

`scripts/exitDesk/deploy.js` performs step 1 for Arbitrum: it builds the registry's forbidden list
from the launch values (RESURGE, native USDC, bridged USDC, WETH), deploys the four UUPS proxies
with every role going to the timelock, and then asserts both that the forbidden list took effect
and that the deployer holds no role. It also verifies that the OpenZeppelin manifest records all
four proxies (so `scripts/checkUpgrades.js` covers them once `.openzeppelin/` is committed) and
fails closed if the manifest is missing a layout. It is a preview unless `SEND=true`, and it refuses to run on
values that would break the desk (zero price, price at or above the fee, zero day cap, limits above
the contracts' hard caps, missing inputs). Steps 2 and 3 are timelock-only and are not automated.

`scripts/exitDesk/checkLaunchValues.js` runs first and needs no deployment: it checks the launch
values against live Arbitrum state — USDC decimals, the canonical USDC/WETH addresses, the swap
router's Uniswap identity via `factory()`, the sanctions oracle interface, that the role holders are
contracts, and that every amount still equals the documented dollar and ETH figures in base units.

Before a real deploy, rehearse it: `FORK_ARBITRUM=true npx hardhat test test/ExitDeskFork.test.js`
deploys all four contracts on an Arbitrum One fork against the real USDC, USDC.e, WETH and router,
then reads every `initialize` field back from the deployed desk and checks that the timelock holds
each role and the deployer holds none. It is skipped in the default suite so CI stays offline.

1. Deploy `DeadTokenRegistry`, `DeskVault`, `BuybackBurner`, `ExitDesk` behind UUPS proxies, all roles to the timelock (and the pause roles also to an emergency multisig).
2. Through the timelock: set the sanctions oracle with `setSanctionsList` (the desk starts with screening off), configure fee assets and buyback limits, fund the float, list tokens with evidence.
3. Later, once a RESURGE market exists: deploy `UniswapV3SwapAdapter` with the chosen paths, raise each route pool's observation cardinality so it keeps 30 minutes of history, deploy `UniswapV3TwapPriceSource` against that adapter with per-pool liquidity floors (audited first), and approve both through the timelock.

No staking pool upgrade is needed; the desk no longer reads stake history.

Launch only after Phase A of `TODO.md` is done and the timelock delay is raised.

The launch values, the reason for each, the roles, the sanctions oracle choice and the rules
for which tokens qualify are in [exit-desk-launch-values.md](exit-desk-launch-values.md).
A lawyer must answer whether using desk fees to buy back and burn RESURGE raises securities risk before any deploy.

The independent review of these contracts, with every finding and its disposition, is in
[exit-desk-review.md](exit-desk-review.md). It found no critical, high or medium issues.
