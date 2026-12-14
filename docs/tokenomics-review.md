# Tokenomics review — live testnet and mainnet gates

> **Scope:** live Arbitrum Sepolia hub reads on 2026-12-14, the contract constants, and the
> economics/proposal docs. This is a review, not a governance proposal. The live testnet is a
> rehearsal; mainnet values still need a vote and the audit.

## 1. Live supply and custody

| Item | Live value |
|---|---|
| `totalSupply()` | **1,002,000 RESURGE** |
| Token cap (`cap()`) | 1,000,000,000 RESURGE |
| Bootstrap premint | **1,000,000 RESURGE** (0.1% of cap) |
| — `ResurgeVesting` (4y linear, 1y cliff, timelock-owned) | 990,000 |
| — test wallet `0x9922…EB1E` | 10,000 |
| Distributor-minted (attested canary) | 2,000 |
| `maxMintSupply` (distributor) | 500,000,000 |
| Remaining distributor budget | 499,998,000 |
| Burned | 0 |

The premint is the only supply minted outside `RewardDistributor`; it happened before the minter
role was handed over. The 990,000 vesting tokens delegate their votes to the bootstrap signer on
testnet, so the signer controls **990,000 of 1,002,000 votes (98.8%)**. That is a testnet
convenience, not a mainnet model: the mainnet vesting must delegate to a governance-controlled
multisig or timelock.

## 2. Emission paths and live caps

| Path | Live state | Live cap / rate |
|---|---|---|
| `ResurgeStakingPool` native | rate 1 RESURGE/s, 0 staked | no epoch cap; 31.536M/yr at 1× if fully staked |
| `DeadCoinStakingPool` (DEADTEST) | rate 0.001 RESURGE/s, 100 staked | no epoch cap; 10% fee to timelock treasury |
| `DormancyRewardController` (attested) | policy enabled | **10,000/wallet, 20,000/chain, 50,000 global per 1-day epoch** |
| `DormancyRewardController` (zk) | `zkProofEnabled=false` | reward 500, max claim 2,000, min threshold 10 |
| `RewardDistributor.verifyAndMint` | role unheld, reward 0 | no epoch cap; keep unheld |
| Relay / bridge | off | limits 0 / no receiver |

The contract defaults are 100,000 / 1,000,000 / 1,000,000 per 7-day epoch; the live testnet was
configured tighter for the canary. Documentation must quote the live values separately from the
contract defaults and the mainnet proposal.

## 3. Invariants that hold

- **Two ceilings.** `cap()` is `initialCap - totalBurned`; the distributor is separately capped at
  500M. The 1M premint means ~499M of the 1B cap is unreachable without a vote.
- **Burns do not create mint room.** `totalBurned` reduces the cap, so early-unstake burns and
  buyback burns do not let the distributor mint more.
- **Fee is issuance-neutral.** The 10% dead-coin fee is minted to the treasury and the remaining
  90% to the user; total minted is still the gross reward. It is not deflationary.
- **Epoch caps bound the claim path.** Per-wallet, per-chain and global caps are enforced in
  `mintReward`; the global cap is the real bound because the others can be split.
- **One claim per source wallet.** The controller and distributor keep the claimed-wallet marker;
  swapping the verifier no longer resets it.
- **No market claim.** APR is token-denominated; there is no USD price feed in the claim path and
  no RESURGE market/liquidity yet.

## 4. Findings

### 4.1 Boost is unbudgeted (medium)

`maxBoostBps` is 30,000 (3×); the native pool's 31.536M/yr at 1× can mint **94.608M/yr at 3×**.
The Year-1 table is 111.5M at base boost; the worst case is **174.608M (34.9% of the 500M
distributor budget)**, not the "20% headroom" the doc implies. Governance can lower the cap to
10,000 with `setMaxBoost(10000)`.

**Recommendation:** either launch with `maxBoostBps=10000` until a budget explicitly reserves the
3× case, or publish the 174.6M worst case as the Year-1 maximum. Do not describe 111.5M as the
maximum.

### 4.2 Native rate: 1/s default vs 0.25/s bootstrap (medium)

The deploy script defaults to 1 RESURGE/s; the bootstrap plan says 0.25/s for the first 14 days.
The Year-1 table assumes 1/s all year. If the rate is 0.25/s for 14 days and then 1/s, the native
total is 30.6288M (not 31.536M); if it stays 0.25/s, it is 7.884M. The live testnet 1/s is a
rehearsal rate with zero stake.

