# Resurgence Protocol — Audit Scope & Submission Package

> For professional security auditors. This document defines the scope, architecture, minting paths,
> known issues, and testing status for the Resurgence Protocol **pre-audit** package.
>
> **No external audit has been performed yet.** This package describes the current pre-audit
> codebase, in-repo review dispositions, test results, and testnet deployment evidence; it is not
> an audit opinion. Nothing here asserts a mainnet deployment. Proxy manifests in `.openzeppelin/`
> cover testnets only. See [`audit-rfp.md`](audit-rfp.md) for the engagement request package.

## 1. Protocol Summary

**Resurgence Protocol** is a Proof-of-Dormancy staking system that lets holders of abandoned
("dead") ERC-20 tokens stake them and earn RESURGE, a governance and rewards token. A treasury fee
(default 10%, hard cap 30%) is taken **at claim time** from rewards earned on dead-coin staking
pools and minted to a DAO-controlled treasury. It is **not** taken on `ResurgeStakingPool` claims.
Every mint and burn path is listed in §4.

- **Primary chain**: Arbitrum One (chain ID 42161) — hub chain
- **Spoke chains**: Polygon, BSC, Base, Ethereum, Optimism, Avalanche (Phase E, after separate audits)
- **Solidity**: `pragma solidity ^0.8.20`; Hardhat compilers 0.8.24 and 0.8.27; `foundry.toml` uses
  0.8.24 with `evm_version = "cancun"`
- **OpenZeppelin**: `contracts-upgradeable` 5.6.1 installed (declared `^5.2.0`)
- **Proxy pattern**: UUPS (ERC-1967), except the non-upgradeable contracts listed in §2
- **Exit desk**: a one-way buyer of allow-listed dead tokens (`contracts/exitdesk/`). It holds no
  role on `ResurgeToken` or `RewardDistributor` and never mints (`ExitDesk.sol:43-45`).

## 2. In-Scope Contracts

Every contract that can cause RESURGE to be minted or burned, or that holds user funds, is in
scope. Line counts are exact (`wc -l`) and were re-checked on 2026-12-16 against the freeze
candidate: the last change under `contracts/` is claim hardening (commit `f302d7b`, merged to
`main`), contracts tree `7568548ff2464731563dfe5642a9964da9498afa`
(`git rev-parse <commit>:contracts`; the tree hash survives a rebase or squash merge). The previous
freeze candidates were the exit-desk TWAP price source `2d88d19` (tree `8b29a0a0…e269`) and
`239290a` (tree `abfb0a64…994c`). Any later contract change invalidates this package.

| Contract | File | Lines | Area | Proxy? | Priority |
|---|---|---|---|---|---|
| `ResurgeToken` | `contracts/ResurgeToken.sol` | 123 | Token | UUPS | **Critical** |
| `ResurgeVesting` | `contracts/ResurgeVesting.sol` | 43 | Premint custody | None (Ownable, OZ `VestingWalletCliff`) | High |
| `RewardDistributor` | `contracts/RewardDistributor.sol` | 599 | Minting | UUPS | **Critical** |
| `DeadCoinStakingPool` | `contracts/DeadCoinStakingPool.sol` | 485 | Pool | UUPS (one `ERC1967Proxy` per coin, deployed by the manager) | **Critical** |
| `ResurgeStakingPool` | `contracts/ResurgeStakingPool.sol` | 515 | Pool | UUPS | **Critical** |
| `DormancyRewardController` | `contracts/DormancyRewardController.sol` | 447 | Claims / minting | UUPS | **Critical** |
| `LegacyClaimRegistry` | `contracts/LegacyClaimRegistry.sol` | 804 | Claims / minting | UUPS | **Critical** |
| `SP1DormancyVerifier` | `contracts/SP1Verifier.sol` | 261 | Claims / proof verification (v1) | None (`Ownable2Step`, constructor) | **Critical** |
| `SP1DormancyVerifierV2` | `contracts/SP1DormancyVerifierV2.sol` | 407 | Claims / checkpoint proof verification (v2) | None (`Ownable2Step`, `EIP712`) | **Critical** |
| `ExitDesk` | `contracts/exitdesk/ExitDesk.sol` | 446 | Exit desk | UUPS | **Critical** |
| `BuybackBurner` | `contracts/exitdesk/BuybackBurner.sol` | 284 | Exit desk / burn | UUPS | **Critical** |
| `DeskVault` | `contracts/exitdesk/DeskVault.sol` | 70 | Exit desk / custody | UUPS | **Critical** |
| `StakingPoolManager` | `contracts/StakingPoolManager.sol` | 480 | Factory / registry | UUPS | High |
| `ResurgenceGovernance` | `contracts/ResurgenceGovernance.sol` | 237 | Governance | None | High |
| `ResurgenceTimelockController` | `contracts/ResurgenceTimelockController.sol` | 24 | Governance | None | High |
| `DeadTokenRegistry` | `contracts/exitdesk/DeadTokenRegistry.sol` | 144 | Exit desk allow-list | UUPS | High |
| `UniswapV3SwapAdapter` | `contracts/exitdesk/UniswapV3SwapAdapter.sol` | 103 | Exit desk / swap route | None (immutable, no owner) | High |
| `UniswapV3TwapPriceSource` | `contracts/exitdesk/UniswapV3TwapPriceSource.sol` | 230 | Exit desk / buyback price (TWAP) | None (immutable, no owner) | High |
| `TickMath` (copied, Uniswap v4-core, MIT) | `contracts/exitdesk/lib/TickMath.sol` | 64 | Library | — | High |
| `FullMath` (copied, Uniswap v4-core, MIT) | `contracts/exitdesk/lib/FullMath.sol` | 68 | Library | — | High |
| `CrossChainReceiver` | `contracts/CrossChainReceiver.sol` | 123 | Bridge (Phase E) | None (immutable router) | High |
| `CrossChainSender` | `contracts/CrossChainSender.sol` | 184 | Bridge (Phase E) | None (immutable router, LINK) | High |
| `ReentrancyGuardUpgradeable` (local shim) | `contracts/utils/ReentrancyGuardUpgradeable.sol` | 50 | Library | — | High |
| `NonEvmStakingPool` | `contracts/NonEvmStakingPool.sol` | 170 | Registration only | UUPS | Medium |
| `ISP1DormancyVerifier` | `contracts/interfaces/ISP1DormancyVerifier.sol` | 20 | Interface | — | Low |
| `ISP1DormancyVerifierV2` | `contracts/interfaces/ISP1DormancyVerifierV2.sol` | 41 | Interface / v2 structs | — | Low |
| `IRewardDistributor` | `contracts/interfaces/IRewardDistributor.sol` | 17 | Interface | — | Low |
| `IExitDeskTypes` (`IDeadTokenRegistry`, `ISanctionsList`) | `contracts/exitdesk/IExitDeskTypes.sol` | 13 | Interface | — | Low |
| `IBuyback` (`IBuybackSwapAdapter`, `IBuybackPriceSource`) | `contracts/exitdesk/IBuyback.sol` | 23 | Interface | — | Low |
| `MockOracle` | `contracts/MockOracle.sol` | 39 | Test-only | None | Low (testnet only) |
| `ERC20Mock` | `contracts/ERC20Mock.sol` | 16 | Test-only | None | Low |
| `MockBuybackParts` | `contracts/mocks/MockBuybackParts.sol` | 97 | Test-only | None | Low |
| `MockCCIPRouter` | `contracts/mocks/MockCCIPRouter.sol` | 88 | Test-only | None | Low |
| `MockExitDeskTokens` | `contracts/mocks/MockExitDeskTokens.sol` | 61 | Test-only | None | Low |
| `MockSP1DormancyVerifier` | `contracts/mocks/MockSP1DormancyVerifier.sol` | 27 | Test-only | None | Low |
| `MockSP1Groth16Verifier` | `contracts/mocks/MockSP1Groth16Verifier.sol` | 29 | Test-only | None | Low |
| `MockUniswapV3Pool`, `MockUniswapV3Factory` | `contracts/mocks/MockUniswapV3.sol` | 56 | Test-only (TWAP source) | None | Low |
| `MockTwapMath` | `contracts/mocks/MockTwapMath.sol` | 18 | Test-only (maths harness) | None | Low |
| `MockERC1271Wallet` | `contracts/mocks/MockERC1271Wallet.sol` | 27 | Test-only (EIP-1271 signer) | None | Low |
| `ResurgeTokenPreBurnCapV1` | `contracts/mocks/ResurgeTokenPreBurnCapV1.sol` | 103 | Test-only (upgrade fixture) | UUPS (fixture) | Low |

