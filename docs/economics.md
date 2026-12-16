# Resurgence Protocol — Economics

> **Status: mixed. The core contracts and a testnet canary are deployed; the emission schedule,
> pool budgets and mainnet values below are proposals. `[CODE]` = a value in the contracts today;
> `[LIVE]` = an Arbitrum Sepolia read on 2026-12-15; `[PROPOSAL]` = not deployed. See
> [`tokenomics-review.md`](tokenomics-review.md) for the soundness review.
>
> Nothing here has been audited for mainnet. Testnet values are rehearsal values, not an emission plan.

---

## 0. Live testnet snapshot (2026-12-15)

| Item | Live value |
|---|---|
| `totalSupply()` / cap | 1,002,916 / 1,000,000,000 RESURGE |
| Bootstrap premint | 1,000,000 (990,000 in `ResurgeVesting`, 10,000 test wallet premint) |
| Distributor minted / max | 2,916 / 500,000,000 (2,500 canary claims + 2 relay + 414 CCIP E2E to bootstrap signer) |
| Native pool | 0.25 RESURGE/s, 0 staked, `maxBoostBps=10000` (1x cap; launch policy executed 2026-12-14) |
| Dead-coin pool (DEADTEST) | 0.001 RESURGE/s, 100 staked, 10% fee |
| Claim controller caps | 10,000/wallet, 20,000/chain, 50,000 global per 1-day epoch |
| zk canary | v2 checkpoint/SMT verifier; BTC reward 500, max claim 2,000, max epoch 10,000, min threshold 10, `zkProofEnabled=true` (testnet canary); real Groth16 proof/`ClaimMinted` 500 verified 2026-12-14 |
| Cross-chain testnet rehearsal | Base Sepolia relay/CCIP wired 2026-12-15; 416 RESURGE minted to bootstrap signer `0x37eA…b911` (test wallet unchanged at 12,500) |
| Governance votes | 990,000 delegated to the bootstrap signer (98.7% of 1,002,916) |

The contract defaults are 100k/1M/1M per 7-day epoch; the live testnet was configured tighter.
The live values are not the mainnet proposal. See [`tokenomics-review.md`](tokenomics-review.md)
for the full assessment.

## 1. Emission model as implemented today

### 1.1 Where RESURGE comes from

All RESURGE is created by `ResurgeToken.mint` (`contracts/ResurgeToken.sol:78`), gated by
`MINTER_ROLE`. The deployment script ends with that role held only by `RewardDistributor` (granted
at `scripts/deployResurgenceProtocol.js:58`) and revokes the deployer's `MINTER_ROLE`, `PAUSER_ROLE`
and `TIMELOCK_ROLE` (`:190-195`). Every **reward** mint goes through one of the five
`RewardDistributor` entry points below. The one exception is the **1,000,000 bootstrap premint**,
minted directly by the deployer before the minter role was handed over; it is disclosed in §4.4.
Live supply is 1,002,916 = 1,000,000 premint + 2,916 distributor mints (2,500 canary claims,
including the 500 v2 Bitcoin claim in [`testnet.md`](testnet.md), plus 2 relay and 414 CCIP E2E
mints on 2026-12-15 to the bootstrap signer).

| # | Entry point | Caller gate | Amount | Per-tx cap | Per-period cap |
|---|---|---|---|---|---|
| 1 | `mintAndDistribute` (`RewardDistributor.sol:236`) | `authorizedStakingPools[msg.sender]` | caller-supplied | none (only `maxMintSupply`) | **none** |
| 2 | `mintForBridge` (`:345`) | `authorizedBridges[msg.sender]` (a `CrossChainReceiver`) | caller-supplied | none in the distributor; the receiver caps 100,000 RESURGE per message (`CrossChainReceiver.sol:56`, `:79`) | **none** |
| 3 | `mintForRelay` (`:259`) | `RELAY_MINTER_ROLE` + approved `(sourceChainId, crossChainSender)` + replay key | caller-supplied | `maxRelayMintPerTx` | `maxRelayMintPerPeriod` per `relayPeriodDuration` (≤ 30 days) |
| 4 | `verifyAndMint` (`:503`) | `SP1_VERIFIER_ROLE` + a set verifier + a valid proof | fixed `sp1RewardAmount` (`:114`) | `sp1RewardAmount` | **none** |
| 5 | `submitDormancyProof` (`:478`) | `DORMANCY_ORACLE_ROLE` | — | — | **disabled**: always reverts `RewardDistributor_LegacyPathDeactivated` (`:487`) |

