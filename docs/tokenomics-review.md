# Tokenomics review — live testnet and mainnet gates

> **Scope:** live Arbitrum Sepolia hub reads on 2026-12-15, the contract constants, and the
> economics/proposal docs. This is a review, not a governance proposal. The live testnet is a
> rehearsal; mainnet values still need a vote and the audit.

## 1. Live supply and custody

| Item | Live value |
|---|---|
| `totalSupply()` | **1,002,916 RESURGE** |
| Token cap (`cap()`) | 1,000,000,000 RESURGE |
| Bootstrap premint | **1,000,000 RESURGE** (0.1% of cap) |
| — `ResurgeVesting` (4y linear, 1y cliff, timelock-owned) | 990,000 |
| — test wallet `0x9922…EB1E` premint | 10,000 |
| Distributor-minted (attested + v2 zk canary) | 2,500 |
| — cross-chain relay/CCIP E2E (2026-12-15, to bootstrap signer) | 416 (2 relay + 414 CCIP) |
| Total distributor-minted / max | 2,916 / 500,000,000 |
| Remaining distributor budget | 499,997,084 |
| Burned | 0 |
| Current test wallet balance | 12,500 (10,000 premint + 2,500 claims) |
| Bootstrap signer balance | 416 (cross-chain E2E mints) |

The premint is the only supply minted outside `RewardDistributor`; it happened before the minter
role was handed over. The 990,000 vesting tokens delegate their votes to the bootstrap signer on
testnet, so the signer controls **990,000 of 1,002,916 votes (98.7%)**. That is a testnet
convenience, not a mainnet model: the mainnet vesting must delegate to a governance-controlled
multisig or timelock.

## 2. Emission paths and live caps

| Path | Live state | Live cap / rate |
|---|---|---|
| `ResurgeStakingPool` native | rate 0.25 RESURGE/s, `maxBoostBps=10000` (1x), 0 staked | no epoch cap; 7.884M/yr at 1× if fully staked; launch policy executed 2026-12-14 |
| `DeadCoinStakingPool` (DEADTEST) | rate 0.001 RESURGE/s, 100 staked | no epoch cap; 10% fee to timelock treasury |
| `DormancyRewardController` (attested) | policy enabled | **10,000/wallet, 20,000/chain, 50,000 global per 1-day epoch** |
| `DormancyRewardController` (zk v2 canary) | `zkProofEnabled=true` (BTC only) | reward 500, max claim 2,000, max epoch 10,000, min threshold 10 |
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

### 4.1 Boost is unbudgeted (medium — resolved on testnet 2026-12-14)

`maxBoostBps` was 30,000 (3×); the native pool's 31.536M/yr at 1× could mint **94.608M/yr at 3×**.
The Year-1 table is 111.5M at base boost; the worst case is **174.608M (34.9% of the 500M
distributor budget)**, not the "20% headroom" the doc implies. Governance executed
`setMaxBoost(10000)` on 2026-12-14 (proposal `49739925…214156`, execute tx
`0xc46c33c7…ee6b5`), capping launch boost at 1x until a separate budget vote reserves the 3× case.

**Recommendation:** keep the 1x cap for launch; if 3× is ever enabled, publish the 174.6M worst
case as the Year-1 maximum and budget it explicitly. Do not describe 111.5M as the 3× maximum.

### 4.2 Native rate: 1/s default vs 0.25/s bootstrap (medium — resolved on testnet 2026-12-14)

The deploy script defaults to 1 RESURGE/s; the bootstrap plan says 0.25/s for the first 14 days.
The Year-1 table assumes 1/s all year. If the rate is 0.25/s for 14 days and then 1/s, the native
total is 30.6288M (not 31.536M); if it stays 0.25/s, it is 7.884M. The same governance batch set
the live testnet native rate to **0.25 RESURGE/s** (`rewardRatePerSecond =
250000000000000000` wei/s) with zero stake.

**Recommendation:** carry `0.25/s` into mainnet bootstrap, publish the 14-day review/rate-path
vote, and never ship the 1/s deploy default as the bootstrap rate.

### 4.3 Premint and governance centralization (high for mainnet, accepted on testnet)

The live hub is not "no pre-mine": 1M was minted at deployment, 990k is vested, 10k went to the
test wallet (which now holds 12.5k after claims), and the signer controls 98.7% of votes. The code is sound, but the README and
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
`rewardRatePerSecond` has no end time and no on-chain budget; the 1x cap removes the 3× multiplier
risk for now, but the rate itself still has no expiry. The live testnet is 0.25/s with 0 staked
after the 2026-12-14 vote. Governance must still add a scheduled stop-rate/rate-review proposal
and monitor cumulative mint per pool. The published Year-1 budget is a commitment, not a contract
guarantee.

### 4.8 Exposed-key drift (critical, fixed)

Several scripts and `docs/post-quantum.md` still defaulted to the exposed BaaLS key
`0x2016…a447`. The rotated key is `0x01DD…B6Bc`; scripts now default to it and the docs label the
old key as retired. Never run an old-key grant/check against the fresh hub.

## 5. Verdict

The **supply and mint architecture is sound**: two ceilings, no burn-created mint room, an
issuance-neutral fee, per-epoch claim caps, and one claim per source wallet. The boost/rate drift
is fixed on the testnet rehearsal by governance: `maxBoostBps=10000` (1x) and native rate
`0.25 RESURGE/s`, executed 2026-12-14 (tx `0xc46c33c7…ee6b5`). The Year-1 table still needs the
mainnet rate-path vote (bootstrap 0.25/s then explicit review) and a scheduled stop/rate proposal
because `rewardRatePerSecond` has no on-chain expiry. The **premint is disclosed and vested**, but
testnet governance is centralized by design and mainnet must move the vesting delegation to a
multisig.

Before mainnet: resolve 4.1 and 4.2 by governance, disclose the premint in the README, keep the
zk bounty behind the v2 checkpoint/challenge gates, land the on-chain attestation/submitter work
before opening the attested path on mainnet, and do not advertise a USD yield or a market that
does not exist.

## 6. Recommended actions

1. ~~Governance vote: `setMaxBoost(10000)` for launch~~ — executed on testnet 2026-12-14
   (`0xc46c33c7…ee6b5`); a 3× reserve stays a separate future budget vote.
2. ~~Set the testnet native rate to 0.25/s for the bootstrap~~ — executed in the same batch;
   carry 0.25/s to mainnet bootstrap and update the Year-1 table for the rate path.
3. Mainnet vesting delegate: governance multisig/timelock, not the bootstrap signer.
4. Keep the v2 zk canary bounded at BTC 10 blocks / 500 RESURGE / live caps (50k/day global); keep 262,800 and 2,628,000 DOGE off until the audit + challenge/independent-indexer gates in `docs/mainnet-readiness.md` pass.
5. Publish the live-vs-proposed tables in `docs/economics.md` and `docs/minting-parameters.md`.
6. Keep the exposed key out of every script/doc; use only `0x01DD…B6Bc` or env.
7. Before mainnet, replace the single attested-oracle EOA with the on-chain attestation/submitter
   design (work plan 3) or keep the attested path closed.
8. For every staking pool, publish a rate/duration/stop-rate proposal and monitor cumulative
   `TokensMintedAndDistributed` against the budget.