The Mocks are listed so the auditor can confirm no mock reaches a production path.
`MockSP1DormancyVerifier` accepts every proof and must never be set as `sp1DormancyVerifier` on a
live chain; `MockSP1Groth16Verifier` accepts only registered triples.

The v2 checkpoint/SMT **Solidity** path is in scope: `SP1DormancyVerifierV2`,
`LegacyClaimRegistry.submitZkDormancyClaimV2`, `DormancyRewardController.verifyZkProofV2`, and the
`zkProofVersion` gate. The ChronoNode guest/SMT/indexer and the BaaLS checkpoint endpoint/submitter
are implemented and tested in their repositories (`chrononode-core` SMT/dormancy_v2 + CLI activity
index, BaaLS `src/checkpoint.rs` + EVMSubmitter v2 path) and should be included in the external
review packet even though they are not Solidity. The testnet canary now signs checkpoints with a
canonical Safe v1.4.1 2-of-3 via EIP-1271 (`CompatibilityFallbackHandler`); BaaLS's SafeMessage
hash/signature assembly and the verifier's EIP-1271 branch are part of that review, while the Safe
contracts themselves are the standard third-party deployment. The live Arbitrum Sepolia hub is on testnet with a
bounded 10-block BTC canary only (`zkProofVersion(bitcoin)=2`, `zkProofEnabled=true`,
`maxCheckpointAge=600`); the attested type-5 path is a testnet rehearsal only and is disabled on
mainnet by project decision (Option A); no mainnet deployment or external audit has occurred. The zk claim model is
a **dormancy bounty**, not an owner distribution (same file §1.1); see
[`zk-plan-v2.md`](zk-plan-v2.md), [`mainnet-readiness.md`](mainnet-readiness.md), and
`test/SP1DormancyVerifierV2.test.js`, `test/ZkV2Claim.test.js`, `test/vectors/zk-v2-vectors.json`.

### Out of Scope

- Frontend (`frontend/`), subgraph (`subgraph/`), deployment and operations scripts (`scripts/`)
- Test files (`test/`), except as evidence of coverage
- `contracts/crosschain/*.sol` — the superseded LayerZero approach. Reference only; the live
  bridge design is Chainlink CCIP (`CrossChainSender` / `CrossChainReceiver`) plus the BaaLS relay
- Monitoring configuration (`monitoring/`)

## 3. Architecture Overview

```
User Wallet
  ├─ stake / unstake / claim → DeadCoinStakingPool (one per dead coin)
  ├─ stake / unstake / claim → ResurgeStakingPool (RESURGE)
  ├─ dormancy bounty claim   → LegacyClaimRegistry → DormancyRewardController
  │                                                  └→ SP1DormancyVerifier
  ├─ sell dead tokens        → ExitDesk → DeskVault (storage only; burn via timelock)
  │                              └─ fee split → treasury / BuybackBurner
  └─ propose / vote          → ResurgenceGovernance → ResurgenceTimelockController
                                        │
                     ┌──────────────────┼───────────────────┐
             StakingPoolManager   RewardDistributor   Exit-desk contracts
             (deploy pools,       (only minter,       (registry, vault,
              set rates)           enforce caps)       burner, adapter)
                                        │
                                 ResurgeToken
```

**Trust hierarchy (post-deployment target):**

- `ResurgeToken.MINTER_ROLE` → `RewardDistributor`; the deploy script revokes the deployer's
  `MINTER_ROLE`, `PAUSER_ROLE` and `TIMELOCK_ROLE` and renounces `DEFAULT_ADMIN_ROLE`
  (`scripts/deployResurgenceProtocol.js:211-218`, `:159-165` for timelock roles)
- `ResurgeToken.DEFAULT_ADMIN_ROLE`, `PAUSER_ROLE`, `TIMELOCK_ROLE` → TimelockController
- `RewardDistributor.TIMELOCK_ROLE` → TimelockController **and** `StakingPoolManager` (granted at
  `scripts/deployResurgenceProtocol.js:224` so `addStakingPool` can authorize pools)
- `SP1_VERIFIER_ROLE`, `RELAY_MINTER_ROLE`, `DORMANCY_ORACLE_ROLE`, `ORACLE_MANAGER_ROLE`,
  `EMERGENCY_PAUSER` → governance-selected addresses; none should be an EOA at launch