`DormancyRewardController.mintReward` (`contracts/DormancyRewardController.sol:284`) is not a sixth
entry point: it is `onlyRegistry`, checks epoch caps, then calls `distributor.mintAndDistribute`. It is
the rate-limited public claim path for non-EVM claims. The contract initializes **100,000 per wallet,
1,000,000 per chain and 1,000,000 globally per 7-day epoch** (`:149-152`), but the live testnet is
**10,000 / 20,000 / 50,000 per 1-day epoch**. The mainnet proposal is in
[`minting-parameters.md`](minting-parameters.md); do not treat the defaults as live.

### 1.2 Two supply ceilings, shared by all paths

- **Token ceiling.** `ResurgeToken.cap()` is `initialCap() - totalBurned` (`ResurgeToken.sol:90-92`).
  The deploy script passes `1e27` = **1,000,000,000 RESURGE** (`scripts/deployResurgenceProtocol.js:14`).
- **Distributor ceiling.** `maxMintSupply` (`RewardDistributor.sol:87`) is set to
  **500,000,000 RESURGE** by the deploy script (`:44`). Only `setMaxMintSupply` changes it (`:368`):
  `TIMELOCK_ROLE`, refuses to go below `totalResurgeMinted` (`:369`), still bounded by the token cap.

**All five entry points share the same `maxMintSupply` counter**: `mintAndDistribute` (`:239-240`),
`mintForRelay` (`:278-279`), `mintForBridge` (`:347-348`), `verifyAndMint` (`:530-531`) and, through
the call into `mintAndDistribute`, `DormancyRewardController.mintReward`. The fifth,
`submitDormancyProof`, is disabled and reverts before the check (`:487`). No path skips the counter
except by holding `MINTER_ROLE` on the token itself.

- **Burning does not create mint room.** `ResurgeToken._update` increments `totalBurned` before the
  capped check (`ResurgeToken.sol:104-106`), so `totalSupply() + totalBurned` is constant and
  `cap() - totalSupply()` never grows. `totalResurgeMinted` is monotonic too: written only in the
  four live mint functions, never reduced (`RewardDistributor.sol:242`, `:280`, `:349`, `:532`).
- **About 499M of the 1B cap is unreachable by rewards.** Issuance is capped at
  `min(cap() - totalSupply(), maxMintSupply - totalResurgeMinted)`; the 1B cap is a backstop, not the
  emission budget. The 1M premint plus the 500M distributor budget leaves ~499M unreachable without a vote.

### 1.3 Paths with no per-epoch or per-period cap, ranked by risk

**1. `mintAndDistribute` via an authorized pool — highest.** [CODE] No epoch cap, no per-tx cap, no
USD or TVL limit; the caller supplies `_amount` and authority is the only gate
(`RewardDistributor.sol:237`). A pool derives it from `rewardRatePerSecond` and `totalStakedSupply`
(`DeadCoinStakingPool.sol:158`), so a high rate with thin stake mints a whole accrual in one claim.
`ResurgeStakingPool` is authorized at deploy with 1 RESURGE/s (`scripts/deployResurgenceProtocol.js:91`,
`:108`) = 31,536,000 RESURGE/year at 1×. The deploy default is a rehearsal value: governance executed
the launch policy on 2026-12-14 (proposal `49739925…214156`, execute tx
`0xc46c33c7…ee6b5`), setting `rewardRatePerSecond = 0.25 RESURGE/s` (7,884,000/yr at 1×) and
`maxBoostBps = 10000` (1x cap). Per-user boost is bounded by `maxBoostBps` and a
`MAX_BOOST_BPS_CEILING` of 100,000 bps (10x) as a hard ceiling governance cannot exceed; boosted
rewards are minted in full at claim (`:292`), so the native stream is capped at 1× until governance
votes an explicit 3× reserve/budget and raises `maxBoostBps`. See the boost reserve in §2.3 and §2.5.

