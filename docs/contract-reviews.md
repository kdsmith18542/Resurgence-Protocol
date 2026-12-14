# Core contract reviews — pre-audit findings

Three independent adversarial reviews of the core contracts, run before the audit package was
finalised (the exit desk has its own record in [exit-desk-review.md](exit-desk-review.md)).

**Outcome: nothing critical or high.** Two medium findings, both in `ResurgeStakingPool`'s lock
mechanism, and a set of low/informational findings mostly about governance levers the code does not
implement. Everything below was verified against the source by a reviewer that could construct the
failing sequence; items it could not substantiate were dropped.

## Medium

| # | Where | Finding | Status |
| --- | --- | --- | --- |
| 1 | `ResurgeStakingPool.sol:203,208` | The lock is per *position*, not per token: `userStakedAt` is only set when the position is fresh, so a top-up inherits an already-expired lock. Stake 1 wei, wait out `minStakeDuration`, stake a large amount, then unstake in the next block — zero penalty. The lock and penalty only ever bind the first deposit. | **Fixed** — `_stakeInternal` now blends the lock timestamp on every top-up by amount (the same method as compounding), so a large top-up cannot inherit an already-expired lock. The dust position keeps its age and the new tokens carry their own; a regression test covers the 1-wei-then-large-top-up attack. |
| 2 | `ResurgeStakingPool.sol:433` | `setMinStakeDuration` has no upper bound, so `userStakedAt + minStakeDuration` can overflow. A max-ish duration makes every `unstake` panic with 0x11 — principal locked forever with no alternate exit. | **Fixed** — `setMinStakeDuration` now rejects anything above `MAX_MIN_STAKE_DURATION` (365 days) with "Duration exceeds maximum", so `userStakedAt + minStakeDuration` can no longer overflow and lock a position permanently. Regression test added. |

## Low

