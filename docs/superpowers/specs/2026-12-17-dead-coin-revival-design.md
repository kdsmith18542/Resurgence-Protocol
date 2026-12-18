# Dead-coin revival — decisions and design direction (2026-12-17)

> **Status: Part 1 (decisions) approved by the project owner on 2026-12-17. Part 2 (build design)
> drafted and builder-checked 2026-12-17, owner decisions folded in; **approved by the owner 2026-12-17**.** After approval the
> next step is a plan via `superpowers:writing-plans`. Do not start contract work before then.

## Why

The zk dormancy bounty (claim type 8) was removed on 2026-12-17 (PR #11; testnet upgrade executed
2026-12-18 00:27 UTC, see `docs/testnet.md`). It paid anyone who showed that *someone else's*
wallet had gone quiet. That rewarded watching other people's coins, worked against returning
owners, and could be farmed without holding anything.

The replacement keeps the protocol's premise (giving dead coins a second life) but changes the
unit and the payee:

- **The unit of "dead" is the coin or chain, not a wallet.**
- **Only holders who prove control get paid**, by burning, locking, depositing to the vault, or
  signing a challenge (the claim types that remain in `LegacyClaimRegistry` and the ERC-20 path in
  `DeadCoinStakingPool`).

## Goals

- Something more than a swap: holders have reasons to commit over time and act together.
- RESURGE gets real uses (listing votes, mechanism choice, listing stakes) so rewards are worth
  holding.
- The treasury can pay for hosting and frontend work without depending on selling RESURGE.
- Every rule that moves value is enforced on chain and covered by the audit.

## Non-goals

- Paying anyone for observing wallets they don't control (the removed bounty).
- Random draws, raffles or prizes of any kind.
- Promising, projecting or marketing a RESURGE price rise.
- A new chain of our own (see "Bridging and an own L1" below).

## Anti-goals (would be a failure even if it works)

- A coin's community voting itself a custom, outsized reward rate.
- Sybil farming: splitting coins across wallets to get more.
- A dead coin's market price feeding reward amounts (thin markets are easy to pump).
- Emission without a budget (see `docs/economics.md` §1.4: a pool rate has no end and no budget check).

## Decisions

### 1. Build approach: one contract release, audited together

The owner chose to build everything as one contract release added to the audit scope, accepting
that this reopens the audit freeze and ships later ("this is going to take time regardless").
Considered and rejected: a phased release (off-chain first, contracts later) and off-chain only
(nothing enforces the rules).

### 2. What makes a coin eligible

A coin is listed by governance with a published, hashed evidence record, reusing the exit desk's
`DeadTokenRegistry.listToken(token, evidenceHash)` pattern rather than a second registry. Eligibility
follows the existing admission rules (`docs/exit-desk-launch-values.md` "Which tokens qualify" and
`docs/economics.md` §3), judged on objective signals over 6–12 months: transfer/new-address activity
(EVM) or block production and hashrate (non-EVM), liquidity and delistings, team or development
activity, holder distribution. Off-chain signals (delistings, dev activity) support a listing; they
don't decide it alone. Closes the gap noted in `economics.md` §3: staking-pool listings get an
evidence hash too.

### 3. Mechanism presets, chosen per coin by vote

Governance picks one preset per coin from a fixed menu, plus a tier (decision 4). Each preset has
its own audited rules and hard caps; governance cannot set custom numbers per coin. The presets:

| Preset | What the holder does | What they get |
| --- | --- | --- |
| **Burn, then stream** | Burns the coin on day one; picks a lock of 1–12 months. | RESURGE streamed over the lock; longer locks earn a multiplier up to a hard cap. Leaving early forfeits the unpaid rest, which returns to that coin's pool for holders who stayed. |
| **Lock as a hedge** | Locks the coin instead of burning it. | A smaller reward than burning. If the coin revives, the holder can take it back by forfeiting what hasn't been paid. Burning earns more because it is final. |
| **Revival rounds** (social layer) | Holders of one coin work toward shared milestones, e.g. 5%, 10%, 25% of supply burned. | Each milestone unlocks a bigger budget for that coin's whole group. Combines with either preset above. |
| **Burns become a voice** (governance layer) | Burning a listed coin. | Listing points that count only in listing votes, plus a public signal on the Graveyard page (decision 3a). |