- `DormancyRewardController` must itself be in `RewardDistributor.authorizedStakingPools`, because
  `mintReward` calls `mintAndDistribute` (`DormancyRewardController.sol:381`)
- `SP1DormancyVerifier` ownership (Ownable2Step) → TimelockController after setup
- `DeadTokenRegistry.GUARDIAN_ROLE` → a separate fast-stop multisig (pause/delist only)
- No exit-desk contract holds any role on `ResurgeToken` or `RewardDistributor`
  (`ExitDesk.sol:43-45`, `BuybackBurner.sol:41-43`, `DeskVault.sol:15-21`)
- No EOA should hold a privileged role post-deployment; verify role tables on every contract,
  including the non-upgradeable ones (`CrossChainReceiver`, `CrossChainSender`, `SP1DormancyVerifier`)

## 4. Minting Paths

Everything that creates or destroys RESURGE, with the guard and the rate limit on each.

### 4.1 Mint paths

| Function | Contract | Guard | Rate limit | State at launch |
|---|---|---|---|---|
| `mint(to, amount)` | `ResurgeToken.sol:78` | `MINTER_ROLE` | `cap()` = `initialCap() - totalBurned` | Live; only callable by `RewardDistributor` |
| `mintAndDistribute(to, amount)` | `RewardDistributor.sol:242` | `authorizedStakingPools[msg.sender]`, `whenNotPaused`, `nonReentrant` | `maxMintSupply` only — **no per-tx or per-period cap** | Live for authorized pools |
| `mintForBridge(user, amount)` | `RewardDistributor.sol:356` | `authorizedBridges[msg.sender]` | `maxMintSupply`; the receiver's `maxBridgeMintPerMessage` (100,000) is a **per-message** cap only (`CrossChainReceiver.sol:56`, `:79`) | Off: no receiver deployed or authorized |
| `mintForRelay(user, amount, chainId, sender, nonce)` | `RewardDistributor.sol:265` | `RELAY_MINTER_ROLE`, approved `(sourceChainId, crossChainSender)`, replay key | `maxRelayMintPerTx` + `maxRelayMintPerPeriod` per period ≤ 30 days, **fails closed at 0** (`:293-301`) | Off: limits unset, no role holder |
| `verifyAndMint(...)` | `RewardDistributor.sol:514` | `SP1_VERIFIER_ROLE`, verifier set, unique proof | Fixed `sp1RewardAmount` per proof; **no epoch cap** (`:502-503`); one claim per source wallet (`RewardDistributor.sol:531`, `DormancyRewardController.sol:264`) | Off: role unheld and amount 0; the live verifier is set for the zk path |
| `submitDormancyProof(...)` | `RewardDistributor.sol:489` | — | — | **Disabled in code**: always reverts `RewardDistributor_LegacyPathDeactivated` (`:498`) |
| `mintReward(user, amount, chainId)` | `DormancyRewardController.sol:361` | `onlyRegistry` + `whenNotPaused` | Contract defaults are 100k/1M/1M per 7-day epoch (`:165-167`, `:368-378`); the live testnet is **10k/20k/50k per 1-day epoch**; epochs advance lazily (`:174-181`) | On only if the registry is wired, the controller is an authorized pool, and a claim policy is enabled (`LegacyClaimRegistry.sol:717`) |
| `submitLegacyClaim` / `submitTransferClaim` / `submitZkDormancyClaim` / `submitZkDormancyClaimV2` / `releaseClaim` | `LegacyClaimRegistry.sol:291`, `:301`, `:412`, `:441`, `:547` | Oracle role or EIP-712 attestation; zk v1 needs an SP1 proof and a governance-set fixed reward; zk v2 adds a BaaLS checkpoint (EIP-712/1271) and `zkProofVersion==2` | Policy caps (`maxRewardPerClaim` enforced on legacy/quarantine and zk paths, plus `maxRewardPerEpoch` enforced per one-day epoch), source-transaction replay (`consumedSourceTxHashes`, all paths), campaign budget, then the controller's epoch caps and one-claim-per-wallet | On only if policies, controller and zk rewards are configured; v2 also requires `minDormancySeconds==0` |

### 4.2 Burn paths

| Function | Contract | Guard | Effect |
|---|---|---|---|
| `burn` / `burnFrom` | `ResurgeToken.sol` (ERC20Burnable) | Any holder | `totalBurned += amount`, which lowers `cap()` by the same amount (`:104-106`, `:90-92`). Burns never create mint room. |
| `unstake` (early-unstake penalty) | `ResurgeStakingPool.sol:272` | `nonReentrant` only — deliberately **not** `whenNotPaused`, so a pause cannot trap principal | Penalty `earlyUnstakePenaltyBps` (500 default, ≤ 2500 cap at `:493`) is burned; the rest returns to the staker. `DeadCoinStakingPool.unstake` (`:241`) follows the same rule. |
| `buyAndBurn(asset)` | `BuybackBurner.sol:171-182` | Anyone, `whenNotPaused` | Spends up to `maxAmountPerBuy` through the timelock-approved adapter and burns **all** RESURGE the burner holds |
| `burnHeld()` | `BuybackBurner.sol:208-214` | Anyone, `whenNotPaused` | Burns RESURGE sent to the burner |
| `burn(token, amount, evidenceHash)` | `DeskVault.sol:53-64` | `TIMELOCK_ROLE` | Sends **dead tokens** to `0x…dEaD`; not a RESURGE burn |
| exit-desk fee split | `ExitDesk.sol:293-304` | — | No mint and no burn: splits `burnOwed` / `treasuryOwed`; `forwardBurnShare` (`:310-316`) sends the burn share to `BuybackBurner` |

**Guarded by design:** no exit-desk contract holds a role on `ResurgeToken` or `RewardDistributor`,
and `BuybackBurner.returnToTreasury` refuses `asset == address(resurge)` (`:259-262`), so RESURGE
cannot leave the burner except by burning.

### 4.3 Disabled at launch

`mintForRelay`, `mintForBridge` and the direct `verifyAndMint` path are intended to stay off until
the relay/bridge are audited and the zk path passes the production gates. On the testnet canary,
checkpoint-anchored `submitZkDormancyClaimV2` is enabled under `zkProofVersion(bitcoin)=2` with a
10-block BTC threshold and 500 RESURGE reward; v1 stays unreachable under version 2. On mainnet,
production thresholds and zk claims remain off until every readiness gate passes
([`mainnet-readiness.md`](mainnet-readiness.md)), and the attested type-5 path stays disabled
under Option A. `submitDormancyProof` is disabled in code. At launch, only
`mintAndDistribute` through governance-authorized pools (plus the separately gated zk v2 bounty
once its policy is enabled) should be able to mint. Verify each of these on the deployed
addresses rather than trusting this table.

