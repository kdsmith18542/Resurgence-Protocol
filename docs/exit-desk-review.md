# Exit desk — independent review record

An adversarial review of the phase-1 exit desk contracts, run before the audit package was
finalised. Scope: `contracts/exitdesk/*` (`ExitDesk`, `DeadTokenRegistry`, `DeskVault`,
`BuybackBurner`, `UniswapV3SwapAdapter`, the two interfaces and their mocks), read against
`docs/exit-desk.md` and `docs/exit-desk-launch-values.md`.

**Outcome: no critical, high or medium findings.** The money math, exact-amount checks,
check-effects-interactions ordering, role split and hard caps are implemented as documented. The
findings below are low and informational; each is recorded with what was done about it.

| # | Severity | Location | Finding | Disposition |
| --- | --- | --- | --- | --- |
| 1 | low | `DeadTokenRegistry.sol:64-67`, `ExitDesk.sol:245` | The "RESURGE can never be listed" guarantee is only the deploy-time `forbidden` array. Nothing consumed `params.arbitrum.js`, so the promised list was not wired to any deployment path. | **Fixed.** `scripts/exitDesk/deploy.js` builds the forbidden list from params (RESURGE, native USDC, bridged USDC, WETH) and asserts `registry.forbidden(token)` after deploy; `scripts/lib/exitDeskDeployPlan.js` refuses a list that is missing any of them. |
| 2 | low | `ExitDesk.sol:352-356, 361-380, 426-431` | Only maxima are capped. `pricePerLot = 0`, fees `= 0`, `maxLotsPerTokenPerDay = 0` are all accepted: a zero price donates tokens for a fee, a zero day cap bricks every sale, and a price at or above the fee makes selling profitable. | **Fixed at the deploy boundary.** The contract stays unchanged (these are governance parameters); `validateLaunchParams()` now refuses each of them, including the key anti-farming rule `firstTokenFee > pricePerLot`. A test pins it. |
| 3 | low | `BuybackBurner.sol:157-164` | `minOut` derives entirely from the timelock-approved price source; the floor is opt-in and 0 at launch. A reverting or zero quote aborts in `previewBuy` before the floor is used, so the floor cannot act as the documented backstop. | **Accepted, documented.** No price source exists yet and none is approved at launch, so the burn share simply waits. The launch-value doc and `docs/exit-desk.md` now say the floor cannot rescue a failing source, and the price source has its own review requirement. |
| 4 | low | `DeadTokenRegistry.sol:108-114, 128-132` | `delistToken` accepts `reasonHash == 0`, and a guardian delist is indistinguishable from a reasonless one. | **Accepted** — the guardian must be able to delist immediately in an emergency and must not be blocked by an evidence field. Recorded as a known asymmetry; the audit should confirm the trade-off. |
| 5 | low | `ExitDesk.sol:278-288` | The delta check rejects fee-on-transfer and rebasing tokens, but a token that lies in `balanceOf` passes. | **Accepted.** The real defence is admission diligence (timelock listing with evidence). The NatSpec now says the check is against transfer quirks, not fabrication. |
| 6 | info | `ExitDesk.sol` (no sweep), `UniswapV3SwapAdapter.sol:68-96` | Tokens sent directly to the desk, force-sent ETH, or input the router under-pulls are unrecoverable. Not stealable, since the adapter pulls only from `msg.sender`. | **Accepted.** Loss-of-funds edge only; no change. |
| 7 | info | `docs/exit-desk.md:14` vs `ExitDesk.sol:296` | "The float stays level" only holds when the fee is at least the sale price. | **Fixed in docs.** The wording now states the condition. The code (a `min(fee, totalPrice)` cap) is the conservative behaviour and its test asserts the real value. |
| 8 | info | `ExitDesk.test.js:292-297`, `ExitDesk.sol:152-178` | "The deployer gets no role" is convention, not code: `initialize` never looks at `msg.sender`. | **Fixed at the deploy boundary.** The deploy script asserts the deployer holds neither `DEFAULT_ADMIN_ROLE` nor `TIMELOCK_ROLE` on all four contracts, and that the timelock holds its role, aborting otherwise. |

## Verified as correctly implemented

Recorded so the audit package shows what the review actually covered:

- **Exact amounts.** The vault delta must equal the amount sent and the fee delta must equal the
  fee collected; ETH fees require `msg.value == fee`. Fee-on-transfer and rebasing tokens are
  rejected (proven with a real fee-on-transfer mock).
- **Fee conservation.** `toFloat + toBurn + toTreasury == fee`, with the refill capped at the price
  paid and the treasury taking the rounding dust, so no attacker gains a unit.
- **Per-asset accounting.** Float and owed buckets always sum to the token balance.
- **Sale limits.** Price is `pricePerLot * n`; the per-token UTC-day cap increments once per
  distinct token; duplicates are rejected in O(n²) before any transfer; the 50-item cap is enforced
  both at initialize and in `setLimits`.
- **Reentrancy.** One guard on every fund-moving function, state written before all token calls,
  the payout made last; a reentrant mock proves `sell` and `forwardBurnShare` cannot re-enter.
- **Buyback discipline.** `amountIn = min(pending, maxPerBuy)`, one buy per asset per interval with
  the timestamp written before the swap, `forceApprove(exact)` then reset to 0, spend and output
  measured from balances rather than trusting the route, RESURGE can only leave by burning,
  `configureAsset`/`returnToTreasury` refuse RESURGE, and an unset route or price source leaves the
  burner `NotReady`.
- **Access control.** Pause is the emergency pauser, unpause is the timelock, on both the desk and
  the burner; the guardian can only pause or delist; every upgrade, `withdrawFloat` and the vault
  `burn` are timelock-only; no desk contract holds a role on `ResurgeToken` or `RewardDistributor`.
- **Registry.** Eligibility is `listed && !paused`; delist and forbid delete the listing so a
  delisted token cannot be sold; `forbidToken` is permanent; `listToken` rejects the zero address,
  forbidden tokens, duplicates and zero evidence.
- **Vault.** No `receive`/`fallback`, no withdraw or sweep, no approval path; only `burn`, which is
  timelock-gated and requires a non-zero evidence hash.
- **Supply cap.** `ResurgeToken.cap()` tracks `initialCap - totalBurned`, so the burner's burns
  genuinely lower the cap.

## What this review did not cover

- The price source and the swap route (neither exists yet; both need their own review).
- Economic/game-theoretic behaviour of the fee and lot values over time (see `docs/economics.md`).
- Anything outside `contracts/exitdesk/` except the read-only interactions named above.

Two test gaps the review named are now closed by the deploy-time checks
(`test/ExitDeskDeployPlan.test.js`); the contract-level gaps (findings 4 and 5) remain accepted risks
for the auditor to judge.