**2. `mintForBridge` — second.** [CODE] Only `maxMintSupply` is enforced in the distributor
(`:347-348`). The only rate limit anywhere is `CrossChainReceiver.maxBridgeMintPerMessage`, default
100,000 RESURGE (`CrossChainReceiver.sol:56`, checked `:79`) — a per-message number, not a per-day
number. Live only if a receiver is deployed and authorized, which the deploy script does only when
`CCIP_ROUTER_ADDRESS` is set (`scripts/deployResurgenceProtocol.js:159-181`).

**3. `verifyAndMint` — third.** [CODE] Each call mints exactly `sp1RewardAmount` (0 until set,
`:553-555`), so per-transaction exposure is fixed. No epoch cap, as the NatSpec states (`:491-493`).
The bound is eligible wallets: the one-claim-per-wallet marker now lives in
`DormancyRewardController` and `RewardDistributor` (not the replaceable verifier), so exposure is
`wallets × sp1RewardAmount`, spendable as fast as proofs arrive.

**4. `mintForRelay` — capped and fail-closed.** [CODE] `_consumeRelayAllowance` reverts when any of
the three limits is zero (`:290-292`), checks the per-tx cap (`:293`), rolls the period (`:294-297`)
and checks the per-period cap (`:298-300`). `setRelayLimits` refuses a period over 30 days or a per-tx
cap above the per-period cap (`:318-319`). This is the only path whose limits are enforced on chain
and cannot be bypassed by a misconfigured caller.

**5. `submitDormancyProof` — disabled.** [CODE] The body is
`revert RewardDistributor_LegacyPathDeactivated()` (`:487`), kept so old tooling fails loudly.

**The rate-limited public path.** `DormancyRewardController.mintReward` is the one claim path with
real epoch caps, but epochs advance lazily inside the call (`:159-165`), so a gap does not accumulate
allowances. `maxRewardGlobalPerEpoch` bounds total issuance: per-wallet and per-chain caps can be split
across wallets and chain IDs (`:51-53`), and 0 blocks minting.

### 1.4 What actually controls inflation

Three things: `maxMintSupply` (lifetime ceiling), each pool's `rewardRatePerSecond` (the flow), and
which privileged keys exist (relay, SP1, bridge). Only the second is a per-pool budget, and it has no
expiry: `setRewardRate` (`DeadCoinStakingPool.sol:411`, `ResurgeStakingPool.sol:408`) sets a
rate with no end time and no accumulated-budget check, so emission continues until the rate changes,
the pool is paused, or the distributor ceiling is hit. **A published budget is a governance
commitment, not a contract guarantee.**

---

## 2. Published emission schedule proposal [RECOMMENDATION]

### 2.1 Unit and formula

Rates are RESURGE wei per second (18 decimals), exactly what `setRewardRate` stores
(`DeadCoinStakingPool.sol:60`, set at `:411`). For budget `B` over `D` seconds: `rate_wei_per_second = B × 1e18 ÷ D`.
Use 365 days = **31,536,000 seconds** for a year and 90 days = **7,776,000 seconds** for a quarter.

### 2.2 Worked example: 50,000,000 RESURGE over 12 months

```
50,000,000 × 1e18 ÷ 31,536,000 = 1,585,489,599,188,229,325 wei/s  (rounded down)
```

That is **1.585489599 RESURGE/s**, or 136,986.30 per day. Backwards:
`31,536,000 × 1.585489599 = 50,000,000.0`, the budget plus rounding dust. If the pool sits empty,
`_rewardPerToken` returns the stored value (`DeadCoinStakingPool.sol:158`), so an empty pool wastes
its budget rather than overspending it.