## 5. Key Invariants (Critical to Verify)

1. `totalStakedSupply == Σ userStakedAmount[i]` for all active stakers in each pool
2. `totalResurgeMinted <= maxMintSupply` at all times
3. `RewardDistributor.mintAndDistribute()` only callable by authorized pools
4. `rewardPerTokenStored` is monotonically non-decreasing
5. `earned(user)` always returns ≤ actual accumulated rewards (no over-minting)
6. UUPS `_authorizeUpgrade()` only callable by `TIMELOCK_ROLE` on every upgradeable contract
7. `ResurgeStakingPool` early-unstake penalty is burned (to `address(0)`), not sent to treasury; neither pool's `unstake` can be blocked by a pause (`ResurgeStakingPool.sol:272`, `DeadCoinStakingPool.sol:241`)
8. Oracle price is validated for staleness before the multiplier is used (`RewardDistributor.sol:413-437`)
9. `userReceived + treasuryReceived == totalRewardsEarned` on every dead-coin claim
10. `protocolFeeBps <= 3000` and can only change through `TIMELOCK_ROLE` (`DeadCoinStakingPool.sol:459`)
11. `RewardDistributor.totalResurgeMinted` tracks every mint path: it is written exactly once per
    successful mint in `mintAndDistribute`, `mintForRelay`, `mintForBridge` and `verifyAndMint`, and
    there is no other caller of `ResurgeToken.mint`
12. `ResurgeToken`: `cap() == initialCap() - totalBurned` and `totalSupply() + totalBurned <= initialCap()`
13. `DeskVault` holds no ETH (no `receive`/`fallback`), has no withdraw, sweep or approve function, and
    its only outflow is `burn` with a non-zero evidence hash (`DeskVault.sol:53-64`)
14. `BuybackBurner` cannot move RESURGE except by burning: no transfer path for RESURGE,
    `returnToTreasury` forbids it (`:260`), and `configureAsset` forbids RESURGE as an asset (`:227`)
15. `ExitDesk` exact-amount checks: the vault receives exactly `amount` (`ExitDesk.sol:280-288`), the
    fee asset received equals the fee charged (`:256-262`), and `msg.value` equals the fee for ETH
    (`:215-219`)
16. `ExitDesk` fee accounting: for every sale, `toFloat + toBurn + toTreasury == fee`
    (`:293-304`); `floatBalance` decreases only through `_reserveFloat` (`pricePerLot * count`,
    `:231-237`) and the timelock's `withdrawFloat` (`:339-350`)
17. Fee-asset caps are monotone: `configureFeeAsset` can only keep or lower `maxFee`, never raise it
    (`:361-380`)
18. `DeadTokenRegistry.isEligible(token) == listed && !paused`; a forbidden token can never be listed
    (`DeadTokenRegistry.sol:64-67`, `:87`)
19. `LegacyClaimRegistry`: claim status never leaves a terminal state; `consumedClaims` and
    `consumedProofs` are never cleared; a zk claim's `rewardAmount` equals `zkRewardPerClaim[chain]`
    (`:494-496`)
20. `DormancyRewardController`: for each epoch index, `walletEpochMinted <= maxRewardPerWalletPerEpoch`,
    `chainEpochMinted <= maxRewardPerChainPerEpoch` and `globalEpochMinted <= maxRewardGlobalPerEpoch`
21. `SP1DormancyVerifier`: `publicInputs` bind chain, wallet, block range, threshold **and recipient**
    (`:162-165`); each `(chainId, walletAddress)` can be rewarded once via the minting contracts'
    claimed-wallet registries (`DormancyRewardController.sol:264`, `:330-347`;
    `RewardDistributor.sol:530-543`) — the verifier no longer holds a wallet registry
22. `RewardDistributor` replay sets are write-once per key: `processedSP1Proofs` (`:541-542`) and
    `processedRelays` (`:278-280`)
23. Relay minting fails closed: any of the three relay limits at 0 reverts (`:295-298`)
24. `NonEvmStakingPool`: one staker per `(chainId, walletHash)`; only the registrant can unregister
25. `ResurgeStakingPool` staked-vote checkpoints stay consistent with `totalStakedSupply` across
    stake, unstake, compounding and delegation changes
26. `RewardDistributor` proxy storage layout stays at the 53 slots already deployed (the 30-slot
    `__gap` exists for this, `:591-598`); confirm with the upgrade-safety gate, not by inspection alone
27. No EOA holds a privileged role post-deployment on any contract in §2, including the
    non-upgradeable ones
28. `DeadCoinStakingPool._stakeInternal` credits exactly the measured balance delta: it reverts
    `FeeOnTransferNotSupported` when the received amount differs from `_amount` (`:212-216`), so
    `totalStakedSupply` never exceeds the tokens actually held
29. Retiring a pool never strands claims: `removeStakingPool` sets the pool's rate to 0
    (`StakingPoolManager.sol:283`) and **keeps** its distributor authorization, and
    `deauthorizeRetiredPool` refuses to revoke authorization while `rewardRatePerSecond != 0`,
    `totalStakedSupply != 0`, or `outstandingRewards() != 0` (`:312-317`)
30. v2 checkpoint verification binds the configured EIP-712/EIP-1271 signer, chain id, verifier
    domain, coverage (`indexedFromHeight`/`indexedHeight`), tip height/hash, activity root,
    checkpoint time, and monotonic nonce; freshness (`maxCheckpointAge`), `nonceLag`,
    `tipHeight == indexedHeight`, and non-zero tip/root fail closed
31. v2 `sourceAddressHash`, `proofHashV2`, SMT proof (256 siblings, canonical wallet strings,
    1–128-byte wallets, empty leaf fails), last-activity/first-seen constraints, and the fixed
    `zkRewardPerClaim` binding match across Solidity, the SP1 guest, ChronoNode, and BaaLS
32. The launch policy keeps `DORMANCY_ORACLE_ROLE` and `RELAY_MINTER_ROLE` ungranted on mainnet,
    type-5 attested claims disabled, and the BaaLS submitter non-authoritative (relayer only)

## 6. Known Issues / Acknowledged Risks

