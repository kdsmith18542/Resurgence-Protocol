# Exit desk launch values

These are the values the exit desk is meant to launch with on Arbitrum One. They live in
[`scripts/exitDesk/params.arbitrum.js`](../scripts/exitDesk/params.arbitrum.js), and
`test/ExitDeskParams.test.js` checks that the contracts accept them. Nothing has been deployed.

The values favour a desk that lasts: small, predictable fees, a price too small to farm,
hard caps that protect sellers from later fee rises, and fees that go to the treasury and to
buying and burning RESURGE rather than to stakers.

## Before any deploy

- **Verify the values against the live chain.** Run
  `npx hardhat run scripts/exitDesk/checkLaunchValues.js --network arbitrum` with the
  `EXIT_DESK_*` inputs set. It reads the real addresses and refuses to pass unless the price token
  is Circle native USDC with 6 decimals, bridged USDC and WETH are the canonical Arbitrum
  addresses, the swap router really is Uniswap (checked through its `factory()`), every USD and ETH
  amount matches the table below in real base units, and the timelock, guardian and treasury are
  contracts. A last run on 13 Dec 2026 confirmed the USDC, WETH and router identities and all
  amounts; the RESURGE, sanctions and role-holder inputs were unset, so it correctly refused.
- **Legal review of the buyback.** Stakers get no share of fees, but using half of the fees to
  buy back and burn RESURGE could still be read as returning value to holders. A lawyer must
  answer whether it raises securities risk, and whether regular buybacks raise any
  market-conduct questions, before the desk is deployed anywhere with real money.
- **Phase A of TODO.md.** CI must be green on `main`. (The zk program item is gone: the zk
  dormancy bounty was removed on 2026-12-17.)
- **Audit.** The exit desk contracts, the BuybackBurner and the swap adapter are in scope for the
  Phase D audit. The price source gets its own review once it is written.
- **No staking pool upgrade.** The pool change from PR #3 (per-wallet stake history for fee
  sharing) was taken out, since nothing reads it any more.

## Values and reasons

| Setting | Value | Why |
| --- | --- | --- |
| Price token | Native USDC (Circle) | Stable, deep liquidity on Arbitrum, and the sale record reads in dollars. The bridged USDC.e is not used. |
| Price per lot | $0.01 | A real sale for the seller's records, but far below the fee, so nobody can profit from selling to the desk. |
| Price cap | $1 | Fixed at deploy. Governance can never raise the price past it, which limits how fast the float can drain. |
| Fee, first token | $3 (0.002 ETH) | Covers costs and funds the treasury and the burn while staying cheap next to a tax-loss sale's value. |
| Fee, each extra token | $1 (0.0007 ETH) | Clearing a whole wallet stays affordable: 25 tokens cost $27. |
| Fee caps | $10 (0.007 ETH) per fee | Sellers can trust that no future vote can push either fee above this. Caps can only go down. The ETH cap leaves room if ETH's price halves. |
| Float refill | The sale price, from each USDC fee | Each USDC fee first puts back what the sale paid the seller (capped at the fee itself), so the float stays level as long as the fee is at least the sale price. An ETH fee can't refill it; ETH sales draw it down by at most 25 cents each, and the treasury tops it up with `fundFloat` when needed. |
| Fee split | 50% buy and burn, 50% treasury (of what is left after the refill) | The treasury half pays for audits, running costs and growth. The burn half buys RESURGE on the market and burns it, which gives holders some value without paying stakers. Stakers get no share. |
| Tokens per sale | 25 | Enough to clear a typical wallet in one transaction while keeping gas per sale bounded. The contract's hard limit is 50. |
| Lots per token per day | 500 | At most $5 a day leaves the float for any one token. Blocking a token for a day would cost an attacker over $500 in fees, half of it to the treasury and half to the burn. |
| Starting float | $100 from the treasury | Covers 10,000 lots. USDC fees keep it level; only ETH-fee sales draw it down. |
| Buyback, per buy | $50 of USDC or 0.03 ETH | Small enough that one buy barely moves a young market, and that a sandwich can take little from it. |
| Buyback, interval | One buy per asset per hour | Spreads buys out, so no one can drain the burn share in one go, while still clearing about $1,200 a day if fees grow. |
| Buyback, slippage | 2% below the time-weighted price | Covers the pool fees on a two-hop USDC route (about 0.35%) and the price impact of one capped buy. The contract never allows more than 5%. |
| Buyback, floor price | Off at launch | Set once a market exists, as a backstop below which no buy fills even if the price source fails. |
| Timelock delay | At least 2 days | Matches TODO.md Phase B, and gives sellers and stakers time to see a change coming. |