### 2.3 Proposed Year-1 schedule [RECOMMENDATION]

| Pool | Budget (RESURGE) | Period | Seconds | Rate (RESURGE/s) | Rate (wei/s) | Budget/day |
|---|---|---|---|---|---|---|
| RESURGE native pool | 31,536,000 | 12 months | 31,536,000 | 1.000000000 | 1,000,000,000,000,000,000 | 86,400.00 |
| Dead-coin Pool A | 50,000,000 | 12 months | 31,536,000 | 1.585489599 | 1,585,489,599,188,229,325 | 136,986.30 |
| Dead-coin Pool B | 20,000,000 | 12 months | 31,536,000 | 0.634195840 | 634,195,839,675,291,730 | 54,794.52 |
| Dead-coin Pool C | 10,000,000 | 12 months | 31,536,000 | 0.317097920 | 317,097,919,837,645,865 | 27,397.26 |
| **Year-1 total** | **111,536,000** | — | — | — | — | — |

Year-1 issuance of 111,536,000 is **22.3%** of `maxMintSupply` (500,000,000). The native-pool rate is
the value the deploy script uses (`scripts/deployResurgenceProtocol.js:91`) and is marked [CODE]; the
dead-coin rows and placeholder names are recommendations.

The table is at **base boost** and assumes 1 RESURGE/s for the full year. Two corrections:

- If Phase 0 runs at 0.25/s for 14 days and then 1/s, the native total is 30.6288M (Year-1 total
  110.6288M); if it stays 0.25/s, the native total is 7.884M. **The live testnet now runs 0.25/s
  with `maxBoostBps=10000`** (2026-12-14 governance execution); the 1/s deploy default is not the
  launch rate.
- At the 3× boost cap the native pool can mint 94.608M, so the worst case is **174.608M
  (34.9% of maxMint)**, not 111.5M. Either launch with `maxBoostBps=10000` until a budget reserves
  the 3× case, or publish 174.6M as the maximum. Do not describe 111.5M as the maximum. The testnet
  launch uses the 1× cap; a 3× launch requires a separate budget vote.

### 2.4 How a budget maps to `setRewardRate`

1. `StakingPoolManager.addStakingPool(deadCoin, initialRatePerSecond, timelock, treasury)`
   (`StakingPoolManager.sol:148`) deploys the proxy, authorizes it in the distributor (`:185`) and
   sets the initial rate (`:189`) in one `TIMELOCK_ROLE` call — the vote that admits a pool also
   sets its first rate.
2. Later changes go through `StakingPoolManager.setRewardRate(deadCoin, newRate)` (`:197`), which
   forwards to the pool's `setRewardRate` (`DeadCoinStakingPool.sol:411`). Both are `TIMELOCK_ROLE`,
   and the pool's setter works even while the pool is paused so governance can zero a retired rate.
3. The native pool uses `ResurgeStakingPool.setRewardRate` (`:408`) with `RATE_SETTER_ROLE` (`:47`),
   which the deploy script grants only to the timelock (`:148`).
4. Convert with the formula, round **down**, and record both budget and exact rate in the proposal so
   reviewers can recompute it.

### 2.5 Multipliers that can exceed a published rate

- **Oracle multiplier**: `getEmissionMultiplier` returns 10,000–20,000 bps
  (`RewardDistributor.sol:442-457`), applied to the dynamic rate (`StakingPoolManager.sol:397`) when
  `dynamicRateEnabled` is true. That flag is false after initialization (`:120`). If enabled, an
  effective rate can be **2× the published rate**: keep it off for v1 or halve the published rate.
- **Per-user boost** (up to 3×) is minted, not transferred (`ResurgeStakingPool.sol:143`, `:285-286`),
  so it consumes `maxMintSupply`. Budget for it explicitly **or launch with `maxBoostBps=10000`**
  until the 3× reserve is voted.

### 2.6 How governance should record a budget [RECOMMENDATION]

There is no budget object on chain, so bind an off-chain record to the on-chain action:

1. Publish a proposal document with: dead coin address and symbol, evidence hash for admission, budget
   in RESURGE, start and end timestamp, duration, the computed `ratePerSecond` in wei, the exact
   `setRewardRate` calldata, and the review date.
2. Put the same fields in the proposal description and in a JSON file here whose hash is quoted in the
   description, so it is reproducible.
3. Add a timelock-scheduled `setRewardRate(pool, 0)` at the end of the window; without it the rate never
   stops (section 1.4).
4. Alert on cumulative issuance per pool from `TokensMintedAndDistributed`
   (`RewardDistributor.sol:137`): warn at 80% of budget, treat 100% as a breach whether intended or not.

---

## 3. Pool admission rules [RECOMMENDATION]

A vote that adds a dead coin must answer every question below and publish the answers with the
evidence hash. The on-chain call alone is not a record of diligence.

| # | Question | Why it matters | If the answer is bad |
|---|---|---|---|
| 1 | Plain ERC-20: standard `transfer`/`transferFrom`, no fee on transfer, no rebasing, no hook, no pausable or blacklist? | `_stakeInternal` now measures the balance delta and reverts `FeeOnTransferNotSupported` when it differs from `_amount` (`DeadCoinStakingPool.sol:189`). So a fee-on-transfer token cannot be staked at all, and a token that starts charging a fee later bricks staking for every holder. | Reject. |
| 2 | Can supply be expanded — open `mint`, owner mint, upgradeable issuer? | A token anyone can mint is a free unlimited stake: mint, stake, take the pool's whole emission. | Reject, or cut the rate until farming is not worth the gas. |
| 3 | Actually dead — no team activity for 6+ months, price down ≥ 95% from peak, or no working market? | This is the protocol's premise; if it still trades, the "dead coin" story and the exit desk price both break. | Defer for more evidence. |
| 4 | Any liquidity or market left, and what does it decay to? | If holders cannot sell, staking is the only use and emissions are the only value transfer. | Document it; never advertise a USD yield. |
| 5 | Holder distribution — count, top-10 share, insider share? | One dominant holder turns the pool into a private emission stream. | Reject if the top holder can capture most of the rate. |
| 6 | Safe to hold for years — owner privileges, proxy admin, hidden mint, honeypot, upstream exploit? | Staked tokens sit in the pool indefinitely; an issuer who can drain or freeze harms stakers, not just sellers. | Reject. |
| 7 | Evidence published and hashed, with sources and the date checked? | Makes the vote reproducible and lets the guardian delist fast when facts change. | No vote without a hash. |
| 8 | Budget, rate, duration, review date and kill criterion stated? | A pool without a budget is an unbounded claim on `maxMintSupply` (section 1.4). | No vote without a budget. |

**Recommended maximum concurrent pools: 10 at launch, 25 at steady state, never above 50.** The 50
ceiling is not arbitrary: `applyDynamicRateAll` iterates at most the first 50 supported coins
(`StakingPoolManager.sol:418`), and `batchStake` / `batchClaimRewards` cap at 50 items (`:307`, `:325`).
Past 50 pools, dynamic-rate maintenance silently stops touching the rest.

**Gap to close.** `addStakingPool` has no evidence-hash parameter (`:148`), so a staking-pool
listing has no on-chain evidence record — unlike the exit desk's
`DeadTokenRegistry.listToken(token, evidenceHash)` (`DeadTokenRegistry.sol:85-97`). Until an upgrade
adds the field, the proposal description is the only record; adding one is recommended.

---

## 4. Launch bootstrap plan [RECOMMENDATION]

### 4.1 Preconditions — all true before the first pool opens

