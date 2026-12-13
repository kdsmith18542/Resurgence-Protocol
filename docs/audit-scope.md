# Resurgence Protocol — Audit Scope & Submission Package

> For professional security auditors. This document defines the scope, architecture, minting paths,
> known issues, and testing status for the Resurgence Protocol **pre-audit** package.
>
> **No audit has been performed yet.** This package is what an auditor would receive. Nothing here
> asserts that a review happened, that findings were fixed, that CI is green, or that any contract is
> deployed on a mainnet. Proxy manifests in `.openzeppelin/` cover testnets only.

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
scope. Line counts are exact (`wc -l`) in the working tree this package was written against.

| Contract | File | Lines | Area | Proxy? | Priority |
|---|---|---|---|---|---|
| `ResurgeToken` | `contracts/ResurgeToken.sol` | 123 | Token | UUPS | **Critical** |
| `RewardDistributor` | `contracts/RewardDistributor.sol` | 579 | Minting | UUPS | **Critical** |
| `DeadCoinStakingPool` | `contracts/DeadCoinStakingPool.sol` | 452 | Pool | UUPS (one `ERC1967Proxy` per coin, deployed by the manager) | **Critical** |
| `ResurgeStakingPool` | `contracts/ResurgeStakingPool.sol` | 463 | Pool | UUPS | **Critical** |
| `DormancyRewardController` | `contracts/DormancyRewardController.sol` | 356 | Claims / minting | UUPS | **Critical** |
| `LegacyClaimRegistry` | `contracts/LegacyClaimRegistry.sol` | 639 | Claims / minting | UUPS | **Critical** |
| `SP1DormancyVerifier` | `contracts/SP1Verifier.sol` | 275 | Claims / proof verification | None (`Ownable2Step`, constructor) | **Critical** |
| `ExitDesk` | `contracts/exitdesk/ExitDesk.sol` | 446 | Exit desk | UUPS | **Critical** |
| `BuybackBurner` | `contracts/exitdesk/BuybackBurner.sol` | 284 | Exit desk / burn | UUPS | **Critical** |
| `DeskVault` | `contracts/exitdesk/DeskVault.sol` | 70 | Exit desk / custody | UUPS | **Critical** |
| `StakingPoolManager` | `contracts/StakingPoolManager.sol` | 456 | Factory / registry | UUPS | High |
| `ResurgenceGovernance` | `contracts/ResurgenceGovernance.sol` | 237 | Governance | None | High |
| `ResurgenceTimelockController` | `contracts/ResurgenceTimelockController.sol` | 24 | Governance | None | High |
| `DeadTokenRegistry` | `contracts/exitdesk/DeadTokenRegistry.sol` | 144 | Exit desk allow-list | UUPS | High |
| `UniswapV3SwapAdapter` | `contracts/exitdesk/UniswapV3SwapAdapter.sol` | 103 | Exit desk / swap route | None (immutable, no owner) | High |
| `CrossChainReceiver` | `contracts/CrossChainReceiver.sol` | 123 | Bridge (Phase E) | None (immutable router) | High |
| `CrossChainSender` | `contracts/CrossChainSender.sol` | 184 | Bridge (Phase E) | None (immutable router, LINK) | High |
| `ReentrancyGuardUpgradeable` (local shim) | `contracts/utils/ReentrancyGuardUpgradeable.sol` | 50 | Library | — | High |
| `NonEvmStakingPool` | `contracts/NonEvmStakingPool.sol` | 165 | Registration only | UUPS | Medium |
| `ISP1DormancyVerifier` | `contracts/interfaces/ISP1DormancyVerifier.sol` | 20 | Interface | — | Low |
| `IRewardDistributor` | `contracts/interfaces/IRewardDistributor.sol` | 17 | Interface | — | Low |
| `IExitDeskTypes` (`IDeadTokenRegistry`, `ISanctionsList`) | `contracts/exitdesk/IExitDeskTypes.sol` | 13 | Interface | — | Low |
| `IBuyback` (`IBuybackSwapAdapter`, `IBuybackPriceSource`) | `contracts/exitdesk/IBuyback.sol` | 23 | Interface | — | Low |
| `MockOracle` | `contracts/MockOracle.sol` | 39 | Test-only | None | Low (testnet only) |
| `ERC20Mock` | `contracts/ERC20Mock.sol` | 16 | Test-only | None | Low |
| `MockBuybackParts` | `contracts/mocks/MockBuybackParts.sol` | 91 | Test-only | None | Low |
| `MockCCIPRouter` | `contracts/mocks/MockCCIPRouter.sol` | 88 | Test-only | None | Low |
| `MockExitDeskTokens` | `contracts/mocks/MockExitDeskTokens.sol` | 61 | Test-only | None | Low |
| `MockSP1DormancyVerifier` | `contracts/mocks/MockSP1DormancyVerifier.sol` | 27 | Test-only | None | Low |
| `MockSP1Groth16Verifier` | `contracts/mocks/MockSP1Groth16Verifier.sol` | 29 | Test-only | None | Low |
| `ResurgeTokenPreBurnCapV1` | `contracts/mocks/ResurgeTokenPreBurnCapV1.sol` | 103 | Test-only (upgrade fixture) | UUPS (fixture) | Low |

