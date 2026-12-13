# Exit desk (phase 1)

A one-way desk that buys tokens from failed projects for a tiny fixed price and charges a flat fee.
Fees are shared with RESURGE stakers in the fee asset (USDC or ETH). Nothing in the desk mints RESURGE.

Phase 1 is Arbitrum only, ERC-20 only, no market and no buy-back. Revival windows are phase 2 and not built.

## Contracts (`contracts/exitdesk/`)

| Contract | Job |
| --- | --- |
| `DeadTokenRegistry` | Allow-list. The timelock lists a token with a hash of the published evidence. The guardian can pause or delist a token at once; only the timelock can unpause. RESURGE and the price token are never listable. |
| `ExitDesk` | `sell(tokens, amounts, feeAsset)`. Pulls each token straight into the vault and checks the vault got exactly the amount sent, pays `pricePerLot` per token from its float, charges `firstTokenFee + extraTokenFee * (n - 1)`, and emits one `Sale` event per token (the on-chain sale record). Splits the fee into stakers / treasury / float. |
| `DeskVault` | Holds bought tokens. The only way out is `burn` through the timelock, with an evidence hash. No ETH, no withdraw. |
| `FeeRewardDistributor` | Weekly periods. A staker's share of a period's fees is `fees * min(stake at start, stake at end) / total stake at start`, so stake added or removed during the period earns nothing for it. Unclaimable shares roll forward after the claim window. |

`ResurgeStakingPool` gains per-wallet stake checkpoints (`getPastUserStake`, `syncStakeCheckpoint`). The existing
per-account history tracks delegated votes, which would let a delegate collect other people's fees.

## Safety properties

- Reentrancy guard on every function that moves funds; checks and accounting happen before token calls.
- Exact-amount check on every token pulled (rejects transfer fees and similar quirks) and on fees collected.
- Fixed price, no price feed. Per-token daily lot cap, per-sale item cap (hard max 50).
- Hard caps written into the contract: price per lot (set at deploy), each fee asset's fee cap (set once, can only go down), treasury share and float share at most 30% each.
- Contract-wide pause (emergency role); per-token pause (guardian). Unpausing needs the timelock.
- Optional sanctions screening of the seller.
- The deployer gets no role. No desk contract holds any role on `ResurgeToken` or `RewardDistributor`; tests check this.

## Deployment order (not run)

1. Upgrade `ResurgeStakingPool` (adds checkpoints), then call `syncStakeCheckpoint` for existing stakers.
2. Deploy `DeadTokenRegistry`, `DeskVault`, `FeeRewardDistributor`, `ExitDesk` behind UUPS proxies, all roles to the timelock (and the pause roles also to an emergency multisig).
3. Through the timelock: configure fee assets, fund the float, list tokens with evidence.

Launch only after Phase A of `TODO.md` is done and the timelock delay is raised.

The launch values, the reason for each, the roles, the sanctions oracle choice and the rules
for which tokens qualify are in [exit-desk-launch-values.md](exit-desk-launch-values.md).
A lawyer must answer whether sharing fees with stakers raises securities risk before any deploy.