| Precondition | Source | How to verify |
|---|---|---|
| External audit complete | `TODO.md` Phase D | Report published; findings fixed or accepted in writing. |
| Timelock delay ≥ 2 days | `TODO.md` Phase B; `scripts/exitDesk/params.arbitrum.js:67` uses `2 * DAY` | `getMinDelay() >= 172800`. The deploy script floors mainnet at 2 days through `resolveTimelockDelay` (`scripts/deployResurgenceProtocol.js:28`, floor at `scripts/lib/timelockDelay.js:15`) and raises a too-low `TIMELOCK_MIN_DELAY` with a warning (`:62-70`); testnets stay short. |
| Relay path off | fails closed when limits are unset (`RewardDistributor.sol:290-292`) | No `RELAY_MINTER_ROLE` holder; all three relay limits 0. |
| SP1 path off | needs verifier + role holder (`:513-514`) | No `SP1_VERIFIER_ROLE` holder and `sp1RewardAmount == 0`; the live verifier is set for the zk path, but the direct path is off. |
| Bridge path off | needs an authorized receiver | `authorizedBridges` empty; no hub `CrossChainReceiver`. |
| Non-EVM caps decided | controller defaults to 1M/epoch (`DormancyRewardController.sol:152`) | Set `maxRewardGlobalPerEpoch` explicitly; set registry zk reward per chain or zk claims revert (`LegacyClaimRegistry.sol:404-406`). |
| Dynamic rate disabled | false after init (`StakingPoolManager.sol:120`) | `dynamicRateEnabled() == false`, or halve published rates. |
| Monitoring live | `TODO.md` external gates | Tenderly, Defender and Forta imported; a mint above budget pages a human. |
| Fee and treasury confirmed | `protocolFeeBps` 1000 (`DeadCoinStakingPool.sol:134`) | Treasury is the DAO multisig; fee disclosure shipped (section 5). |
| Frontend labels audited | `TODO.md` Phase C ("no USD APR") | No USD-denominated yield anywhere (section 6). |

### 4.2 Phased ramp

| Phase | Timing | Pools open | Rate / budget | Gate to next phase |
|---|---|---|---|---|
| 0 — bootstrap | Week 0 | Native RESURGE pool only, reduced rate | 0.25 RESURGE/s = 7,884,000/yr (25% of the 1 RESURGE/s deploy default; do not ship the 1/s default on mainnet) | 14 days, no incident, claims work, monitoring clean |
| 1 — first dead coin | Weeks 1–13 | Native + 1 dead-coin pool | 5,000,000 over 90 days = 0.643004115 RESURGE/s = 55,555.56/day | 30-day review (4.3) passes |
| 2 — small basket | Weeks 14–26 | Up to 4 pools | Half of each Year-1 budget for the first quarter | Two consecutive reviews pass |
| 3 — steady state | Week 27+ | Up to 10 pools | Section 2.3 budgets, quarterly review | Annual re-vote per pool |

Phase-1 arithmetic: `5,000,000 × 1e18 ÷ 7,776,000 = 643,004,115,226,337,448 wei/s`, i.e.
`0.643004115` RESURGE/s and `55,555.56` per day. Over 90 days that is 5,000,000 RESURGE, about 1% of
`maxMintSupply`.

### 4.3 The 30-day review [RECOMMENDATION]

Read these from on-chain events, not dashboards: cumulative minted per pool from
`TokensMintedAndDistributed` against budget (warn 80%); the largest staker's share of each pool (if one
address takes most of it, cut the rate); treasury fees from `ProtocolFeePaid`
(`DeadCoinStakingPool.sol:96`) against emissions (a tiny fraction in Year 1 — say so); unique stakers and
whether a large balance came from a mint; and whether the dead coin became valuable again (then pause).

**Kill criteria** — set that pool's rate to 0 in the same week if emission exceeds budget by more than
5%, one staker holds more than half the pool, the issuer regains mint or freeze power, or claims fail
for over 24 hours.

### 4.4 Bootstrap premint vesting [RECOMMENDATION]

The 1,000,000 RESURGE bootstrap premint (0.1% of the 1B cap) was minted at deployment; 990,000 of
it is now in `ResurgeVesting`, an OpenZeppelin `VestingWalletCliff`, with:

- a **four-year linear vest** and a **one-year cliff**;
- the **timelock/treasury** as owner and beneficiary;
- **non-revocable** terms (no admin path returns the tokens);
- a delegation hook so the locked tokens can vote **without leaving custody**.