The Mocks are listed so the auditor can confirm no mock reaches a production path.
`MockSP1DormancyVerifier` accepts every proof and must never be set as `sp1DormancyVerifier` on a
live chain; `MockSP1Groth16Verifier` accepts only registered triples.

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
  ├─ dormant-wallet claim    → LegacyClaimRegistry → DormancyRewardController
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
  (`scripts/deployResurgenceProtocol.js:190-195`)
- `ResurgeToken.DEFAULT_ADMIN_ROLE`, `PAUSER_ROLE`, `TIMELOCK_ROLE` → TimelockController
- `RewardDistributor.TIMELOCK_ROLE` → TimelockController **and** `StakingPoolManager` (granted at
  `scripts/deployResurgenceProtocol.js:200` so `addStakingPool` can authorize pools)
- `SP1_VERIFIER_ROLE`, `RELAY_MINTER_ROLE`, `DORMANCY_ORACLE_ROLE`, `ORACLE_MANAGER_ROLE`,
  `EMERGENCY_PAUSER` → governance-selected addresses; none should be an EOA at launch
- `DormancyRewardController` must itself be in `RewardDistributor.authorizedStakingPools`, because
  `mintReward` calls `mintAndDistribute` (`DormancyRewardController.sol:304`)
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
| `mintAndDistribute(to, amount)` | `RewardDistributor.sol:236` | `authorizedStakingPools[msg.sender]`, `whenNotPaused`, `nonReentrant` | `maxMintSupply` only — **no per-tx or per-period cap** | Live for authorized pools |
| `mintForBridge(user, amount)` | `RewardDistributor.sol:350` | `authorizedBridges[msg.sender]` | `maxMintSupply`; the receiver's `maxBridgeMintPerMessage` (100,000) is a **per-message** cap only (`CrossChainReceiver.sol:56`, `:79`) | Off: no receiver deployed or authorized |
| `mintForRelay(user, amount, chainId, sender, nonce)` | `RewardDistributor.sol:259` | `RELAY_MINTER_ROLE`, approved `(sourceChainId, crossChainSender)`, replay key | `maxRelayMintPerTx` + `maxRelayMintPerPeriod` per period ≤ 30 days, **fails closed at 0** (`:289-301`) | Off: limits unset, no role holder |
| `verifyAndMint(...)` | `RewardDistributor.sol:508` | `SP1_VERIFIER_ROLE`, verifier set, unique proof | Fixed `sp1RewardAmount` per proof; **no epoch cap** (`:491-493`); one claim per source wallet (`SP1Verifier.sol:171-173`) | Off: verifier unset, amount 0 |
| `submitDormancyProof(...)` | `RewardDistributor.sol:483` | — | — | **Disabled in code**: always reverts `RewardDistributor_LegacyPathDeactivated` (`:487`) |
| `mintReward(user, amount, chainId)` | `DormancyRewardController.sol:288` | `onlyRegistry` + `whenNotPaused` | Per-wallet 100k, per-chain 1M and **global 1M per 7-day epoch** (`:150-153`, `:295-301`); epochs advance lazily (`:159-165`) | On only if the registry is wired, the controller is an authorized pool, and a claim policy is enabled (`LegacyClaimRegistry.sol:644`) |
| `submitLegacyClaim` / `submitTransferClaim` / `submitZkDormancyClaim` / `releaseClaim` | `LegacyClaimRegistry.sol:280`, `:290`, `:400`, `:484` | Oracle role or EIP-712 attestation; zk claim needs an SP1 proof and a governance-set fixed reward (`:404-406`) | Policy caps (`maxRewardPerClaim`, plus `maxRewardPerEpoch` enforced per one-day epoch), source-transaction replay (`consumedSourceTxHashes`, all paths), campaign budget (`:374-380`), then the controller's epoch caps | On only if policies, controller and zk rewards are configured |