| # | Issue | Severity | Status | Notes |
|---|---|---|---|---|
| 1 | OZ v5 removed `ReentrancyGuardUpgradeable` | Informational | Resolved in repo | Local shim at `contracts/utils/ReentrancyGuardUpgradeable.sol`: ERC-7201 slot `0x9b779b17…55f00`, `__ReentrancyGuard_init()` sets `NOT_ENTERED = 1`, so it is proxy-safe. OZ's v5 alternatives are the non-upgradeable guard and the transient variant; the shim keeps the storage-based slot for chains without EIP-1153. |
| 2 | Dead-coin tokens that charge a transfer fee or rebase | Medium | Mitigated in code, still an admission rule | `_stakeInternal` now measures the balance delta and reverts `FeeOnTransferNotSupported` when it differs from `_amount` (`:212-216`), so such a token cannot be staked and accounting cannot drift. Residual risk: a token that starts charging a fee *after* listing bricks staking for its holders, so admission rules still apply (`docs/economics.md` §3). |
| 3 | `mintAndDistribute` has no per-epoch or per-period cap | High | Acknowledged (design) | Authority is the only gate. A pool with a high rate and thin stake can mint its whole accrual at once, up to `maxMintSupply`. Rate changes are timelock calls with no expiry. |
| 4 | `mintForBridge` has no per-period cap | High | Acknowledged | `CrossChainReceiver.maxBridgeMintPerMessage` (100,000) is per message, not per day. Path is off at launch. |
| 5 | `verifyAndMint` has no epoch cap | Medium | Acknowledged | Fixed `sp1RewardAmount` per proof; total exposure is `eligible wallets × sp1RewardAmount`. Path is off at launch. Batch or multi-proof exposure should be re-reviewed before enabling. |
| 6 | Retired pools and unclaimed rewards | Low | Resolved in code | `removeStakingPool` zeroes the pool's rate (`StakingPoolManager.sol:283`) and keeps it authorized, so rewards already earned stay claimable; authorization is severed only by `deauthorizeRetiredPool`, which requires zero rate, zero staked principal, and zero `outstandingRewards()` (`:312-317`). Residual risk: deauthorization is a manual governance judgement, and pre-upgrade claims can make the saturating `outstandingRewards()` subtraction report 0 while post-upgrade rewards accrued — review at audit. |
| 7 | Chainlink oracle: single feed, no second source | Medium | Acknowledged | Stale or failed data falls back to `oracleLastPrice` or returns invalid (`RewardDistributor.sol:413-437`); `getEmissionMultiplier` returns 1× when invalid. The multiplier only applies when `dynamicRateEnabled` is true, which is false after init. |
| 8 | Governance `proposalThreshold` is a constructor value | Low | Corrected | It is **not** immutable: `GovernorSettings` exposes `updateProposalThreshold` / `updateVotingDelay` / `updateVotingPeriod`, callable only through governance. The deploy script passes `1000e18` (`scripts/deployResurgenceProtocol.js:139`), while `README.md` and this document previously said 100k; treat the script value as authoritative until a vote changes it. |
| 9 | Timelock delay is a deploy-time input | Low | Mitigated in scripts | `minDelay` comes from `resolveTimelockDelay` (`scripts/deployResurgenceProtocol.js:37-41`), which floors every mainnet chain at 2 days (`scripts/lib/timelockDelay.js:15`) and raises a lower `TIMELOCK_MIN_DELAY` with a warning (`:62-70`); testnets use the rehearsal delay (60 s on the fresh Arbitrum Sepolia hub; the default script value is 3600 s unless overridden). The floor is a script property, not a contract one: verify `getMinDelay()` on the deployed timelock. |
| 10 | `ResurgeStakingPool` vote weight while staked | Low | By design | Staked RESURGE keeps voting power via checkpoints; boosts never change vote weight (`ResurgenceGovernance.sol:167-181`). |
| 11 | Exit-desk buyback price source is new and not yet deployed | Medium | Written, needs review | `UniswapV3TwapPriceSource` prices the adapter's own pools (resolved through the Uniswap v3 factory) from a 30 min–24 h mean tick, and reverts on short history, harmonic-mean liquidity below a per-pool floor, out-of-range ticks or a zero quote (`UniswapV3TwapPriceSource.sol:172`, `:196`, `:202`). It never reads `slot0` or `liquidity()`. Floors are chosen when the RESURGE pool is seeded, and each pool must keep 30 min of observations (`increaseObservationCardinalityNext`). Until the timelock approves it, the burn share waits (`BuybackBurner` requires both `swapAdapter` and `priceSource`). |
| 16 | TWAP can be stale right after an Arbitrum sequencer outage | Low | Acknowledged | The 30-minute window can span the outage. There is no sequencer-uptime check; each buy is capped ($50 or 0.03 ETH per hour) and the timelock can set a floor price. |
| 17 | A thin RESURGE pool's TWAP can be held off-price for a whole window | Low | Acknowledged | An attacker who holds the price for 30 minutes moves the quote; the liquidity floor raises that cost and the per-buy cap bounds the gain. |
| 12 | Fee-on-transfer / rebasing tokens are rejected by the desk | Low | By design | `_pullToVault` checks the vault received exactly `amount` (`ExitDesk.sol:280-288`), so such tokens revert rather than mis-account. |
| 13 | `CrossChainSender` enables both bridge paths at construction | Low | Acknowledged | `ccipEnabled` and `relayEnabled` default to true (`:80-81`); the effective gate is hub-side authorization plus configured relay limits. |
| 14 | `BuybackBurner.buyAndBurn` is permissionless | Low | By design | The caller cannot choose amount, route or price; every buy is capped and interval-limited, and the minimum out comes from the approved price source (`:146-165`). |
| 15 | `UniswapV3SwapAdapter` has no deadline parameter | Low | By design | Targets SwapRouter02, whose `ExactInputParams` has no deadline (`UniswapV3SwapAdapter.sol:8-19`). Buys are capped and permissionless, so a stale transaction can only fill at a price the burner already refuses. |
| 18 | `LegacyClaimRegistry` and `DormancyRewardController` pause guards are inert | Medium | Resolved pre-audit | Both inherit `PausableUpgradeable` and gate entry points with `whenNotPaused` but originally exposed no `pause()`/`unpause()`. Fixed in commit `f302d7b` with timelock-only pause/unpause entrypoints, regression tests, and testnet upgrade `181759…25089` / `0xf57d7438…83f4` on 2026-12-16. |
| 19 | `maxRewardPerClaim` not enforced on zk claim paths | Medium | Resolved pre-audit | `_prepareZkClaim` now fails closed when the fixed zk reward exceeds `policy.maxRewardPerClaim` (commit `f302d7b`, testnet upgrade 2026-12-16); legacy claims remain quarantined above the cap and zk claims revert. |
| 20 | Retired-pool outstanding check can saturate | Low | Acknowledged (audit) | Pre-upgrade claims can make `totalClaimed > totalAccrued`; `outstandingRewards()` saturates to 0, so post-upgrade accrued rewards could coexist with a zero reading. See finding 12 in `docs/contract-reviews.md`. |
| 21 | BaaLS `POST /api/v1/oracle/attest` does not pin the operator key | Medium (testnet attested path) | Mitigated in code (`a121246`) | BaaLS accepts `oracle.oracle_signer_pubkeys` / `BAALS_ORACLE_SIGNER_PUBKEYS` and rejects proofs whose `signer_pubkey` is not in the allowlist; Dedi (`6a7b53e2…40d6`) and prlt (`9d976963…65bca`) are configured, and a live non-allowlisted synthetic proof returned HTTP 400. Empty allowlists log a warning; mainnet keeps the attested path closed (Option A). |
| 22 | Readiness checker is an automated subset, not full gate proof | Informational | Documented 2026-12-16 | `checkMainnetReadiness.js` binds indexer signers to the live checkpoint signer, checks the configured submitter's roles, and validates evidence structure/syntax; it does not verify adoption tx hashes on chain, enumerate other role holders/policies, hash the guest ELF, prove the 6 h cycle, or run gate 9's audit/bytecode/cargo/monitoring commands. Gate 9 outputs and raw evidence must be retained separately; `ATTESTATION_SIGNOFF` and Option A role revocation are operational checks. |