| # | Where | Finding | Status |
| --- | --- | --- | --- |
| 3 | `RewardDistributor.sol:294-297` | Fixed-window relay cap: minting at `periodStart + duration - 1s` and again at the rollover allows 2× the per-period cap in two blocks. | **Accepted** — inherent to fixed windows; bounded and timelock-set. Worth an auditor's opinion. |
| 4 | `RewardDistributor.sol:318-324` | `setRelayLimits` changed `relayPeriodDuration` without resetting `relayPeriodStart`/`relayMintedInPeriod`, so shortening the period made the next mint pass the rollover test and silently refund spent budget. | **Fixed** — a limit change now restarts `relayPeriodStart` and carries `relayMintedInPeriod` forward, so shortening the period can neither let the next mint pass the rollover test nor refund budget already spent. The first version of this fix restarted the whole period and did refund it; the follow-up review caught that and the regression test now covers both halves. |
| 5 | `SP1Verifier.sol:171-202` | One-claim-per-source-wallet lives only in the replaceable verifier's `claimedWallets`, not in a minting contract. Swapping the verifier (which `docs/minting-parameters.md` contemplates) empties that set, so previously paid wallets can re-claim with a new block range. | **Fixed** — the one-claim-per-wallet marker now lives in the minting paths: `DormancyRewardController.claimedWallets` for the registry zk path and `RewardDistributor.claimedWallets` for the direct role-gated path. Swapping the verifier no longer resets paid wallets; the verifier keeps only proof-level replay protection. Regression tests cover both paths. |
| 6 | `LegacyClaimRegistry.sol:328-336,466-483` | A quarantined claim did not consume its `proofHash`, and `releaseClaim` never checked it, so one proof could back two paid claims (quarantine A, mint B with the same proof, then release A). | **Fixed** — the proof is consumed before the quarantine branch; regression test added. |
| 7 | `LegacyClaimRegistry.sol` | No `consumedSourceTxHashes`: two claims naming the same source transaction both mint. `vaultAddresses`/`burnAddresses` are never read, so nothing ties a TransferToVault/BurnProof claim to the configured address. | **Partially fixed** — claims consume `sourceTxHash` (`consumedSourceTxHashes`), and the check is applied on every minting path: `submitLegacyClaim`, the permissionless `submitTransferClaim`, the zk path, and `releaseClaim` (which re-checks both proof and source transaction because a quarantined claim reserves neither while it waits). `vaultAddresses`/`burnAddresses` are still never read, so nothing ties a TransferToVault/BurnProof claim to the configured address: that half stays open for the audit. |
| 8 | `LegacyClaimRegistry.sol:459` | `markClaimQuarantined` is unreachable: no path sets `ClaimStatus.Pending`, so it always reverts. The "risk manager quarantines a fresh claim" control in the tech spec does not exist. | **Fixed** — the unreachable `markClaimQuarantined` function and its error were removed. Auto-quarantine (`ManualReview` or above `maxRewardPerClaim`) and the risk manager's `releaseClaim`/`rejectClaim` transitions remain. |
| 9 | `LegacyClaimRegistry.sol:594-622` | `maxRewardPerEpoch` and `minHistoricalBalance` are never read; `RewardCapExceeded` is never raised; `maxRewardPerClaim` only diverts to quarantine and `releaseClaim` re-checks nothing. The per-epoch policy cap is advisory. | **Partially fixed** — `maxRewardPerEpoch` is now enforced per chain per one-day epoch by `_chargeEpoch`, which raises the previously-dead `RewardCapExceeded`, on the legacy claim path, the zk claim path and `releaseClaim`; a cap of 0 means uncapped. `minHistoricalBalance` is now marked deprecated and unenforceable (the claim struct carries no historical-balance field); its storage slot is retained only for proxy layout safety and governance sets it to 0. |
| 10 | `LegacyClaimRegistry.sol:585-591` | `setClaimPolicy(X, {enabled:false})` does not disable chain X: `_getPolicy` falls back to the enabled default policy. | **Fixed** — a `claimPolicyConfigured` flag distinguishes never-configured from configured-as-disabled, so setting `enabled:false` really disables that chain. Regression tests added. |
| 11 | `LegacyClaimRegistry.sol:390-423` + zk path | On the permissionless zk path the claimant supplies `dormancySeconds`/`confidenceTier`, which are only compared to policy minimums — they are self-attested. Only the verifier's `minThresholdBlocks` is real. | **Fixed in the live v2 canary** — `SP1DormancyVerifierV2` commits `lastActivity`/`firstSeen` from the checkpoint-anchored SMT proof; the zk path ignores `dormancySeconds`/`confidenceTier` for security and requires `minDormancySeconds=0`; the proven block threshold is the gate. Deployed and exercised by the real Groth16 canary claim (`0x21fd…c19f`). See [`zk-plan-v2.md`](zk-plan-v2.md) and [`testnet.md`](testnet.md). |
| 12 | `StakingPoolManager.sol:291-296` | `deauthorizeRetiredPool` checks rate 0 and zero stake but not outstanding `userRewards`, so a user who unstaked everything and never claimed loses that claim permanently. | **Fixed** — `DeadCoinStakingPool` tracks gross `totalAccrued`/`totalClaimed` and exposes `outstandingRewards()`; `deauthorizeRetiredPool` refuses while any reward is outstanding. Pre-upgrade claims make `totalClaimed` exceed `totalAccrued` and the check subtracts saturatingly. Regression tests cover both the refusal and the successful retirement. |
| 13 | `StakingPoolManager.sol:285-298` | No check that `_poolAddress` belongs to this registry, so it can sever authorization of any pool with rate 0 and zero stake (including the RESURGE pool, whose `stakeFor` then reverts for every compound). | **Fixed** — `deauthorizeRetiredPool` now requires the pool to report this manager through `stakingPoolManager()` (the forward `deadCoinToPoolAddress` mapping cannot be used because `removeStakingPool` clears it before retirement), and refuses any pool whose `deadCoin()` is RESURGE, since the RESURGE pool mints through the distributor for every compound. Regression tests added. |
| 14 | `ResurgeStakingPool.sol:408` | `setRewardRate` is pause-gated (unlike the dead-coin pool), so a paused RESURGE pool can never zero its rate, and `deauthorizeRetiredPool` requires rate 0. | **Fixed** — `setRewardRate` is no longer pause-gated, matching the dead-coin pool, so a paused pool can still be zeroed and retired. |
| 15 | Both pools | The reward rate is unbounded, so `dt * rate * 1e18` can overflow — and because `unstake` runs `updateReward`, the overflow blocks **withdrawals**. | **Fixed** — both pools expose `MAX_REWARD_RATE = 1e27` (the whole 1e9-token supply per second) and `setRewardRate` reverts above it with `RewardRateTooHigh` / `ResurgeStaking_RewardRateTooHigh`; `ResurgeStakingPool.initialize` enforces the same bound on the initial rate. That keeps `dt * rate * 1e18` far from overflow, so a mistyped rate can no longer block withdrawals. Regression tests added. |
| 16 | `ResurgeStakingPool.sol:183,292,308,416,425` | Boost is applied at claim to rewards accrued before the boost existed, and `setMaxBoost` has no upper bound (the NatSpec calls it a "hard cap"). A timelock boost change retroactively multiplies already-accrued rewards. | **Fixed** — `setMaxBoost` is bounded by `MAX_BOOST_BPS_CEILING` (10x), and `setUserBoost` now settles accrued raw rewards at the old multiplier into `userSettledRewards` before changing the boost, so the new boost applies to future accrual only. Claims pay the settled balance plus current-boost accrual; regression tests verify a boost change does not reprice past rewards. |
| 17 | `NonEvmStakingPool.sol:74-93` | Registration is first-come with no ownership proof, so anyone can register a dormant address before its owner. Harmless today (nothing production reads `getStaker`), but it would hijack rewards if an oracle were wired to it. | **Documented** — `registerWallet` now states that registration is first-come and unverified, and that an oracle reading `getStaker` must add an ownership proof first. The proof itself remains future work. |