### 4.2 Burn paths

| Function | Contract | Guard | Effect |
|---|---|---|---|
| `burn` / `burnFrom` | `ResurgeToken.sol` (ERC20Burnable) | Any holder | `totalBurned += amount`, which lowers `cap()` by the same amount (`:104-106`, `:90-92`). Burns never create mint room. |
| `unstake` (early-unstake penalty) | `ResurgeStakingPool.sol:257` | `nonReentrant` only — deliberately **not** `whenNotPaused`, so a pause cannot trap principal | Penalty `earlyUnstakePenaltyBps` (500 default, ≤ 2500 cap at `:440`) is burned; the rest returns to the staker. `DeadCoinStakingPool.unstake` (`:225`) follows the same rule. |
| `buyAndBurn(asset)` | `BuybackBurner.sol:171-182` | Anyone, `whenNotPaused` | Spends up to `maxAmountPerBuy` through the timelock-approved adapter and burns **all** RESURGE the burner holds |
| `burnHeld()` | `BuybackBurner.sol:208-214` | Anyone, `whenNotPaused` | Burns RESURGE sent to the burner |
| `burn(token, amount, evidenceHash)` | `DeskVault.sol:53-64` | `TIMELOCK_ROLE` | Sends **dead tokens** to `0x…dEaD`; not a RESURGE burn |
| exit-desk fee split | `ExitDesk.sol:293-304` | — | No mint and no burn: splits `burnOwed` / `treasuryOwed`; `forwardBurnShare` (`:310-316`) sends the burn share to `BuybackBurner` |

**Guarded by design:** no exit-desk contract holds a role on `ResurgeToken` or `RewardDistributor`,
and `BuybackBurner.returnToTreasury` refuses `asset == address(resurge)` (`:259-262`), so RESURGE
cannot leave the burner except by burning.

### 4.3 Disabled at launch

`mintForRelay`, `mintForBridge` and `verifyAndMint` are intended to stay off until Phase A is
completed outside the contracts (zk program fields, chosen limits, role holders) and until Phase E
for the bridge. `submitDormancyProof` is disabled in code. At launch, only `mintAndDistribute`
through governance-authorized pools should be able to mint. Verify each of these on the deployed
addresses rather than trusting this table.

## 5. Key Invariants (Critical to Verify)

1. `totalStakedSupply == Σ userStakedAmount[i]` for all active stakers in each pool
2. `totalResurgeMinted <= maxMintSupply` at all times
3. `RewardDistributor.mintAndDistribute()` only callable by authorized pools
4. `rewardPerTokenStored` is monotonically non-decreasing
5. `earned(user)` always returns ≤ actual accumulated rewards (no over-minting)
6. UUPS `_authorizeUpgrade()` only callable by `TIMELOCK_ROLE` on every upgradeable contract
7. `ResurgeStakingPool` early-unstake penalty is burned (to `address(0)`), not sent to treasury; neither pool's `unstake` can be blocked by a pause (`ResurgeStakingPool.sol:257`, `DeadCoinStakingPool.sol:225`)
8. Oracle price is validated for staleness before the multiplier is used (`RewardDistributor.sol:402-437`)
9. `userReceived + treasuryReceived == totalRewardsEarned` on every dead-coin claim
10. `protocolFeeBps <= 3000` and can only change through `TIMELOCK_ROLE` (`DeadCoinStakingPool.sol:440`)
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
    (`:403-406`)