The premint is already part of `totalSupply`; vesting changes custody, not issuance. The testnet
rehearsal moved the full 990,000 into `ResurgeVesting` at
`0xC72576ba6f4B3032B9D5ed613026dDBd4781f291` and delegated its votes back to the bootstrap signer
so the fast-cycle testnet governance keeps working (fund tx
`0x82b7cd1f4238d26bc131fa69923e95360cf9620ffe7a11ddd10c4457da1f3671`). That gives the signer
990,000 of 1,002,916 votes (98.7%) — a testnet convenience, not a mainnet model. The mainnet
deployment repeats this with the production treasury as beneficiary and a governance-controlled
multisig/timelock as delegate.

### 4.5 Dormancy bounty model [DECIDED 2026-12-14]

ZK dormancy claims are a **bounty**, not an owner distribution. The first valid claim for a source
wallet receives the fixed RESURGE reward; the claimant does **not** receive the dormant wallet, its
assets, custody, or ownership. This is intentional: the protocol targets abandoned or lost-key
wallets, so requiring a source-key signature would exclude the core case. The owner-signed
`SignatureDormancyProof` (type 4) remains available for owners who can sign.

Product and legal requirements:

- UI label: **“Dormancy bounty — first valid claim wins”**; show the fixed reward, never the
  dormant wallet's balance, and state that claiming does not transfer the dormant coins.
- Terms: no assignment of the dormant assets; the reward is protocol tokens; sanctions and legal
  review apply to the recipient.
- One claim per source wallet; the fixed reward and epoch caps bound abuse.
- If an owner-only mode is ever required, add a separate claim type/allowlist; do not change the
  bounty path.

---

## 5. Treasury fee disclosure

### 5.1 What the fee is, where it is taken

**The fee is 10% by default** [CODE]: `protocolFeeBps = 1000` in `DeadCoinStakingPool.initialize`
(`DeadCoinStakingPool.sol:134`). The hard cap is 30% (`3000` bps): `setProtocolFee` reverts above it
(`:430`). It is taken **at claim time** from rewards earned on a dead-coin pool, never from
principal and never at stake time.

| Function | Fee taken? | Code |
|---|---|---|
| `claimRewards` | Yes | `DeadCoinStakingPool.sol:238` |
| `claimRewardsFor` (batch, via manager) | Yes | `:267` |
| `claimAndRestakeTo` | Yes | `:300` |
| `bridgeClaim` (CCIP) | Yes, only when the pool can mint locally | `:336` |
| `bridgeClaimRelay` (BaaLS relay) | Yes, only when the pool can mint locally | `:366` |
| `ResurgeStakingPool.claimRewards` | **No fee** | `ResurgeStakingPool.sol:291` |
| `ResurgeStakingPool.claimAndRestake` | **No fee** | `:307` |

The spoke bridge paths skip the fee when the pool's distributor is a stub, because
`_canMintLocalRewards()` returns false (`DeadCoinStakingPool.sol:211`); the whole reward is
bridged. Deliberate, but the effective fee is 0% on those paths until the spoke is wired to a real
distributor.

### 5.2 Where the fee is booked

The fee is **minted**, not transferred, recorded as
`ProtocolFeePaid(address indexed pool, address indexed treasury, uint256 amount)`
(`DeadCoinStakingPool.sol:96`; emitted at `:255`, `:285`, `:321`, `:355`, `:382`). The treasury gets
`fee` via `mintAndDistribute(treasury, fee)` and the user gets `rewards - fee` via a second call.
**Total minted for a claim is still `rewards`**: the fee redirects 10% of each claim to the treasury,
so it does not change net issuance. A disclosure calling it deflationary is wrong.

### 5.3 Plain-English disclosure users should see [RECOMMENDATION]