## 7. Test Coverage

Counts below are derived from the `test/` directory listing; the latest local pass counts and
live verification outputs are recorded in §9.

- **51** JavaScript files under `test/`, of which **47** match `*.test.js` (Hardhat + Mocha + Chai;
  the other four — `RoleTest.js`, `SimpleStakingTest.js`, `SimpleTest.js`, `StakingRewardsTest.js` —
  are legacy helper/entry scripts from the initial commit)
- **5** Foundry-style helper contracts at `test/` root (`DeadCoinStakingPoolTest.sol`,
  `GovernanceTest.sol`, `ResurgeTokenTest.sol`, `RewardDistributorTest.sol`,
  `StakingPoolManagerTest.sol`)
- **8** Foundry fuzz suites under `test/fuzz/`, configured by `foundry.toml` (`test = "test/fuzz"`,
  `fuzz.runs = 256`, solc 0.8.24, `evm_version = "cancun"`):
  - `test/fuzz/DormancyOracle.t.sol`
  - `test/fuzz/DormancyOracleE2E.t.sol`
  - `test/fuzz/LegacyClaimFuzz.t.sol`
  - `test/fuzz/NonEvmStakingPool.t.sol`
  - `test/fuzz/ResurgeStakingFuzz.t.sol`
  - `test/fuzz/RewardDistributorFuzz.t.sol`
  - `test/fuzz/SP1Integration.t.sol`
  - `test/fuzz/StakingPoolFuzz.t.sol`

Hardhat files, by area:

- Unit: `ResurgeToken`, `DeadCoinStakingPool`, `ResurgeStakingPool`, `RewardDistributor`,
  `StakingPoolManager`, `StakingPoolManagerAdvanced`, `ResurgenceGovernance`
- Mint authorization: `MintAuthorizationHardening.test.js` (SP1 reward amount, relay limits,
  role gating), `SecurityRoles.test.js`, `BaaLSRelay.test.js`
- Claims: `LegacyAssetClaimEngine.test.js`, `ZkV2Claim.test.js`, `SP1DormancyVerifierV2.test.js`,
  `ZkPublicValuesVector.test.js` (pinned v1 public-values encoding),
  `ExitDesk.test.js`, `ExitDeskParams.test.js` (the launch values in
  `scripts/exitDesk/params.arbitrum.js` against the real contracts), `BuybackBurner.test.js`,
  `ExitDeskDeployPlan.test.js`, `ExitDeskLaunchChecks.test.js`, `ExitDeskFork.test.js` (skipped unless
  `FORK_ARBITRUM=true`), `UniswapV3TwapPriceSource.test.js` (TWAP maths,
  quoting, refusals, deploy checks, and the source wired into `BuybackBurner`),
  `UniswapV3TwapPriceSourceFork.test.js` (real Arbitrum USDC/WETH pool; skipped unless
  `FORK_ARBITRUM=true`; passed live 2026-12-14 — these two are the 2 pending Hardhat cases)
- Integration: `integration/fullLifecycle`, `integration/LaceE2EIntegration`,
  `integration/GovernanceCycle`, `integration/StakingRewardCycle`, `integration/UpgradePreservation`
- Cross-chain: `CrossChainCCIP.test.js`, `crosschain/CrossChain.test.js`
- Security: `SecurityIntegration.test.js` (reentrancy, access control, supply invariants, pause),
  `SecurityRoles.test.js`
- Deployment and pool-retirement semantics: `test/TimelockDelay.test.js` (timelock floor), plus the
  pause-withdrawal, fee-on-transfer rejection and retired-pool claim cases added to
  `DeadCoinStakingPool.test.js`, `ResurgeStakingPool.test.js` and `StakingPoolManager.test.js`
- Governance and launch tooling (scripts, not contracts, but they exercise the real contracts):
  `GovernanceTiming.test.js`, `GovernanceGuard.test.js` (mainnet address guard),
  `MintingParams.test.js`, `RoleRevocationPlan.test.js`, `TokenAuthorityPlan.test.js`,
  `TrustModel.test.js`, `VestingDelegate.test.js`, `AttestationResolution.test.js` (Option A
  record-only proposal), `OperationsMonitor.test.js`, `CreateBackfillEvidence.test.js`
- Smoke: `basic.test.js`
- Mainnet evidence tooling: `IndexerEvidence.test.js` (EIP-712 checkpoint digest/signature,
  EOA + EIP-1271 contract signers, two-indexer evidence), `MainnetEvidence.test.js` (backfill
  coverage/guest ELF/GID validation)
- Randomized: `randomized/StakingRandomized.test.js`