**Recommendation:** ship mainnet at 0.25/s for the bootstrap and make the Year-1 table state the
rate path explicitly. Do not use the 1/s deploy default for mainnet.

### 4.3 Premint and governance centralization (high for mainnet, accepted on testnet)

The live hub is not "no pre-mine": 1M was minted at deployment, 990k is vested, 10k is with the
test wallet, and the signer controls 98.8% of votes. The code is sound, but the README and
economics docs must disclose it; the mainnet vesting delegate must be a governance-controlled
multisig, not the bootstrap signer.

### 4.4 Documented caps are stale (fixed in this pass)

`docs/economics.md` and `docs/audit-scope.md` said 100k/1M/1M per 7-day epoch. The live testnet is
10k/20k/50k per 1-day. The mainnet proposal is 1k/10k/25k per 7 days. These are now separated into
live, default and proposed values.

### 4.5 Dormancy bounty budget (bounded)

At the live 50k/day global cap and 500/claim, the bounty can mint at most **18.25M/yr** if fully
exploited. The mainnet proposal (25k/week, 250/150 per claim) is **1.3M/yr (0.26% of maxMint)**.
The bounty is bounded; the real risk is checkpoint signer trust, addressed in
[`zk-plan-v2.md`](zk-plan-v2.md) (separate EIP-1271 signer, challenge window/independent indexers).

### 4.6 The live attested oracle is a privileged mint (high on testnet)

The live policy is enabled and the rotated BaaLS EVM submitter EOA `0x01DD…B6Bc` holds
`DORMANCY_ORACLE_ROLE`. It can submit attested claims up to 2,000 each, bounded by 10k/wallet,
20k/chain and 50k global per day (~18.25M/yr if fully exploited). That is the largest live
privileged mint path. The cap bounds the loss, but a single EOA is still the authority; work plan 3
(on-chain attestation verification and the submitter-role design) plus monitoring are the
mitigations. Do not ship a single oracle EOA on mainnet without that work and the audit.

### 4.7 The staking-pool path has no epoch cap (structural)

`mintAndDistribute` through an authorized pool is the largest unbounded path: the pool's
`rewardRatePerSecond` has no end time and no on-chain budget, and the native pool's 3× boost is
part of the same stream. The live native rate is 1/s with 0 staked; the bootstrap proposal is
0.25/s. Governance must set a rate/duration, add the stop-rate proposal, and monitor cumulative
mint per pool. The published Year-1 budget is a commitment, not a contract guarantee.

### 4.8 Exposed-key drift (critical, fixed)

Several scripts and `docs/post-quantum.md` still defaulted to the exposed BaaLS key
`0x2016…a447`. The rotated key is `0x01DD…B6Bc`; scripts now default to it and the docs label the
old key as retired. Never run an old-key grant/check against the fresh hub.

## 5. Verdict

The **supply and mint architecture is sound**: two ceilings, no burn-created mint room, an
issuance-neutral fee, per-epoch claim caps, and one claim per source wallet. The **emission plan is
not yet sound as published** because the boost multiplier and the 1/s-vs-0.25/s native rate are
inconsistent with the Year-1 table. The **premint is disclosed and vested**, but testnet governance
is centralized by design and mainnet must move the vesting delegation to a multisig.

Before mainnet: resolve 4.1 and 4.2 by governance, disclose the premint in the README, keep the
zk bounty behind the v2 checkpoint/challenge gates, land the on-chain attestation/submitter work
before opening the attested path on mainnet, and do not advertise a USD yield or a market that
does not exist.

## 6. Recommended actions

1. Governance vote: `setMaxBoost(10000)` for launch, or approve a 3× reserve in the Year-1 budget.
2. Set the mainnet native rate to 0.25/s for the bootstrap; update the Year-1 table for the rate path.
3. Mainnet vesting delegate: governance multisig/timelock, not the bootstrap signer.
4. Keep zk off until `docs/zk-plan-v2.md` gates pass; cap the canary at the live 50k/day.
5. Publish the live-vs-proposed tables in `docs/economics.md` and `docs/minting-parameters.md`.
6. Keep the exposed key out of every script/doc; use only `0x01DD…B6Bc` or env.
7. Before mainnet, replace the single attested-oracle EOA with the on-chain attestation/submitter
   design (work plan 3) or keep the attested path closed.
8. For every staking pool, publish a rate/duration/stop-rate proposal and monitor cumulative
   `TokensMintedAndDistributed` against the budget.