### 3a. Burns become a voice: listing votes only, plus a public signal (decided 2026-12-17)

- Burns earn **listing points** that count **only in listing votes** (which coin is listed next).
  Treasury spending, minting, parameters and upgrades stay RESURGE-only through the existing
  Governor. Reason: dead coins are cheap, so burns must never buy power over the treasury or mint.
- Points are **per coin and capped**, so one coin's community can't swamp the others.
- The Graveyard page also shows burns as a **public signal** of demand (e.g. "12,000 holders burned
  for XYZ's revival").

### 3b. Pledges for candidates; shortlist, then RESURGE confirms (decided 2026-12-17)

Without this, only listed coins can be burned, so only already-listed communities would earn points
and a candidate's own holders would have no say (the same gap exists if RESURGE alone were the vote).

- **Pledges.** Holders of a candidate coin lock some of it in escrow to pledge for its listing.
  Pledges earn listing points and show on the Graveyard page ("ABC: 3,100 holders pledged 4% of
  supply").
- **If listed:** each pledge becomes that holder's first position under the coin's preset
  (burn-then-stream or lock-as-hedge).
- **If not listed by a deadline** (proposed 90 days): pledgers get their coins back in full.
- **Listing flow:** the candidates with the most pledges form a **shortlist**; **RESURGE holders
  confirm** which shortlisted coins are listed, through the existing Governor. Candidate
  communities show demand with coins at stake; RESURGE holders keep the final say and the budget.
- Points from burns of listed coins (3a) also count toward the shortlist, capped per coin.
- Open: shortlist size and period, how pledge points and burn points are weighted, pledge minimums,
  and how BTC/DOGE holders pledge (timelocked outputs proven through the claim pipeline).

### 3c. Dormancy-weighted listing points: proof as power (decided 2026-12-17)

Listing points (pledges and burns that feed the shortlist) are weighted by how long the
**pledger's own coins** sat unmoved. Owner's reasoning: holders who hold instead of selling tend to
be better, safer stakers and voters. It also blocks buying a dead coin cheaply and pledging it the
next day to swing the shortlist. It stays within the holder-proof rule: you prove your own
patience, never anyone else's dormancy.

| Unmoved for | Weight |
| --- | --- |
| under 3 months | 0.1x |
| 3–12 months | 0.5x |
| 1–3 years | 1x |
| 3+ years | 2x (cap) |

- **UTXO coins:** each pledged output's age comes from the block it was last moved in, proven by
  ChronoNode (decision 5a).
- **ERC-20 tokens:** no per-coin age, so use snapshots: the age bucket is the oldest snapshot
  (3, 12, 36 months ago) at which the wallet held at least the pledged amount, taking the minimum
  balance across that snapshot and now. Needs archive-node reads for the snapshot blocks.
- The weight caps at 2x and points stay capped per coin, so one old whale can't dominate.
- **Applies to listing points only.** Rewards stay pro rata by amount, so newer holders still earn
  normally; only their say is smaller.

### 4. Reward basis: per-coin epoch budget, split pro rata

Each listed coin gets a RESURGE budget per epoch set by its tier. Holders who burn or lock in that
epoch share it in proportion to the amount they proved. The tier comes from a snapshot taken at
listing time (e.g. historical peak market cap or holder count), so later price games don't change
it. No price oracle for the dead coin. Rejected: pricing by the dead coin's market (manipulable) and a
flat amount per wallet or claim (sybil farming). Lock multipliers and milestone bonuses are paid
inside the coin's capped budget, never on top of it. This maps onto the per-wallet / per-chain /
global epoch caps `DormancyRewardController` already has (testnet: 10k / 20k / 50k per 1-day epoch).

### 4a. Tiers from pledge strength (decided 2026-12-17)

A listed coin's tier follows the **dormancy-weighted pledges** it gathered before listing (decision
3c). RESURGE holders confirming the listing can **lower the tier but not raise it**. No price data.
Rejected: peak market cap snapshot (third-party price history; says little about remaining holders)
and holder count (easy to inflate; fuzzy on UTXO chains).

| Tier | Budget per 90-day season |
| --- | --- |
| Tier 1 | 1,000,000 RESURGE |
| Tier 2 | 2,500,000 RESURGE |
| Tier 3 | 5,000,000 RESURGE |

For scale, `docs/economics.md` §4.2 plans 5,000,000 over 90 days for the first dead-coin pool.
Pledge thresholds per tier are open.

### 4b. Approved defaults (decided 2026-12-17)

All rewards below are paid **inside** the coin's season budget, never on top of it.

| Area | Setting | Default |
| --- | --- | --- |
| Listing | Tier thresholds (dormancy-weighted pledge points as a share of circulating supply) | under 1% not eligible; 1% Tier 1; 5% Tier 2; 10% Tier 3 |
| Listing | Shortlist | monthly round; top 3 candidates go to the RESURGE vote |
| Listing | Pledge deadline | 90 days, then returned in full |
| Rewards | Burn, then stream: lock | 1–12 months, holder's choice |
| Rewards | Burn, then stream: multiplier | 1.0x at 1 month rising linearly to 2.0x at 12 months (cap) |
| Rewards | Early exit | forfeits the unpaid rest to that coin's pool |
| Rewards | Lock as a hedge | earns half of burning |
| Rewards | Revival milestones | 5%, 10%, 25% of supply burned or locked (locks count half) |
| Rewards | Milestone step-ups | +10%, +25%, +50% to the coin's season budget (hard ceiling 7.5M for Tier 3) |
| Launch | Launch boost | 1.5x on minted rewards for the first 8 weeks after mainnet, then ends; funded from the reward budget and written down in advance |

### 5. Listing stake opens a coin for pledges (decided 2026-12-17)

Anyone can put a coin from the screener on the pledge board by staking RESURGE. The stake is
**refunded once the coin reaches the shortlist** and **kept by the treasury if it gets no traction by
the pledge deadline**. It keeps junk off the board, rewards whoever spots a good candidate, and the
screener's "Propose" button becomes **"Open for pledges"**. Opening is free during a launch window of
about 4–6 weeks. Stake amount and exact window are open. (Rejected: staking only at the final vote,
which lets the board fill with junk; no stake, which loses the treasury income and the spam filter.)

### 5a. ChronoNode as the evidence, screener and proof source for UTXO coins (2026-12-17)

For Bitcoin-style chains, ChronoNode's indexed data is used at the **coin level**, never to pay
anyone for watching wallets:

- **Eligibility evidence:** share of supply unmoved for 1/2/5 years, transaction and active-address
  trends, block production and difficulty. A ChronoNode report, signed with the operator key BaaLS
  already allowlists and cross-checked by the second indexer (prlt-vps, existing two-indexer
  evidence tooling), is the evidence a listing vote hashes.
- **Screener data** for UTXO coins comes from the ChronoNode API.
- **Pledge and burn proofs:** pledge = timelocked output, burn = provably unspendable output,
  indexed by ChronoNode and carried to the hub by the claim pipeline (BaaLS), like the existing
  vault/burn/lock claims.

Limits: ChronoNode doesn't index ERC-20s (use chain RPCs and the subgraph); each chain needs a node,
and full history may be hard to get for some dead chains.

### 6. Dead-coin screener and watchlist ("Graveyard") on resurge.cc

One page with two tabs: **Candidates** (coins that may qualify) and **Listed** (the revival board:
milestone progress per coin). It shows public signals such as last activity, 30-day volume,
liquidity, delistings, holders, and how many users watch the coin. Users can watch a coin, and a
"Propose" button prefills a governance listing proposal with the evidence record.

```
Graveyard        [Candidates] [Listed]
Coin   Last active  Volume 30d  Holders  Watchers
XYZ    14 mo ago    $120        8,400    212   [Watch] [Propose]
```

The frontend is a static export (Next.js 15, wagmi v2) served by Caddy from `/var/www/resurge`, so
screener data needs a source outside the browser bundle: a periodic job writing a JSON file, or the
subgraph for listed coins. The data sources (CoinGecko/CMC APIs and their terms, chain RPCs, BaaLS
and ChronoNode for BTC/DOGE) are open.

### 7. Premint: split between treasury operations and vesting (decided 2026-12-17)

The 1,000,000 RESURGE bootstrap premint funds the treasury. On mainnet it is **split**:

- **20% (200,000 RESURGE) operations fund**, held by the treasury (timelock/DAO) without vesting
  and spent only through governance proposals: hosting, frontend work and other operating costs.
  Every payment is public and voted on.
- **80% (800,000 RESURGE)** stays in `ResurgeVesting` on the current terms: four-year linear vest,
  one-year cliff, non-revocable, timelock/treasury as owner and beneficiary.

This resolves the conflict that the one-year cliff left nothing for year-one costs. Testnet keeps
its rehearsal (990,000 vesting, votes delegated to the bootstrap signer); mainnet needs a
governance-controlled delegate (existing readiness gate). `economics.md` §4.4 and the mainnet
deploy and vesting scripts need updating to the split when this is built.

**Launch boost comes from the reward budget, not the premint.** The premint is small next to
emissions: the first planned dead-coin pool alone emits 5,000,000 over 90 days from the 500M
`maxMintSupply` budget. So the launch boost is a time-limited multiplier on minted rewards (for
example 1.5x for the first 8 weeks, with a fixed end) inside the existing caps and budgets.

**Practical note:** RESURGE only pays dollar bills once a RESURGE/ETH market exists. Until then,
early hosting is out of pocket or paid from exit desk fees, which are taken in USDC.

### 8. RESURGE utility: required in many places (decided 2026-12-17)

Owner's aim: RESURGE should be *needed* to take part, not just held. Uses:

- **Governance:** the only vote on which shortlisted coins are listed and with which preset and tier
  (decision 3b), plus treasury, parameters and upgrades.
- **Listing stake:** required to open a coin for pledges (decision 5).
- **Exit desk fees in RESURGE at a discount** (about 20% off); RESURGE paid as fees is burned.
- **Holding RESURGE raises dead-coin rewards:** staking RESURGE in the native pool raises the
  holder's share of a dead coin's season budget, up to a cap (proposed 1.25x). Inside the coin's
  budget, so no extra minting; the cap limits how much large holders gain.
- **Priority on the pledge board:** staking more RESURGE when opening a coin ranks it higher on the
  Graveyard page.
- **Excluded:** sharing protocol revenue with holders or stakers (securities risk; the exit desk
  already rules it out).

Treasury income that doesn't depend on selling premint: forfeited listing stakes, the 10% pool
protocol fee, and the exit desk's USDC fee share.

### 9. Bridging and an own L1

- Keep Arbitrum as the one home with deep liquidity. Bridging moves tokens, it doesn't add value,
  and every extra chain splits liquidity. The CCIP route rehearsed to Base Sepolia stays available
  for later. Users come from listed coins' communities, not from bridges.
- No own PoW L1 for now (the owner's instinct too): it would split users and liquidity, and a small
  PoW chain is easy to 51%-attack. If ever built, RESURGE stays canonical on Arbitrum and the L1 is a
  utility layer.

### 10. Legal constraints on the design

Not legal advice; for the counsel already on the readiness list (`mainnet-evidence-pack.md` §9).

- No randomness anywhere: rewards come from a fixed public formula, which removes the "chance"
  element of a lottery.
- The larger question is whether RESURGE looks like an investment bought for profit from the team's
  work. No price-rise marketing; no USD APR (already a frontend rule).
- Counsel should review the listing stake, the launch boost, burn-for-reward and the exit desk
  buy-and-burn together.

## How this fits what exists

| Existing piece | Role in this design |
| --- | --- |
| `contracts/exitdesk/DeadTokenRegistry` | Listing with evidence hash; extend or share for revival listings. |
| Exit desk (`ExitDesk`, `DeskVault`, `BuybackBurner`) | Coexists: the desk buys dead tokens for USDC; revival burns or locks them for RESURGE. Exit desk "revival windows" (its phase 2, not built) are superseded by this design. |
| `DeadCoinStakingPool` | ERC-20 path; today a rate-based pool without budgets or lock tiers. Likely the base for the presets or replaced by a budgeted pool. |
| `LegacyClaimRegistry` + `DormancyRewardController` | Non-EVM (BTC/DOGE) path with epoch caps; holder-proof claim types remain. Burn on non-EVM chains means provably unspendable outputs; lock means timelocked outputs. |
| `RewardDistributor` | The only minter; all rewards share `maxMintSupply`. New paths must go through it with per-epoch caps. |
| `StakingPoolManager` | Iterates at most 50 pools; listing count must respect it (`economics.md` §3). |
| `ResurgeVesting` | Holds the 80% vesting share of the premint (decision 7); the 20% operations share goes to the treasury. |
| Governance (OZ Governor + timelock) | Listing votes, preset/tier choice, treasury payments. |

# Part 2 — Build design

Calls in this part not taken by the owner are marked **(builder call)**; the owner can override any.

## Revision to decision 2 (builder call)

The revival lifecycle (candidate, pledges, shortlist, listing, seasons) needs state the exit desk's
`DeadTokenRegistry` doesn't have, and that contract is already reviewed. So revival gets its own
registry that **follows the same evidence-hash pattern** (`listToken(token, evidenceHash)`,
guardian pause/delist, timelock-only unpause, forbidden list). `DeadTokenRegistry` is unchanged; a
coin can be listed in either or both.

## New and changed contracts

| Contract | New/changed | Job |
| --- | --- | --- |
| `RevivalRegistry` | new, UUPS | Coin lifecycle and listing points: opening candidates with the listing stake, pledge points, monthly rounds and the shortlist, `confirmListing` (timelock only), pause/delist. |
| `PledgeEscrow` | new, UUPS | Holds ERC-20 pledges; returns them after expiry; converts them into revival positions on listing. Records UTXO pledges from verified proofs (see trust model). |
| `RevivalPool` | new, UUPS | One contract for all listed coins (avoids `StakingPoolManager`'s 50-pool loop limit): burn-then-stream and lock-as-hedge positions, 90-day season budgets, pro-rata accounting, milestones, launch boost, holder boost. The only new mint caller. |
| `RewardDistributor` | config only | Authorizes `RevivalPool` as a staking pool (`mintAndDistribute`). That path has no epoch cap in the distributor (`economics.md` §1.3), so **`RevivalPool` enforces every budget itself** and the invariant tests prove it. |
| `AttesterRegistry` | new, UUPS | Bonded operators, quorum-checked fact attestations, 72-hour challenge window, disputes, slashing and operator rewards (see trust model). Feeds facts to `PledgeEscrow`, `RevivalRegistry` and `RevivalPool`. |
| `ResurgeStakingPool` | changed | Adds checkpointed per-user stake (`stakedAt(user, timepoint)`) so the holder boost reads a past snapshot, not a stake made just before claiming. Storage-layout baseline updated. |
| `ExitDesk` | changed | Accepts RESURGE as a fee asset at a fixed, timelock-set amount about 20% below the USDC fee's value; the whole RESURGE fee is burned (see builder-check answers). |
| `DeadCoinStakingPool` | unchanged | Stays for plain rate-based staking pools. Not upgraded, so its live storage is untouched (open question 10). |

All roles go to the timelock (pause roles also to the emergency multisig); the deployer holds none,
as with the exit desk.

## Coin lifecycle

```
(none) --openCandidate(stake)--> Candidate --monthly round, top 3, >=1% points--> Shortlisted
Candidate/Shortlisted --90 days without listing--> Expired (pledges withdrawable)
Shortlisted --Governor proposal executes confirmListing(coin, preset, tier, evidenceHash)--> Listed
Listed --guardian--> Paused (timelock unpauses) | Delisted (positions keep earning accrued, no new ones)
```

- **`openCandidate(coin, evidenceHash)`** takes the listing stake (builder call: default 5,000
  RESURGE, timelock-settable with a hard max; free for the first 6 weeks after launch). Staking more
  than the minimum ranks the candidate higher on the Graveyard page (decision 8). Refunded when the
  coin is shortlisted; sent to the treasury on expiry without shortlisting.
- **Rounds:** a round closes monthly; anyone can call `closeRound()`. At most 50 open candidates
  per round (builder call) so the top-3 selection has bounded gas. A candidate needs points of at
  least 1% of its circulating supply to be shortlisted.
- **`confirmListing`** is timelock-only, so listing goes through the existing Governor (RESURGE
  holders confirm). The preset is chosen from the menu; the tier must be **at or below** the tier
  its pledges indicate (decision 4a).

## Listing points

- **Pledge points** = pledged amount × dormancy weight (decision 3c). They count toward their own
  candidate and set its indicated tier (pledge points / circulating supply: 1% Tier 1, 5% Tier 2,
  10% Tier 3).
- **Burn points:** burns in a listed coin earn points (amount × the same weight) that the holder
  allocates to any candidate in the current round. Per-coin cap (builder call): one listed coin's
  holders can supply at most 25% of a round's allocated burn points. Burn points rank the shortlist
  but **don't** set tiers.
- **Circulating supply** for each coin is fixed in its evidence record when it is opened (ERC-20:
  `totalSupply` minus known burn addresses; UTXO: from ChronoNode) so it can't be gamed later.
- Points never carry voting power outside listing (decision 3a).

## Rewards (`RevivalPool`)

Each listed coin runs 90-day seasons. A season's budget is:

`tierBudget × (1 + milestoneStepUp) × launchBoost`, with milestone step-ups +10% / +25% / +50%
at 5% / 10% / 25% of supply burned (locks count half), and launch boost 1.5x for seasons, prorated,
in the first 8 weeks after mainnet launch. Hard per-coin ceiling: 7.5M per season (× launch boost
during the window).

The budget streams evenly over the season to active positions, pro rata by **weight**:

- **Burn, then stream:** weight = amount × lock multiplier (1.0x at 1 month to 2.0x at 12 months,
  linear) × holder boost. The position earns for its lock length (spanning seasons). Accrued
  rewards vest linearly to the lock's end (builder call); **early exit** claims the vested part and
  forfeits the rest, which returns to that coin's budget for the next season.
- **Lock as a hedge:** weight = 0.5 × amount × lock multiplier × holder boost. Reclaiming the coins
  before the lock ends forfeits unvested rewards; after the lock ends the holder withdraws coins
  and vested rewards.
- **Holder boost:** 1.0x + 0.25x × min(1, RESURGE staked in `ResurgeStakingPool` at the season's
  start / 10,000) (builder call for the 10,000 reference; cap 1.25x per decision 8).
- Budget with no active weight is not minted and doesn't roll over.
- **Global caps:** at most 10 listed coins at launch (`economics.md` §4.2); a timelock-set global
  per-season ceiling across all coins; everything also under `maxMintSupply`.

## Builder-check answers (2026-12-17)

A fresh reviewer read this design as a builder. Its questions, settled here unless marked for the
owner:

- **Points units (builder call).** All points are in **supply-share units**: amount ÷ the coin's
  circulating supply (from its evidence record) × dormancy weight, in basis points. Ranking, the 1%
  threshold and tiers all use these units, so coins with different supplies and decimals compare
  fairly. Burn points allocated to another candidate keep their units (share of the burner's own
  coin). Burn points **rank** the shortlist but count toward neither the 1% threshold nor the tier.
- **Clock (builder call).** The 90-day deadline runs from `openCandidate`. Shortlisting freezes it
  for up to 30 days while the vote runs. If the vote fails or nobody proposes it within those 30
  days, the coin returns to Candidate with its remaining time, or expires if none is left. The
  stake refund on shortlisting stands: reaching the shortlist already proves real demand. Anyone
  meeting the Governor's proposal threshold can submit `confirmListing`; the Graveyard page
  prefills it.
- **Seasons (builder call).** Seasons are global 90-day calendar periods. A coin listed mid-season
  gets a prorated budget. Every active position shares a coin's budget, including multi-season
  locks (this replaces decision 4's "who burn or lock in that epoch").
- **Minting and forfeits (builder call).** Rewards are minted only when claimed (vested). Forfeited
  amounts were never minted; they are added to the coin's next-season budget and count inside the
  7.5M hard ceiling. Invariant: claimed + still claimable ≤ sum of season budgets including
  forfeits added back.
- **Launch boost (answer).** On top of the tier budget: the season budget and the 7.5M ceiling are
  multiplied by 1.5 during the 8-week window. It counts against the reward budget
  (`maxMintSupply`) and must be written into the emission schedule in advance. Decision 4b's
  "inside the season budget" covers lock multipliers, the hedge ratio and holder boost, not the
  launch boost.
- **Milestones (builder call).** Count only burns and locks made through `RevivalPool`, converted
  pledges included; other burns can't be attributed reliably. Reclaiming a hedge lock lowers
  progress. A reached step-up applies from the next season and is recomputed at each season start,
  so it can fall back if progress falls.
- **Protocol fee (builder call).** `RevivalPool` charges **no** protocol fee: every minted token goes
  to holders. Treasury income comes from forfeited listing stakes, the existing pools' 10% fee and
  the exit desk. Decision 8's "10% pool protocol fee" refers to the existing pools.
- **RESURGE desk fees (builder call).** A fixed per-asset RESURGE fee set by the timelock at about
  20% below the USDC fee's value, so no live price is needed; the **whole** RESURGE fee is burned (a
  small `ExitDesk` change: RESURGE fees skip the treasury/burn split).
- **Pledge conversion on listing (owner decision, 2026-12-17).** When pledging, the holder states
  their choice: burn-then-stream or lock-as-hedge, and the lock length. After the coin is listed
  they have **14 days to confirm or withdraw**; unconfirmed pledges are returned. Nothing is burned
  without the holder's confirmation. A pledger whose stated choice isn't the coin's preset can
  only withdraw.
- **Trust model:** bonded attester network (owner decision, below).

## Trust model: bonded attester network (owner decision, 2026-12-17)

Arbitrum can't see four kinds of fact: **UTXO pledges, burns and locks** (BTC/DOGE-style chains),
**UTXO coin ages**, and **ERC-20 holding ages** (balances at past snapshot blocks). The off-chain
tools already exist: ChronoNode indexes the chains and signs reports with operator keys; BaaLS
checks them against its allowlist and signs an ed25519 attestation; the two-indexer tooling shows
Dedi and prlt-vps agree. What was missing is on-chain trust. `LegacyClaimRegistry` checks one
`DORMANCY_ORACLE_ROLE` signature, so one key can mint, which is why Option A closed that path on
mainnet. (BaaLS PR #30's quorum covers changes to BaaLS's own validator set, not attestations.)

The owner chose a **bonded attester network paid in RESURGE** (rejected: ERC-20 only at launch,
which defers UTXO coins; light-client proofs only, which are costly and weak for dead chains).

- **`AttesterRegistry` (new, UUPS):** operators join by bonding RESURGE (builder call: minimum
  25,000, timelock-set). Each runs ChronoNode, BaaLS and an archive node for ERC-20 ages. The
  timelock admits operators at first; open admission is a later governance decision.
- **Quorum:** a fact counts only when a quorum of bonded operators sign the same EIP-712 fact
  digest, checked on chain (builder call: 2 of 3 at launch, timelock-set, never below 2). Attesters
  sign with secp256k1 keys for cheap on-chain checks; BaaLS's ed25519 signature stays as an
  operational second factor off chain.
- **Challenge window:** an attested fact finalizes after 72 hours (builder call). During the
  window anyone can dispute it by posting a challenger bond (builder call: 10% of the minimum
  attester bond). Pledges, burns and ages take effect only once final.
- **Disputes:** settled by a Governor vote at launch (slow, public, simple). Later, on-chain
  light-client proofs can settle UTXO disputes automatically, so that machinery runs only when
  there's a dispute. Losing attesters are slashed; a losing challenger forfeits their bond (builder
  call: slashed amounts half to the winning challenger, half burned).
- **Rewards:** operators earn RESURGE per finalized fact from a capped per-season budget written
  into the emission schedule (builder call: 250,000 per season across all operators).
- **Replaces the single oracle key** for revival facts. The legacy claim types keep their Option A
  status unless governance moves them onto the attester network too. The attestation resolution
  (`docs/attestation-signoff-resolution.md`) must be revised to name this model before adoption.
- **Launch requirement:** at least **one independent third operator** before mainnet relies on the
  quorum; with only Dedi and prlt-vps the quorum still means trusting the project owner.
- **Known weakness:** until a RESURGE market exists, bonds and node rewards have little real value,
  so the epoch and season caps are the main protection early on.

## Off-chain services

- **Graveyard data job** (builder call): a timer on Dedi next to the operations monitor writes
  `graveyard.json` hourly into the static site. Market data from the CoinGecko public API (within
  its terms, with attribution); ERC-20 activity from chain RPCs and the subgraph; UTXO activity and
  supply ages from the ChronoNode API. Candidates, pledges, points and positions come from new
  subgraph entities.
- **Attester daemon** on each operator: watches pledges, burns and ages via ChronoNode, BaaLS and an archive node, signs EIP-712 fact digests, and submits them. Runs on Dedi and prlt-vps, plus the third operator.

## Frontend

- **Graveyard page** with Candidates and Listed tabs, Watch (local, no account), "Open for pledges",
  pledge, allocate burn points, milestone progress, and the public burn signal.
- **Revival flows:** burn-then-stream and lock-as-hedge position pages showing lock, weight,
  vested and forfeitable amounts; no USD APR anywhere (existing rule).

## Invariants (must have tests, including fuzz/invariant tests)

- Minted per coin per season ≤ its season budget; total per season ≤ the global ceiling; all under
  `maxMintSupply`.
- Sum of claimable + forfeited + paid = minted for each coin.
- Pledges are always withdrawable after expiry or if the coin is delisted before listing.
- Points can't carry power outside listing; a listed coin's burn points never exceed 25% of a round.
- A tier is never above the pledge-indicated tier.
- RESURGE paid as desk fees is burned and lowers `ResurgeToken.cap()`.
- The deployer holds no role; no new contract holds `MINTER_ROLE` on the token.
- A fact takes effect only with a quorum of distinct bonded attesters and after its challenge window.
- Slashing never takes more than an attester's bond; operator rewards per season stay under the cap.

## Rollout

1. Arbitrum Sepolia with DEADTEST and a second test token, full lifecycle including a forfeit and a
   milestone; fork tests against Arbitrum One.
2. Storage-layout baselines for the new and changed contracts; `checkUpgrades.js` green.
3. Add the contracts to `docs/audit-scope.md` and the RFP; re-quote the audit.
4. Counsel review (decision 10) before mainnet, including attester bonds and rewards.
4a. Recruit at least one independent third attester operator.
5. Mainnet with the premint split (decision 7), launch window and boost dates fixed in advance.

## Open questions (for the full design)

1. ~~RESURGE utility~~ Decided 2026-12-17 (decision 8): desk fees in RESURGE, holder boost, pledge-board priority; no revenue share.
2. ~~Burns as a voice~~ Decided 2026-12-17: listing votes only, plus public signal (decision 3a). Pledges + shortlist + RESURGE confirmation decided (decision 3b); numbers in 4b. Still open: weighting of pledge vs burn points, pledge minimums.
3. ~~Premint vesting terms~~ Decided 2026-12-17: 20% operations / 80% vesting (decision 7). Launch boost 1.5x for 8 weeks (decision 4b).
4. ~~Tier menu~~ Decided 2026-12-17: three tiers (1M / 2.5M / 5M per 90-day season) set by pledge strength (decision 4a). Thresholds decided (decision 4b).
5. ~~Listing stake~~ Default 5,000 RESURGE, free for 6 weeks (Part 2, builder call).
6. ~~Lock range, multiplier, hedge ratio~~ Decided (decision 4b).
7. ~~Milestones~~ Decided (decision 4b).
8. ~~Screener data~~ Part 2 "Off-chain services" (builder call).
9. ~~Trust model~~ Bonded attester network (Part 2, owner decision 2026-12-17).
10. ~~`DeadCoinStakingPool`~~ Unchanged; new `RevivalPool` (Part 2, builder call).
11. ~~Audit scope~~ Part 2 "Rollout" step 3.