Gaps an auditor should treat as real: no mainnet-fork suite, no formal verification, no test that
runs the exit-desk buyback against a live Uniswap pool (there is no pool yet), and no proof-level
test of the SP1 guest program in this repository (the verifier contract is tested against mocks;
the real v2 proof/claim was exercised live on the Arbitrum Sepolia canary and is recorded in
`docs/testnet.md`).

## 8. Deployment Sequence (for auditor reference)

Hub, single chain v1:

1. Deploy `ResurgeToken` (UUPS proxy, `initialize(admin, 1e27)`)
2. Deploy `ResurgenceTimelockController` (`minDelay` from `TIMELOCK_MIN_DELAY`)
3. Deploy `RewardDistributor` (UUPS proxy, `maxMintSupply = 500e18`), then grant `MINTER_ROLE` on
   `ResurgeToken` to it
4. Deploy `DeadCoinStakingPool` implementation (logic only), then `StakingPoolManager` (UUPS proxy)
5. Deploy `ResurgeStakingPool` (UUPS proxy) and authorize it in `RewardDistributor`
6. Deploy `ResurgenceGovernance`, then make it proposer and executor on the timelock and revoke the
   deployer's roles
7. Claims (Phase A wiring / Phase E): `SP1DormancyVerifier` → `DormancyRewardController` (UUPS) →
   `LegacyClaimRegistry` (UUPS) → wire `setRewardController`, `setSP1DormancyVerifier`, authorize
   the controller as a staking pool, and set policies, zk rewards and epoch caps
8. Exit desk (separate deploy, see `docs/exit-desk.md:50-58`): `DeadTokenRegistry`, `DeskVault`,
   `BuybackBurner`, `ExitDesk` (all UUPS) → configure fee assets and buyback limits, fund the float,
   list tokens with evidence. `UniswapV3SwapAdapter` and the price source come later, once a RESURGE
   market exists
9. Grant `TIMELOCK_ROLE` on `RewardDistributor` to `StakingPoolManager`, then renounce every
   deployer role on every contract, including `CrossChainReceiver`, `CrossChainSender` and
   `SP1DormancyVerifier` ownership (transferred with `transferOwnership` / `acceptOwnership`)

`ResurgeTokenPreBurnCapV1` in `contracts/mocks/` is a test fixture for the burn-lowers-cap upgrade
test and must never be deployed to a live chain.

## 9. Build & Verify

```bash
npm install
npx hardhat compile
npx hardhat test                                    # Hardhat suite
npx hardhat run scripts/checkUpgrades.js            # upgrade-safety gate (storage layout + impl checks)
forge test                                          # Foundry suites under test/fuzz
```

`scripts/checkUpgrades.js` checks implementation rules plus storage compatibility against
`.openzeppelin/*.json` and against `storage-layouts/*.json` (baselines for `DeadCoinStakingPool`
and `NonEvmStakingPool`, which run behind raw ERC1967 proxies the OpenZeppelin plugin never
recorded; added 2026-12-17, tooling only, no contract change), and warns about any UUPS contract
with no recorded layout. `scripts/checkAuditRefs.js` verifies that every `Contract.sol:LINE`
reference in this document still points at real code (wired into CI, so the package cannot rot as
the code moves).

Last run locally on the freeze candidate and re-run on merged `main`, 2026-12-16: `hardhat test`
**682 passing, 2 pending** (the pending cases are the two Arbitrum fork tests, gated behind
`FORK_ARBITRUM=true` so CI stays offline), `forge test` **69 passing** (9 test contracts in 8
files), `checkUpgrades` OK (12 implementations, 3 manifests), `checkAuditRefs` 21/21.
After the 2026-12-16 verification corrections and claim hardening: `checkUpgrades` 12/3,
`checkAuditRefs` 21/21, `guardMainnetDeploys` 17 manifests, frontend typecheck/static build green,
subgraph codegen/build green, live `verifyDeployedBytecode` 10/10 and `auditLiveAuthority` 0
failures/3 expected warnings. Before the price source: 656 passing, 1 pending on `main`.
Live checks (re-run 2026-12-15): `verifyDeployedBytecode` 10/10 active in-scope deployments,
`auditLiveAuthority` 0 failures (3 expected testnet warnings: missing RATE_SETTER_ROLE getter,
legacy timelock CANCELLER_ROLE held by test wallet, and premint-vs-mint gap reconciling to the
990k timelock vesting plus 416 cross-chain E2E mint), and `checkMainnetReadiness` correctly
reports the remaining mainnet gates as open while the canary stays bounded.

### 9.1 Deployment matches this build (fresh hub, 2026-12-14)