> **How claiming works.** When you claim rewards from a dead-coin pool, 10% of the RESURGE you earned
> goes to the protocol treasury and 90% goes to you. The fee is charged on rewards only — never on the
> tokens you staked, and never when you unstake. The rate is capped at 30% by the contract and can only
> change through a timelock vote, which takes at least the timelock delay. Rewards from the RESURGE
> staking pool have no treasury fee: you receive 100%. Rewards are paid in RESURGE, not in dollars;
> their dollar value is not fixed and is not promised.

A `ProtocolFeeNotice` component rendering this wording now exists
(`frontend/src/components/ProtocolFeeNotice.tsx`, constants in `frontend/src/lib/fees.ts`) and is mounted
in the claim modal (`ClaimModal.tsx:68`), the docs page and the treasury page. The claim modal shows
pending rewards plus this notice; showing the computed split (`earned`, `fee`, `you receive`) directly
is not implemented yet — treat that as a follow-up recommendation, and link `protocolFeeBps`/`treasury`
on the explorer when added. Avoid "performance fee on your stake", "cut of your principal", "10% APY reduction"
and any USD net figure: there is no USD price feed in the claim path.

---

## 6. Known economics open questions

- **[OPEN] Buyback and securities risk.** `ExitDesk` sends half of its fees to `BuybackBurner`, which
  buys RESURGE and burns it (`BuybackBurner.sol:171-182`). `docs/exit-desk-launch-values.md` requires a
  lawyer's answer before any deploy; nothing here assumes one.
- **[OPEN] No USD-denominated yields.** The current pool cards show rewards directly as RESURGE per day
  shared by all stakers (`frontend/src/components/PoolCard.tsx`), with no USD-denominated yield; the older
  `formatAPR`/`Token APR` helpers remain in `frontend/src/lib/utils.ts` but are unused. Keep dead-coin TVL
  unpriced and avoid presenting a token-denominated percentage as a return. Phase C forbids USD APR.
- **[OPEN] Free staking and sybil farming.** A dead coin costs almost nothing, there is no minimum
  stake, and `_rewardPerToken` divides by `totalStakedSupply` (`DeadCoinStakingPool.sol:158`), so
  the first staker of an empty pool receives the whole per-second stream. Emission is not tied to
  anything of value; pool admission (section 3) is the only mitigation without a contract change.
- **[OPEN] Boost and oracle multiplier are unbudgeted.** Boost up to 3× per user
  (`ResurgeStakingPool.sol:143`) and the oracle multiplier up to 2× (`RewardDistributor.sol:442-457`,
  applied only when `dynamicRateEnabled` is true) both draw on `maxMintSupply` outside any published
  pool budget (`StakingPoolManager.sol:120`, `:397`). Decision needed: launch with
  `maxBoostBps=10000`, or publish the 3× reserve (174.6M worst-case Year 1). The live testnet max
  boost is now 10,000 bps (1x) and native rate 0.25/s after the 2026-12-14 governance execution; the
  oracle multiplier is off. A 3× launch requires a separate budget vote.
- **[OPEN] No link between fee revenue and buyback size.** The desk's $50 per-buy cap and hourly interval
  (`scripts/exitDesk/params.arbitrum.js:59-60`) bound the burn; nothing ties it to emission or to RESURGE
  price, and buys cannot run until a market and a written price source exist.
- **[OPEN] Non-EVM claim caps are the real issuance brake.** The contract default is 1,000,000 per
  7-day epoch (`DormancyRewardController.sol:152`), ~52M/yr at best; the live testnet is
  50,000/day (~18.25M/yr max if fully exploited); the mainnet proposal is 25,000/week (~1.3M/yr).
  Epochs only advance on claims (`:159-165`). Decide the value explicitly rather than inheriting
  the default.
- **[OPEN] Stakers have no claim on revenue; only inflation.** Whether that is acceptable is a
  governance question, not a bug. The legal characterization of RESURGE itself is not addressed here.
- **[OPEN] Testnet governance is centralized.** The bootstrap signer controls 98.7% of votes via the
  vesting delegation. Mainnet must delegate to a governance-controlled multisig/timelock; do not
  carry the testnet delegation model forward.