## Verified as correct (selected)

Reward accumulator checkpoint order and the absence of double-credit; absolute-value vote checkpoint
pushes keeping governance weight conserved; `fee + userAmount == rewards` on all four payout paths;
penalty burned to `0x0` and capped at 25%; every mint path incrementing `totalResurgeMinted` exactly
once with no other `ResurgeToken.mint` caller; relay key `abi.encodePacked(uint256,address,uint256)`
being fixed-width with no ambiguity; `mintForBridge` allowlist and per-message CCIP caps; the
EIP-712 claim path binding chain id, verifying contract, the full struct and a deadline, with
`tryRecover` rejecting high-s; the zk path's governance-fixed reward and recipient-in-public-values;
`ResurgeToken`'s `totalSupply + totalBurned <= initialCap` and burns never freeing mint room; CEI
ordering in the registry, receiver and pools; and storage layouts versus every deployed manifest.

## What the auditors should look at first

Findings 7 and 17 remain open for the audit: the vault/burn address link and first-come non-EVM
wallet registration (documented as requiring an ownership proof before any oracle reads it).
Finding 11 is closed in the live v2 canary: the checkpoint-anchored sparse proof ignores the
self-attested `dormancySeconds`/`confidenceTier` fields and gates on the proven block threshold.
The attested type-5 path is disabled on mainnet by project decision (Option A); governance should
adopt the resolution in [`attestation-signoff-resolution.md`](attestation-signoff-resolution.md).
Findings 1, 2, 5, 8, 11–16 are fixed with regression tests or live v2 code (finding 9 partially
fixed: `maxRewardPerEpoch` enforced, `minHistoricalBalance` deprecated/zeroed).