`scripts/verifyDeployedBytecode.js` reads each core proxy's EIP-1967 implementation slot from chain
and compares the deployed code with this repository's artifacts. It masks each immutable's byte
ranges (from the build-info's `immutableReferences`) on both sides, compares the CBOR metadata
trailer separately, and checks that every UUPS implementation's `__self` immutable equals its own
address (`scripts/lib/bytecodeCompare.js`, covered by `test/BytecodeCompare.test.js`).

Against the fresh Arbitrum Sepolia hub after the v2 registry/controller upgrade
(`subgraph/subgraph.yaml` addresses plus the active claim-path contracts from the deployment and
zk-v2 manifests), 2026-12-14: **10 of 10 active in-scope deployments run this repository's
code** (9 are byte-identical including metadata and immutables; `NonEvmStakingPool` has the same
executable code with only a metadata trailer difference). These 10 are the 8 core hub deployments
(6 UUPS proxies plus direct Governance and Timelock), the controller proxy, and the direct V2
verifier.

| Contract | Address checked | Result |
| --- | --- | --- |
| ResurgeToken | impl `0xDe9B79F8…c7eD` | same code; `__self` = impl |
| StakingPoolManager | impl `0x32e34Bf8…908E` | same code; `__self` = impl |
| RewardDistributor | impl `0xE35Edd98…2662` | same code; `__self` = impl |
| ResurgenceGovernance | `0x3BA43307…c3f3` | same code; `_token` = ResurgeToken, `stakingPool` = ResurgeStakingPool, chain id 421614 |
| ResurgenceTimelockController | `0xe404D4A4…792B` | exact |
| ResurgeStakingPool | impl `0xe09Ef7eF…3085` | same code; `__self` = impl |
| NonEvmStakingPool | impl `0x2A6368Df…3c9c` | same code, metadata trailer differs; `__self` = impl |
| LegacyClaimRegistry | impl `0xe0d89334…25c3` | same code; `__self` = impl |
| DormancyRewardController | impl `0x3776D804…a2ac` | same code; `__self` = impl |
| SP1DormancyVerifierV2 | `0x22C9ba52…FD6E` | same code + immutables |

The retired v1 `SP1DormancyVerifier` (`0x481c3b5b…C6F`, non-upgradeable) is intentionally
excluded from the active-code run: its testnet deployment predates the round-1 source change that
removed `isWalletClaimed` (deployed code is 4,236 bytes vs 3,801 in the current artifact), and
under `zkProofVersion=2` the v1 claim entrypoint is unreachable/version-gated. It is retired
from the active path and has no upgrade path; auditors should inspect its historical bytecode
only as retired surface. The DEADTEST pool is a testnet-only pool fixture and is not part of
the core claim-path verification.

The earlier 1-of-8 result was against the retired v4 hub. Selector probes then showed that
deployment predated the hardening (no `LegacyClaimRegistry_SourceTxAlreadyConsumed`, no
`MAX_REWARD_RATE()`, and no relay, CCIP-mint or direct-SP1 paths on the distributor). The old
script could not mask immutables, so it would also have flagged a correct deployment; the fresh
hub needed the masking to show that it matches.

Re-run after any deploy or upgrade: `RPC_URL=<arbitrum-sepolia-rpc> node scripts/verifyDeployedBytecode.js`
(exits 1 if any executable code differs).

## 10. Audit freeze record (candidate, 2026-12-16)

This is the evidence-package freeze record for audit invitations. The auditor engagement must tag
and re-confirm these refs at kickoff; any in-scope code change after kickoff requires written
scope agreement. Documentation/evidence-only commits after the source refs do not move the
contracts tree.

| Artifact | Frozen ref / hash |
|---|---|
| Protocol contracts tree | `f302d7bc98901cb89eb4c670df7360738b9e1f83` (last commit changing `contracts/`; `git rev-parse f302d7b:contracts` = `7568548ff2464731563dfe5642a9964da9498afa`) |
| Protocol evidence/docs snapshot | `4fefcdb9efb0752c8226bdd6dee3ce9276da1433` evidence snapshot, plus 2026-12-16 verification/claim-hardening commits on `main` (§10 added in `d4da023`); freeze again at kickoff |
| Claim-hardening upgrade manifest | `deployments/upgrade-claim-hardening-20261216.json` sha256 `096c98d56003b61395f673f2bfa882179e1199ab0a40d5fc6d994032e973ce92` (implementations `0xe0d89334…25c3` / `0x3776D804…a2ac`, proposal `181759…25089`) |
| ChronoNode | `af3c704c46bd0b5aadc54d923313c263e4a924d2`; release (`--features zkvm`) binary sha256 `914972fbde18279811d3c300e5d345d57414b22aca65642c454918e790a2d535` (deployed to Dedi and prlt 2026-12-16) |
| BaaLS | `33e29f4a5dfd3e26debd55e32f7c33324e97c3f0`; Dedi and prlt binary sha256 `bcb3d09a2ebfe925f61b2110dc6839a4f4807ec3fa9bc6fda073186ebe2cb920` (operator allowlist configured on both hosts) |
| Guest v2 ELF / program ID | ELF sha256 `88255a49154808b8e1e9aaf4272277eec5fe0ab0983cb675292fa507dc3bfb7e`; program ID `0x003a5fbe608a3e35ca84ac4fe9a96043e3bc7e85e98d172ac9e86bc237f986d6` (`deployments/zk-verifier-v2-1797267213989.json`) |
| Deployed hub manifest | `deployments/resurgence-deployment-manifest-20261213T190000Z.json` sha256 `6a2bfd4df10e4e43ca3200f8488e3dbce3492f012fac0967aad18a57a2fe2dc8` |
| Checkpoint Safe manifest | `deployments/checkpoint-safe-421614.json` sha256 `5d11a5dcf6e7fc9879e5239c89d5db08d5c88cbd7a4b3771eecc9c4bb6d776eb` |
| Fresh-hub cross-chain manifests | hub `deployments/crosschain-hub-421614.json` sha256 `fb6b2068976ee89cd120df001867dc217cd7e067f8b2dd9cfe940514500f76cd`; spoke `deployments/crosschain-base-spoke-421614.json` sha256 `4be5d152fbb70feba7aff763f694aca017ef7459a3ea68d8fcba3dd078f947cd`; E2E `deployments/base-spoke-e2e-421614.json` sha256 `371f70a0e74d01befeb9e454c71d8d2c1b9d6a795b32864ef12a09c264c7e99b` |
| Canary indexer evidence | `deployments/indexer-evidence-421614.json` sha256 `ec83d02f0549dbb5e852e8c6c1213e960ee3c144bb6fe9fb2c776e34ff091844` (tip `980350`, root `0x77e4039c…7b875`, 1,324,195 leaves) |
| Canary backfill/ELF evidence | `deployments/backfill-evidence-421614.json` sha256 `02a9cd4349c102749b3714d95d690670485f46bfd148c486a9da66c3190a564a` (coverage `980044..980350`, cycle `2026-12-15T19:47:51Z..2026-12-16T01:49:53Z`) |

Reproduction checks on this freeze: Hardhat `682 passing, 2 pending`; Foundry `69 passed`;
`checkUpgrades` OK (12 implementations, 3 manifests); `checkAuditRefs` 21/21;
`guardMainnetDeploys` 17 manifests; `verifyDeployedBytecode` 10/10 active in-scope deployments;
`auditLiveAuthority` 0 failures/3 expected testnet warnings; `checkMainnetReadiness` with canary
evidence and submitter reports `NOT READY (5 gate(s) open)`; ChronoNode default tests `290`,
`--features zkvm` tests `299`, fmt/clippy/release green and `cargo audit` exits 0 under 2
configured ignores with 20 warnings; BaaLS tests `176`, fmt/clippy green, `cargo audit` 0
vulnerabilities (5 allowed warnings); deployed release binaries max `GLIBC_2.39` on glibc `2.43`.
Claim hardening and verification corrections (2026-12-16) updated contracts, tests, scripts,
subgraph mapping, frontend states, sibling-repo code/docs and the testnet upgrade; the production
thresholds remain off (`btcMin=10`, `dogeMin=0`) and no mainnet deployment exists.

## 11. Contact

- GitHub: https://github.com/kdsmith18542/Resurgence-Protocol
- Email: grywrm1337@gmail.com
- Engagement request: [`audit-rfp.md`](audit-rfp.md)
- Security disclosures: see [`SECURITY.md`](../SECURITY.md)