20. `DormancyRewardController`: for each epoch index, `walletEpochMinted <= maxRewardPerWalletPerEpoch`,
    `chainEpochMinted <= maxRewardPerChainPerEpoch` and `globalEpochMinted <= maxRewardGlobalPerEpoch`
21. `SP1DormancyVerifier`: `publicInputs` bind chain, wallet, block range, threshold **and recipient**
    (`:164-168`); each `(chainId, walletAddress)` can be rewarded once (`:170-173`)
22. `RewardDistributor` replay sets are write-once per key: `processedSP1Proofs` (`:527-528`) and
    `processedRelays` (`:272-274`)
23. Relay minting fails closed: any of the three relay limits at 0 reverts (`:290-292`)
24. `NonEvmStakingPool`: one staker per `(chainId, walletHash)`; only the registrant can unregister
25. `ResurgeStakingPool` staked-vote checkpoints stay consistent with `totalStakedSupply` across
    stake, unstake, compounding and delegation changes
26. `RewardDistributor` proxy storage layout stays at the 53 slots already deployed (the 31-slot
    `__gap` exists for this, `:571-578`); confirm with the upgrade-safety gate, not by inspection alone
27. No EOA holds a privileged role post-deployment on any contract in §2, including the
    non-upgradeable ones
28. `DeadCoinStakingPool._stakeInternal` credits exactly the measured balance delta: it reverts
    `FeeOnTransferNotSupported` when the received amount differs from `_amount` (`:189`), so
    `totalStakedSupply` never exceeds the tokens actually held
29. Retiring a pool never strands claims: `removeStakingPool` sets the pool's rate to 0 and **keeps**
    its distributor authorization (`StakingPoolManager.sol:246`, `:272`), and
    `deauthorizeRetiredPool` refuses to revoke authorization while `rewardRatePerSecond != 0` or
    `totalStakedSupply != 0` (`:283`)

## 6. Known Issues / Acknowledged Risks

