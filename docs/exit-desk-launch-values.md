# Exit desk launch values

These are the values the exit desk is meant to launch with on Arbitrum One. They live in
[`scripts/exitDesk/params.arbitrum.js`](../scripts/exitDesk/params.arbitrum.js), and
`test/ExitDeskParams.test.js` checks that the contracts accept them. Nothing has been deployed.

The values favour a desk that lasts: small, predictable fees, a price too small to farm,
hard caps that protect sellers from later fee rises, and stakers paid from fees rather than
from newly minted RESURGE.

## Before any deploy

- **Legal review of fee sharing.** Paying stakers a share of desk fees may raise securities
  risk. A lawyer must answer this before the desk is deployed anywhere with real money.
- **Phase A of TODO.md.** CI must be green on `main`, and the zk program must send the new
  proof fields added in PR #2.
- **Upgrade the staking pool.** The desk pays stakers by their own stake history, which only
  the upgraded `ResurgeStakingPool` records. The upgrade is recommended: it only adds a
  checkpoint on stake, unstake and compound and uses one storage slot from `__gap`. After the
  upgrade, call `syncStakeCheckpoint` for existing stakers before the first fee period opens.
- **Audit.** The four exit desk contracts and the pool change are in scope for the Phase D audit.

## Values and reasons

| Setting | Value | Why |
| --- | --- | --- |
| Price token | Native USDC (Circle) | Stable, deep liquidity on Arbitrum, and the sale record reads in dollars. The bridged USDC.e is not used. |
| Price per lot | $0.01 | A real sale for the seller's records, but far below the fee, so nobody can profit from selling to the desk. |
| Price cap | $1 | Fixed at deploy. Governance can never raise the price past it, which limits how fast the float can drain. |
| Fee, first token | $3 (0.002 ETH) | Covers costs and funds stakers while staying cheap next to a tax-loss sale's value. |
| Fee, each extra token | $1 (0.0007 ETH) | Clearing a whole wallet stays affordable: 25 tokens cost $27. |
| Fee caps | $10 (0.007 ETH) per fee | Sellers can trust that no future vote can push either fee above this. Caps can only go down. The ETH cap leaves room if ETH's price halves. |
| Fee split | 70% stakers, 20% treasury, 10% float | Most of the money goes to stakers, so rewards come from use, not minting. The treasury share pays for audits and running costs, and the float share keeps the desk able to pay sellers without top-ups. |
| Tokens per sale | 25 | Enough to clear a typical wallet in one transaction while keeping gas per sale bounded. The contract's hard limit is 50. |
| Lots per token per day | 500 | At most $5 a day leaves the float for any one token. Blocking a token for a day would cost an attacker over $500 in fees, most of it paid to stakers. |
| Fee period | 7 days | Weekly payouts are easy to follow, and each period has enough sales to be worth claiming. |
| Claim window | 26 periods (about 6 months) | Long enough for occasional users. Unclaimed fees roll into the current period, so nothing is stuck. |
| Starting float | $100 from the treasury | Covers 10,000 lots. The 10% float share refills it. |
| Timelock delay | At least 2 days | Matches TODO.md Phase B, and gives sellers and stakers time to see a change coming. |

The ETH fees match the USDC fees at about $1,460 per ETH (13 December 2026). Governance
should adjust them if ETH's price moves a lot, within the caps above.

## Roles

No person or address is named here. These are deploy-time inputs, read from the environment.

- **Timelock**: holds every admin and upgrade role on all four contracts. Its proposer and
  executor should be a multisig smart account, which can later move to post-quantum
  signature checks without redeploying the desk.
- **Guardian and emergency pause**: a separate multisig. It can pause the desk, pause or
  delist a token, and nothing else. Unpausing and listing go through the timelock.
- **Treasury**: a multisig that receives the treasury share.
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