The ETH fees match the USDC fees at about $1,460 per ETH (13 December 2026). Governance
should adjust them if ETH's price moves a lot, within the caps above.

## Buy and burn timeline

1. **At launch there is no RESURGE market.** The burn half of fees is forwarded to the
   BuybackBurner and waits there. No buy can run: the burner has no approved swap route or
   price source.
2. **Once RESURGE has a Uniswap v3 pool on Arbitrum** (TODO.md: seed DEX liquidity), deploy
   `UniswapV3TwapPriceSource` (already written: 30-minute average, refuses on short history or
   low liquidity). Before that: raise each route pool's observation cardinality so it keeps 30
   minutes of history, and choose each pool's liquidity floor from the seeded liquidity and
   record how. Have the source reviewed and audited.
3. **The timelock approves** the `UniswapV3SwapAdapter` (deployed with the USDC and ETH paths)
   and the price source, and sets the floor price. From then on anyone can run the hourly buys,
   and the waiting balance is bought down at the per-buy cap.
4. If the lawyer or governance decides against a buyback, the timelock can stop buys by
   removing the route, send the waiting balance to the treasury, and set `burnBps` to 0.

## Roles

No person or address is named here. These are deploy-time inputs, read from the environment.

- **Timelock**: holds every admin and upgrade role on all four contracts, and approves the buyback's swap route and price source. Its proposer and
  executor should be a multisig smart account, which can later move to post-quantum
  signature checks without redeploying the desk.
- **Guardian and emergency pause**: a separate multisig. It can pause the desk or the buyback,
  pause or delist a token, and nothing else. Unpausing and listing go through the timelock.
- **Treasury**: a multisig that receives the treasury share, and any waiting burn share the
  timelock decides to return.
- **Buyback caller**: anyone. `buyAndBurn` needs no role; a small bot or the treasury multisig
  can call it each hour, paying only Arbitrum gas.
- **Deployer**: gets no role.

## Sanctions screening

Do not use the Chainalysis oracle. Chainalysis stopped updating it on 18 March 2026 and says it
is not for new integrations, so it misses anything designated since. RedStone publishes a
sanctions oracle with the same `isSanctioned(address)` interface, a weekly update and the time
of the last update on-chain. Before launch, check that it (or another maintained oracle) is
live on Arbitrum, then set it as the `sanctionsList` input. Launching without on-chain
screening needs a written decision.

## Which tokens qualify

The registry list is not set here. Each token is added by a timelock vote with an evidence
hash. A token should qualify only if all of these hold:

1. It is a standard ERC-20 on Arbitrum. Tokens that charge a fee on transfer or rebase are
   refused by the desk anyway.
2. The project is dead: no team activity or announcements for at least 6 months, and the
   token's price is down at least 95% from its peak, or it has no working market.
3. It has holders other than insiders, so the desk is useful to real people.
4. It is not RESURGE, USDC, USDC.e, WETH or another live, liquid asset. These are forbidden
   in the registry at deploy.
5. The issuer is not under sanctions, and the token is not linked to an ongoing legal case
   where a sale could harm victims' recovery.
6. The evidence (links, on-chain data, the date checked) is published, and its hash is the
   one in the vote.

The guardian can pause or delist a token at once if new facts come out.