| # | Issue | Severity | Status | Notes |
|---|---|---|---|---|
| 1 | OZ v5 removed `ReentrancyGuardUpgradeable` | Informational | Resolved in repo | Local shim at `contracts/utils/ReentrancyGuardUpgradeable.sol`: ERC-7201 slot `0x9b779b17…55f00`, `__ReentrancyGuard_init()` sets `NOT_ENTERED = 1`, so it is proxy-safe. OZ's v5 alternatives are the non-upgradeable guard and the transient variant; the shim keeps the storage-based slot for chains without EIP-1153. |
| 2 | Dead-coin tokens that charge a transfer fee or rebase | Medium | Mitigated in code, still an admission rule | `_stakeInternal` now measures the balance delta and reverts `FeeOnTransferNotSupported` when it differs from `_amount` (`:189`), so such a token cannot be staked and accounting cannot drift. Residual risk: a token that starts charging a fee *after* listing bricks staking for its holders, so admission rules still apply (`docs/economics.md` §3). |
| 3 | `mintAndDistribute` has no per-epoch or per-period cap | High | Acknowledged (design) | Authority is the only gate. A pool with a high rate and thin stake can mint its whole accrual at once, up to `maxMintSupply`. Rate changes are timelock calls with no expiry. |
| 4 | `mintForBridge` has no per-period cap | High | Acknowledged | `CrossChainReceiver.maxBridgeMintPerMessage` (100,000) is per message, not per day. Path is off at launch. |
| 5 | `verifyAndMint` has no epoch cap | Medium | Acknowledged | Fixed `sp1RewardAmount` per proof; total exposure is `eligible wallets × sp1RewardAmount`. Path is off at launch. Batch or multi-proof exposure should be re-reviewed before enabling. |
| 6 | Retired pools and unclaimed rewards | Low | Resolved in code | `removeStakingPool` now zeroes the pool's rate and keeps it authorized, so rewards already earned stay claimable (`StakingPoolManager.sol:246`); authorization is severed only by `deauthorizeRetiredPool`, which requires a zero rate and zero staked principal (`:283`). Residual risk: the deauthorization is still a manual governance judgement — call it only after every claim has landed. |
| 7 | Chainlink oracle: single feed, no second source | Medium | Acknowledged | Stale or failed data falls back to `oracleLastPrice` or returns invalid (`RewardDistributor.sol:402-437`); `getEmissionMultiplier` returns 1× when invalid. The multiplier only applies when `dynamicRateEnabled` is true, which is false after init. |
| 8 | Governance `proposalThreshold` is a constructor value | Low | Corrected | It is **not** immutable: `GovernorSettings` exposes `updateProposalThreshold` / `updateVotingDelay` / `updateVotingPeriod`, callable only through governance. The deploy script passes `1000e18` (`scripts/deployResurgenceProtocol.js:118`), while `README.md` and this document previously said 100k; treat the script value as authoritative until a vote changes it. |
| 9 | Timelock delay is a deploy-time input | Low | Mitigated in scripts | `minDelay` comes from `resolveTimelockDelay` (`scripts/deployResurgenceProtocol.js:28`), which floors every mainnet chain at 2 days (`scripts/lib/timelockDelay.js:15`) and raises a lower `TIMELOCK_MIN_DELAY` with a warning (`:62-70`); testnets keep 3600 s. The floor is a script property, not a contract one: verify `getMinDelay()` on the deployed timelock. |
| 10 | `ResurgeStakingPool` vote weight while staked | Low | By design | Staked RESURGE keeps voting power via checkpoints; boosts never change vote weight (`ResurgenceGovernance.sol:167-181`). |
| 11 | Exit-desk buyback has no price source in this repo | Medium | Open | `BuybackBurner` requires both `swapAdapter` and `priceSource` before any buy (`:146-148`), so the burn share waits. The price source must be time-weighted (≥ 30 min) with a liquidity floor and needs its own review (`docs/exit-desk.md:19-21`). |
| 12 | Fee-on-transfer / rebasing tokens are rejected by the desk | Low | By design | `_pullToVault` checks the vault received exactly `amount` (`ExitDesk.sol:280-288`), so such tokens revert rather than mis-account. |
| 13 | `CrossChainSender` enables both bridge paths at construction | Low | Acknowledged | `ccipEnabled` and `relayEnabled` default to true (`:80-81`); the effective gate is hub-side authorization plus configured relay limits. |
| 14 | `BuybackBurner.buyAndBurn` is permissionless | Low | By design | The caller cannot choose amount, route or price; every buy is capped and interval-limited, and the minimum out comes from the approved price source (`:146-165`). |
| 15 | `UniswapV3SwapAdapter` has no deadline parameter | Low | By design | Targets SwapRouter02, whose `ExactInputParams` has no deadline (`UniswapV3SwapAdapter.sol:8-19`). Buys are capped and permissionless, so a stale transaction can only fill at a price the burner already refuses. |

## 7. Test Coverage

Counts below are derived from the `test/` directory listing. **No pass/fail count is claimed here**;
the suite has not been run for this package.

- **29** JavaScript files under `test/`, of which **25** match `*.test.js` (Hardhat + Mocha + Chai)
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
- Claims: `LegacyAssetClaimEngine.test.js`, `ExitDesk.test.js`, `ExitDeskParams.test.js`
  (the launch values in `scripts/exitDesk/params.arbitrum.js` against the real contracts),
  `BuybackBurner.test.js`
- Integration: `integration/fullLifecycle`, `integration/LaceE2EIntegration`,
  `integration/GovernanceCycle`, `integration/StakingRewardCycle`, `integration/UpgradePreservation`
- Cross-chain: `CrossChainCCIP.test.js`, `crosschain/CrossChain.test.js`
- Security: `SecurityIntegration.test.js` (reentrancy, access control, supply invariants, pause),
  `SecurityRoles.test.js`
- Deployment and pool-retirement semantics: `test/TimelockDelay.test.js` (timelock floor), plus the
  pause-withdrawal, fee-on-transfer rejection and retired-pool claim cases added to
  `DeadCoinStakingPool.test.js`, `ResurgeStakingPool.test.js` and `StakingPoolManager.test.js`
- Randomized: `randomized/StakingRandomized.test.js`

Gaps an auditor should treat as real: no mainnet-fork suite, no formal verification, no test that
runs the exit-desk buyback against a live Uniswap pool (there is no pool yet), and no proof-level
test of the SP1 guest program (only the verifier contract against mocks).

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
`.openzeppelin/*.json`, and `scripts/checkAuditRefs.js` verifies that every `Contract.sol:LINE`
reference in this document still points at real code (wired into CI, so the package cannot rot as
the code moves).

Last run on `main`, 2026-12-13: `hardhat test` **570 passing, 1 pending** (the pending case is the
Arbitrum fork rehearsal, gated behind `FORK_ARBITRUM=true` so CI stays offline), `forge test`
**71 passing**, `checkUpgrades` OK (12 implementations, 3 manifests), `checkAuditRefs` 17/17.

### 9.1 Deployment does not match this build

`scripts/verifyDeployedBytecode.js` reads each core proxy's EIP-1967 implementation slot from chain
and compares the deployed code with this repository's artifacts. Against the Arbitrum Sepolia hub
(`subgraph/subgraph.yaml` addresses) on 2026-12-13: **1 of 8 match exactly** — only
`ResurgenceTimelockController`, which is also the only one with neither immutables nor an upgrade
path, so the method is sound and the other seven genuinely differ.

A length or metadata difference cannot by itself say *why*, so the deployed code was probed for
selectors that only exist in recent source:

| Probe | Deployed |
| --- | --- |
| `LegacyClaimRegistry_SourceTxAlreadyConsumed(bytes32)` (added with the source-tx replay guard) | **absent** |
| `MAX_REWARD_RATE()` (added with the reward-rate bound) | **absent** |
| `ClaimMinted(bytes32,address,uint256)` (long-standing) | present |
| `stake(uint256,address)` (long-standing) | present |
| `mintForRelay(address,uint256,address,uint256)` (Phase E relay path) | **absent** on the distributor implementation |
| `mintForBridge(address,uint256)` (CCIP mint path) | **absent** on the distributor implementation |
| `verifyAndMint(bytes,bytes)` (direct SP1 path) | **absent** on the distributor implementation |
| `setRelayLimits(uint256,uint256,uint256)` / `maxRelayMintPerTx()` | **absent** on the distributor implementation |
| `submitDormancyProof(...)` / `sp1DormancyVerifier()` | present on the distributor implementation |

The last five rows come from probing the deployed `RewardDistributor` implementation
(`0x1CAcC32F…bFBe`) for the selectors in this build. So the live distributor is not merely an older
build of the same feature set: the relay, CCIP-mint and direct-SP1 paths that this audit package
describes were added after the deployment and do not exist on chain at all. A review of those paths
is still valuable, but it is a review of future code, not of the running testnet.

So the live deployment **predates the hardening in this repository**: the epoch cap, source-replay
guard, rate bound, boost ceiling and retirement guard are all in this source and not on chain.
Two consequences, both of which matter for the engagement:

1. The audit covers code that is **not yet deployed**. That is the normal direction of travel
   (audit, then deploy) — but a reviewer must not treat the testnet hub as a rehearsal of this
   revision, and Phase B's "live verification" items in `TODO.md` cannot be confirmed against it.
2. A redeploy of this revision is required before the testnet hub can be cited as evidence that the
   fixes behave as tested.

Re-run after any deploy: `RPC_URL=<arbitrum-sepolia-rpc> node scripts/verifyDeployedBytecode.js`.

## 10. Contact

- GitHub: https://github.com/kdsmith18542/Resurgence-Protocol
- Email: grywrm1337@gmail.com
- Security disclosures: `SECURITY.md` to be created before launch
