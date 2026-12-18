# Dead-Coin Revival — Contracts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build and test the on-chain half of dead-coin revival: the attester network, the revival registry (candidates, pledges' points, shortlist, listing), the pledge escrow, the revival pool (seasons, positions, budgets) and the two changes to existing contracts.

**Architecture:** Four new UUPS contracts under `contracts/revival/` share one types file and one pure math library. `AttesterRegistry` turns quorum-signed, challengeable facts into final facts; `PledgeEscrow` and `RevivalPool` consume them; `RevivalRegistry` owns each coin's lifecycle and points; `RevivalPool` is the only new minter (through `RewardDistributor.mintAndDistribute`) and enforces every budget itself. All roles go to the timelock; the deployer holds none.

**Tech Stack:** Solidity 0.8.24 (cancun), OpenZeppelin upgradeable v5 (UUPS, AccessControl, EIP712, Checkpoints), Hardhat + `@openzeppelin/hardhat-upgrades` (JS tests in `test/`), Foundry fuzz/invariant tests in `test/fuzz/`.

**Spec:** `docs/superpowers/specs/2026-12-17-dead-coin-revival-design.md` (Part 1 decisions, Part 2 build design). Read both before any task.

**Scope:** contracts only. Separate plans follow for (2) the attester daemon and Graveyard data job, (3) subgraph and frontend, (4) testnet deploy, storage baselines, audit scope and counsel. This plan ends with contracts, tests and a local deploy script.

## Global Constraints

- Solidity `0.8.24`, `evm_version = "cancun"`, optimizer 200 runs (from `foundry.toml`); OZ upgradeable, UUPS, `_authorizeUpgrade` gated by `TIMELOCK_ROLE`; `/// @custom:oz-upgrades-unsafe-allow constructor` + `_disableInitializers()` in every constructor; every new contract ends with a `__gap`.
- Roles: `TIMELOCK_ROLE` for configuration, `GUARDIAN_ROLE` for pause/delist, `EMERGENCY_PAUSER` for contract pause; unpause is timelock-only. The deployer receives no role.
- No new contract receives `MINTER_ROLE` on `ResurgeToken`; all RESURGE minting goes through `RewardDistributor.mintAndDistribute` as an authorized pool.
- Amounts are 18-decimal RESURGE wei; ratios are basis points (`BPS = 10_000`).
- Spec values (decision 4b, Part 2): pledge deadline 90 days; shortlist freeze ≤ 30 days; round 30 days; ≤ 50 open candidates per round; top 3 shortlisted; shortlist threshold 100 bps pledge points; tier thresholds 100 / 500 / 1000 bps → Tier 1 / 2 / 3; tier budgets 1,000,000 / 2,500,000 / 5,000,000 per 90-day season; milestone progress 500 / 1000 / 2500 bps → step-ups +1000 / +2500 / +5000 bps; per-coin ceiling 7,500,000 per season; launch boost ×1.5 for 56 days (budget and ceiling), prorated by overlap; lock 1–12 months of 30 days, multiplier 10000 → 20000 bps linear; hedge weight ×0.5; holder boost 10000 + 2500 × min(1, staked / 10,000e18); age weights <90 d 1000, <365 d 5000, <1095 d 10000, else 20000 bps; burn-point cap 25% of a round per source coin; listing stake default 5,000e18 (hard max 100,000e18), free for 42 days after launch; confirm window 14 days; max listed coins default 10 (hard max 50); attester min bond 25,000e18, quorum default 2 (never below 2), challenge window 72 h, challenger bond 2,500e18, attester reward cap 250,000e18 per season; global per-season ceiling default 25,000,000e18 (timelock-set; builder call in this plan).
- No USD values, no randomness, no revenue share to holders anywhere in contracts or events.
- "Burn" of a dead ERC-20 means transfer to `0x000000000000000000000000000000000000dEaD` (dead tokens may lack `burn`).

## Review Focus

1. **Fee-on-transfer or rebasing dead tokens** — escrow and pool must measure the received balance delta and revert `FeeOnTransferNotSupported` (as `DeadCoinStakingPool` does), never credit the requested amount. Test in Task 6 and Task 7.
2. **A fact submitted twice, or the same source output reused under a different fact** — the second `attest` must revert on the consumed `sourceRef`. Test in Task 4.
3. **Season roll never called for a long time** (several seasons pass) — accrual must cover each skipped season at its own rate and budgets, without minting for empty seasons. Test in Task 8.
4. **A coin delisted or paused while positions and pledges are open** — positions keep accrued and vested rewards claimable; pledges become withdrawable; nothing new opens. Test in Task 7 and Task 8.
5. **Holder stakes RESURGE right before opening a position** — boost reads the stake at the season-start block, so a same-season stake gives no boost. Test in Task 8.

---

### Task 1: Per-user stake checkpoints in `ResurgeStakingPool`

**Files:**
- Modify: `contracts/ResurgeStakingPool.sol`
- Test: `test/ResurgeStakingPool.test.js` (new `describe("per-user stake checkpoints")`)

**Interfaces:**
- Produces: `function getPastUserStake(address user, uint256 blockNumber) external view returns (uint256)` — the user's own `userStakedAmount` at a past block, independent of delegation.

- [ ] **Step 1: Write the failing tests**

```js
it("records the staker's own amount per block, not the delegatee's", async () => {
  // alice stakes 100 delegating to bob; at that block getPastUserStake(alice) == 100, (bob) == 0
  // alice unstakes 40 two blocks later; at the earlier block still 100, at the later block 60
});
it("is unaffected by delegation changes", async () => {
  // alice re-delegates; getPastUserStake(alice, latest) unchanged
});
```

- [ ] **Step 2: Run** `npx hardhat test test/ResurgeStakingPool.test.js --grep "per-user stake"` — Expected: FAIL, `getPastUserStake is not a function`.
- [ ] **Step 3: Implement** a `mapping(address => Checkpoints.Trace208) private _userStakeCheckpoints` taking one slot from `__gap` (`uint256[40]` → `uint256[39]`, update the slot-count comment), pushed with `_pushTraceCheckpoint` wherever `userStakedAmount[user]` changes (`_stakeInternal`, `unstake`, `claimAndRestake`), and `getPastUserStake` using `upperLookupRecent(uint48(blockNumber))`.
- [ ] **Step 4: Run** the same test, then `npx hardhat test test/ResurgeStakingPool.test.js` and `node scripts/checkUpgrades.js` — Expected: all PASS; checkUpgrades reports the layout as compatible.
- [ ] **Step 5: Commit** `feat(staking): per-user stake checkpoints for revival holder boost`.

### Task 2: Exit desk accepts RESURGE fees and burns them whole

**Files:**
- Modify: `contracts/exitdesk/ExitDesk.sol`
- Test: `test/ExitDesk.test.js` (new `describe("RESURGE fee")`)

**Interfaces:**
- Produces: `function setResurgeFeeToken(address token) external onlyRole(TIMELOCK_ROLE)`; `address public resurgeFeeToken` (one `__gap` slot: `uint256[30]` → `uint256[29]`); event `ResurgeFeeBurned(address indexed seller, uint256 amount)`.

- [ ] **Step 1: Write the failing tests**

```js
it("burns the whole RESURGE fee and splits nothing", async () => {
  // configureFeeAsset(resurge, true, first, extra, cap); setResurgeFeeToken(resurge)
  // sell with feeAsset = resurge: resurge.totalSupply() drops by quoteFee; burnOwed[resurge] == 0; treasuryOwed[resurge] == 0
  // resurge.cap() drops by the same amount
});
it("refuses RESURGE as a fee asset until setResurgeFeeToken is called", async () => {});
it("only the timelock can set the RESURGE fee token", async () => {});
```

- [ ] **Step 2: Run** `npx hardhat test test/ExitDesk.test.js --grep "RESURGE fee"` — Expected: FAIL.
- [ ] **Step 3: Implement**: in `sell`, when `feeAsset == resurgeFeeToken && feeAsset != address(0)`, collect the fee with the existing `_collectFee` exact-amount check, then `ERC20BurnableUpgradeable(feeAsset).burn(fee)` and emit `ResurgeFeeBurned`; skip `_splitFee`. A fee asset equal to RESURGE but not set as `resurgeFeeToken` reverts with a new `ExitDesk_ResurgeFeeNotEnabled`. The RESURGE fee amounts are set with the existing `configureFeeAsset` (fixed, about 20% below the USDC fee's value; set by governance, no price feed).
- [ ] **Step 4: Run** `npx hardhat test test/ExitDesk.test.js test/BuybackBurner.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(exitdesk): RESURGE fees at a fixed discount, burned whole`.

### Task 3: Shared types and `RevivalMath`

**Files:**
- Create: `contracts/revival/RevivalTypes.sol`, `contracts/revival/RevivalMath.sol`
- Test: `test/fuzz/RevivalMath.t.sol`, `test/revival/RevivalMath.test.js` (via a `contracts/mocks/RevivalMathHarness.sol` exposing the library)

**Interfaces:**
- Produces (`RevivalTypes.sol`):
  - `enum Preset { None, BurnStream, LockHedge }`
  - `enum CoinState { None, Candidate, Shortlisted, Listed, Expired, Paused, Delisted }`
  - `enum FactKind { None, HoldingAge, UtxoPledge, UtxoBurn, UtxoLock }`
  - `struct Fact { FactKind kind; bytes32 coinId; address holder; uint256 amount; uint64 ageSeconds; uint64 lockUntil; bytes32 sourceRef; }` — `sourceRef` is the source-chain outpoint hash (UTXO) or `keccak256(holder, token, snapshotBlock)` (HoldingAge).
  - `struct PledgeChoice { Preset preset; uint8 lockMonths; }`
  - `uint256 constant BPS = 10_000; uint256 constant MONTH = 30 days; uint256 constant SEASON = 90 days;`
- Produces (`library RevivalMath`, all `internal pure`):
  - `ageWeightBps(uint256 ageSeconds) returns (uint256)` → 1000 / 5000 / 10000 / 20000 at boundaries 90, 365, 1095 days (boundary belongs to the higher bucket).
  - `lockMultiplierBps(uint8 months) returns (uint256)` → reverts `RevivalMath_BadLock` outside 1..12; `10000 + (months - 1) * 10000 / 11`.
  - `pointsBps(uint256 amount, uint256 circulatingSupply, uint256 weightBps) returns (uint256)` → `amount * weightBps / circulatingSupply` (amount/supply in bps × weight/BPS, combined).
  - `indicatedTier(uint256 pledgePointsBps) returns (uint8)` → 0 below 100, 1 ≥ 100, 2 ≥ 500, 3 ≥ 1000.
  - `tierBudget(uint8 tier) returns (uint256)` → 1_000_000e18 / 2_500_000e18 / 5_000_000e18; reverts for 0 or > 3.
  - `stepUpBps(uint256 progressBps) returns (uint256)` → 0, 1000 (≥500), 2500 (≥1000), 5000 (≥2500).
  - `holderBoostBps(uint256 stakedResurge) returns (uint256)` → `10000 + 2500 * min(staked, 10_000e18) / 10_000e18`.
  - `launchBoostBps(uint256 seasonStart, uint256 launchStart) returns (uint256)` → `10000 + 5000 * overlap / SEASON`, where overlap is the intersection of `[seasonStart, seasonStart + SEASON)` and `[launchStart, launchStart + 56 days)`.
  - `seasonBudget(uint8 tier, uint256 stepBps, uint256 boostBps) returns (uint256)` → `min(tierBudget * (BPS + stepBps) / BPS, 7_500_000e18) * boostBps / BPS`.

- [ ] **Step 1: Write the failing tests** — JS table tests for every boundary above (e.g. `ageWeightBps(90 days - 1) == 1000`, `ageWeightBps(90 days) == 5000`, `lockMultiplierBps(12) == 20000`, `indicatedTier(999) == 2`, `seasonBudget(3, 5000, 15000) == 11_250_000e18`, `launchBoostBps` with full, half and no overlap → 15000, 12500, 10000); Foundry fuzz: `ageWeightBps` monotone, `lockMultiplierBps` within [10000, 20000], `seasonBudget ≤ 7_500_000e18 * 15000 / BPS`, `holderBoostBps ≤ 12500`.
- [ ] **Step 2: Run** `npx hardhat test test/revival/RevivalMath.test.js` and `forge test --match-contract RevivalMath` — Expected: FAIL (missing contracts).
- [ ] **Step 3: Implement** the types file and library exactly as specified.
- [ ] **Step 4: Run** both — Expected: PASS.
- [ ] **Step 5: Commit** `feat(revival): shared types and RevivalMath`.

### Task 4: `AttesterRegistry` — bonds, quorum facts, challenges, rewards

**Files:**
- Create: `contracts/revival/AttesterRegistry.sol`, `contracts/revival/interfaces/IAttesterRegistry.sol`
- Test: `test/revival/AttesterRegistry.test.js`

**Interfaces:**
- Consumes: `Fact`, `FactKind` (Task 3); `IRewardDistributor.mintAndDistribute(address,uint256)`; `ERC20BurnableUpgradeable.burn`.
- Produces:
  - `initialize(address timelock, address guardian, address resurge, address distributor, address treasury, uint256 seasonZeroStart)`
  - `admit(address operator) onlyRole(TIMELOCK_ROLE)`; `remove(address operator) onlyRole(TIMELOCK_ROLE)`
  - `bond(uint256 amount)`; `requestUnbond(uint256 amount)`; `withdrawUnbonded()` — withdrawable 72 h + 7 days after request and only with no pending fact signed by the operator.
  - `attest(Fact calldata fact, bytes[] calldata signatures) returns (bytes32 factId)` — `factId = keccak256(abi.encode(fact))`; EIP-712 domain `("ResurgenceAttester", "1")`, typehash over all `Fact` fields; signers recovered, must be strictly ascending addresses (no duplicates), each admitted with bond ≥ `minBond`; count ≥ `quorum`; `sourceRef` must be unused (then consumed); sets `finalizesAt = block.timestamp + 72 hours`.
  - `isFinal(bytes32 factId) view returns (bool)`; `getFact(bytes32 factId) view returns (Fact memory, uint64 finalizesAt, uint8 status)` with status `Pending|Final|Challenged|Rejected`.
  - `challenge(bytes32 factId)` — before `finalizesAt`; pulls `challengerBond`; status → Challenged (not final until resolved).
  - `resolve(bytes32 factId, bool factValid) onlyRole(TIMELOCK_ROLE)` — valid: status Final, challenger bond to the treasury; invalid: status Rejected, `sourceRef` released, each signer slashed `min(bond, minBond)`, half to the challenger and half burned, challenger bond returned.
  - Rewards: each finalized fact credits `rewardPerFact` split evenly among its signers, only while the season's credited total stays ≤ `rewardCapPerSeason`; `claimRewards()` mints owed amounts via the distributor. Credit happens lazily on `markFinal(bytes32 factId)` (anyone, after `finalizesAt`, status Pending).
  - Setters (timelock): `setQuorum(uint8)` (reverts below 2), `setMinBond`, `setChallengerBond`, `setRewardPerFact`, `setRewardCapPerSeason`.
  - Events: `OperatorAdmitted`, `OperatorRemoved`, `Bonded`, `UnbondRequested`, `Unbonded`, `FactAttested(factId, kind, coinId, holder)`, `FactChallenged`, `FactResolved(factId, valid)`, `FactFinal(factId)`, `Slashed(operator, amount)`, `AttesterRewardsClaimed`.
  - Defaults: `quorum = 2`, `minBond = 25_000e18`, `challengerBond = 2_500e18`, `rewardCapPerSeason = 250_000e18`, `rewardPerFact` set at deploy.

- [ ] **Step 1: Write the failing tests**

```js
it("accepts a fact signed by a quorum of bonded admitted operators", async () => {});
it("rejects duplicate or unsorted signers, unbonded or unadmitted signers, and below-quorum sets", async () => {});
it("rejects a reused sourceRef even with a different fact", async () => {});           // Review Focus 2
it("is final only after 72 hours and markFinal", async () => {});
it("a challenged fact never finalizes until resolved", async () => {});
it("invalid resolution slashes each signer min(bond, minBond): half to challenger, half burned", async () => {});
it("valid resolution sends the challenger bond to the treasury", async () => {});
it("rewards split evenly and stop at 250,000e18 per season", async () => {});
it("operators can't unbond while a fact they signed is pending", async () => {});
it("quorum can never be set below 2; the deployer holds no role", async () => {});
```

- [ ] **Step 2: Run** `npx hardhat test test/revival/AttesterRegistry.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** per the interface. Track per-operator pending-fact counts for the unbond rule.
- [ ] **Step 4: Run** the test — Expected: PASS.
- [ ] **Step 5: Commit** `feat(revival): AttesterRegistry with bonded quorum facts and challenges`.

### Task 5: `RevivalRegistry` — candidates, points, rounds, listing

**Files:**
- Create: `contracts/revival/RevivalRegistry.sol`, `contracts/revival/interfaces/IRevivalRegistry.sol`
- Test: `test/revival/RevivalRegistry.test.js`

**Interfaces:**
- Consumes: `RevivalMath`, `CoinState`, `Preset` (Task 3).
- Produces:
  - `struct Coin { CoinState state; bool isErc20; address token; uint256 circulatingSupply; bytes32 evidenceHash; address opener; uint256 stake; uint64 openedAt; uint64 deadline; uint64 frozenUntil; uint256 pledgePointsBps; uint256 burnPointsBps; Preset preset; uint8 tier; }`
  - `coinIdFor(bytes32 chainKey, address token) pure returns (bytes32)` = `keccak256(abi.encode(chainKey, token))` (`token = address(0)` for UTXO chains).
  - `initialize(address timelock, address guardian, address resurge, address treasury, uint256 launchStart)`
  - `openCandidate(bytes32 chainKey, address token, uint256 circulatingSupply, bytes32 evidenceHash, uint256 stakeAmount) returns (bytes32 coinId)` — stake ≥ `listingStake` unless `block.timestamp < launchStart + 42 days` (then any amount, including 0); more stake ranks higher off chain; `deadline = now + 90 days`; reverts beyond 50 open candidates.
  - `addPledgePoints(bytes32 coinId, uint256 pointsBps) onlyRole(ESCROW_ROLE)`; `removePledgePoints(bytes32 coinId, uint256 pointsBps) onlyRole(ESCROW_ROLE)` (on withdrawal).
  - `allocateBurnPoints(bytes32 sourceCoinId, bytes32 candidateId, uint256 pointsBps) onlyRole(POOL_ROLE)` — recorded per (round, source, candidate).
  - `closeRound()` — anyone, once per 30 days: clips each source coin's round allocations to 25% of the round's total allocated burn points (proportional scale-down of that source's per-candidate entries), adds clipped burn points, ranks open candidates by `pledgePointsBps + burnPointsBps`, shortlists the top 3 with `pledgePointsBps ≥ 100`, sets `frozenUntil = now + 30 days`, refunds their stake.
  - `confirmListing(bytes32 coinId, Preset preset, uint8 tier) onlyRole(TIMELOCK_ROLE)` — state Shortlisted, `tier ≤ indicatedTier(pledgePointsBps)` and `tier ≥ 1`, preset not None, listed count < `maxListedCoins`; state → Listed; emits `CoinListed(coinId, preset, tier, listedAt)`.
  - `checkExpiry(bytes32 coinId)` — anyone: Shortlisted past `frozenUntil` → Candidate with remaining time (frozen time doesn't count toward the deadline); Candidate past `deadline` → Expired, stake to the treasury if never shortlisted.
  - Guardian: `pauseCoin`, `delistCoin(bytes32 coinId, bytes32 reasonHash)`; timelock: `unpauseCoin`, `forbid(bytes32 coinId)`, `setListingStake(uint256)` (≤ 100,000e18), `setMaxListedCoins(uint256)` (≤ 50).
  - Views: `getCoin(bytes32) returns (Coin memory)`, `isListed(bytes32) returns (bool)`, `listedCoins() returns (bytes32[] memory)`.

- [ ] **Step 1: Write the failing tests**

```js
it("opens free during the first 42 days, then requires the listing stake", async () => {});
it("shortlists the top 3 by pledge + burn points with at least 100 bps pledge points", async () => {});
it("clips any one source coin's burn points to 25% of the round", async () => {});
it("burn points rank but never raise the indicated tier or meet the 100 bps threshold", async () => {});
it("confirmListing refuses a tier above the pledge-indicated tier and enforces maxListedCoins", async () => {});
it("a shortlisted coin not confirmed within 30 days returns to Candidate with its remaining time", async () => {});
it("expiry without shortlisting sends the stake to the treasury; shortlisting refunds it", async () => {});
it("refuses a 51st open candidate", async () => {});
```

- [ ] **Step 2: Run** `npx hardhat test test/revival/RevivalRegistry.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** per the interface.
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(revival): RevivalRegistry lifecycle, points and rounds`.

### Task 6: `PledgeEscrow` — ERC-20 and UTXO pledges, confirm or withdraw

**Files:**
- Create: `contracts/revival/PledgeEscrow.sol`
- Test: `test/revival/PledgeEscrow.test.js`

**Interfaces:**
- Consumes: `IRevivalRegistry` (Task 5: `getCoin`, `addPledgePoints`, `removePledgePoints`), `IAttesterRegistry` (Task 4: `isFinal`, `getFact`), `IRevivalPool.openFromPledge` (Task 7), `RevivalMath.ageWeightBps`, `pointsBps`.
- Produces:
  - `struct Pledge { address holder; bytes32 coinId; uint256 amount; PledgeChoice choice; uint256 pointsBps; bool utxo; bytes32 factId; uint8 status; }` (status `Active|Converted|Withdrawn`).
  - `pledgeErc20(bytes32 coinId, uint256 amount, PledgeChoice calldata choice) returns (uint256 pledgeId)` — coin is Candidate or Shortlisted and ERC-20; pulls tokens with a balance-delta check (reverts `FeeOnTransferNotSupported`); points at the 1000 bps (under-90-days) weight.
  - `applyAgeFact(uint256 pledgeId, bytes32 factId)` — final `HoldingAge` fact for the same holder and coin with `amount ≥ pledge.amount`; recomputes points at `ageWeightBps(fact.ageSeconds)` and updates the registry by the difference; one fact per pledge.
  - `recordUtxoPledge(bytes32 factId, PledgeChoice calldata choice) returns (uint256 pledgeId)` — final `UtxoPledge` fact, `msg.sender == fact.holder`; points at `ageWeightBps(fact.ageSeconds)`.
  - `confirm(uint256 pledgeId, bytes32 conversionFactId)` — coin Listed, within 14 days of listing, `choice.preset == coin.preset`; ERC-20: transfers tokens to the pool and calls `openFromPledge`; UTXO: requires a final `UtxoBurn` (BurnStream) or `UtxoLock` with `lockUntil ≥ now + lockMonths * MONTH` (LockHedge) fact for the same holder, coin and amount ≥ pledge; pass `bytes32(0)` for ERC-20.
  - `withdraw(uint256 pledgeId)` — allowed when the coin is Expired, Delisted, Paused, or Listed with a different preset, or the 14-day window has passed; returns ERC-20 tokens (UTXO pledges are just marked withdrawn) and removes their points.

- [ ] **Step 1: Write the failing tests**

```js
it("pledges ERC-20 at 0.1x until a final HoldingAge fact raises the weight", async () => {});
it("rejects fee-on-transfer dead tokens", async () => {});                    // Review Focus 1
it("records a UTXO pledge only from a final fact sent by its holder", async () => {});
it("confirm within 14 days converts into a pool position; nothing is burned without confirm", async () => {});
it("a pledger whose choice differs from the listed preset can only withdraw", async () => {});
it("pledges are withdrawable after expiry, delisting or a passed confirm window", async () => {}); // Review Focus 4
```

- [ ] **Step 2: Run** `npx hardhat test test/revival/PledgeEscrow.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** per the interface (use a mock pool from `contracts/mocks/` until Task 7 lands, then switch the test to the real pool).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(revival): PledgeEscrow with confirm-or-withdraw`.

### Task 7: `RevivalPool` — positions, burn and lock

**Files:**
- Create: `contracts/revival/RevivalPool.sol`, `contracts/revival/interfaces/IRevivalPool.sol`
- Test: `test/revival/RevivalPool.positions.test.js`

**Interfaces:**
- Consumes: Tasks 1, 3, 4, 5; `IRewardDistributor.mintAndDistribute`.
- Produces:
  - `struct Position { address owner; bytes32 coinId; Preset preset; uint256 amount; uint256 weight; uint64 start; uint64 end; uint256 rewardDebt; uint256 accrued; uint256 claimed; bool closed; bool utxo; bool pointsAllocated; uint256 ageWeightBps; }`
  - `initialize(address timelock, address guardian, address resurge, address distributor, address registry, address attesters, address stakingPool, uint256 seasonZeroStart, uint256 launchStart)`
  - `burnAndStream(bytes32 coinId, uint256 amount, uint8 lockMonths) returns (uint256 positionId)` — ERC-20 coin Listed with preset BurnStream; balance-delta check, then send to `0x…dEaD`.
  - `lockAsHedge(bytes32 coinId, uint256 amount, uint8 lockMonths) returns (uint256 positionId)` — preset LockHedge; tokens held by the pool.
  - `openFromUtxoFact(bytes32 factId, uint8 lockMonths) returns (uint256)` — final `UtxoBurn` / `UtxoLock` fact for `msg.sender`.
  - `openFromPledge(address holder, bytes32 coinId, uint256 amount, PledgeChoice calldata choice, bool utxo) onlyRole(ESCROW_ROLE) returns (uint256)` — for ERC-20 the escrow has already transferred `amount` to the pool; the pool forwards it to `0x…dEaD` for BurnStream and holds it for LockHedge.
  - Weight = `amount * lockMultiplierBps * (LockHedge ? 5000 : 10000) / BPS * holderBoostBps(stakingPool.getPastUserStake(owner, seasonStartBlock)) / BPS / BPS`.
  - `claim(uint256 positionId)` — mints the vested part: `vested = accrued * min(now - start, end - start) / (end - start)`, minus `claimed`.
  - `exitEarly(uint256 positionId)` — claims vested, forfeits `accrued - vested` into `forfeitCarry[coinId]`, closes the position (LockHedge returns the coins).
  - `withdrawHedge(uint256 positionId)` — after `end`: returns coins and claims everything.
  - `allocateBurnPoints(uint256 positionId, bytes32 candidateId)` — owner, BurnStream position, once; points = `pointsBps(amount, circulatingSupply, ageWeightBps)` (age weight from an optional final `HoldingAge`/UTXO fact applied with `applyAgeFact(positionId, factId)`, default 1000).
  - Milestone tracking: `progressBps[coinId] = (burned + locked / 2) * BPS / circulatingSupply`, counting only positions in this pool; reclaimed hedges subtract.

- [ ] **Step 1: Write the failing tests**

```js
it("burnAndStream sends tokens to 0xdEaD and weights by lock multiplier", async () => {});
it("lockAsHedge weights at half and returns coins on withdraw after the lock", async () => {});
it("exitEarly pays the vested part and forfeits the rest into the coin's carry", async () => {});
it("refuses fee-on-transfer tokens and positions in paused or delisted coins", async () => {}); // Review Focus 1, 4
it("positions in a delisted coin still claim accrued vested rewards", async () => {});         // Review Focus 4
it("progress counts locks at half and falls when a hedge is reclaimed", async () => {});
it("burn points can be allocated once per position", async () => {});
```

- [ ] **Step 2: Run** `npx hardhat test test/revival/RevivalPool.positions.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** the position functions (accrual from Task 8 can start as a stub returning zero rate; Task 8 fills it).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(revival): RevivalPool positions`.

### Task 8: `RevivalPool` — seasons, budgets and accrual

**Files:**
- Modify: `contracts/revival/RevivalPool.sol`
- Test: `test/revival/RevivalPool.seasons.test.js`, `test/fuzz/RevivalPoolInvariant.t.sol`

**Interfaces:**
- Produces:
  - `rollSeason()` — anyone; for each season boundary passed since the last roll (loop over every skipped season): records `seasonStartBlock = block.number` at the first roll of the new season, computes each listed coin's budget = `seasonBudget(tier, stepUpBps(progressBps), launchBoostBps(seasonStart, launchStart)) + forfeitCarry` capped at `7_500_000e18 * launchBoostBps / BPS`, scales all budgets proportionally if their sum exceeds `globalSeasonCeiling`, sets each coin's `ratePerSecond = budget / SEASON`, and resets `forfeitCarry`.
  - Coins listed mid-season get `budget * remaining / SEASON` at the listing-time rate (the pool reads `RevivalRegistry.getCoin` when a coin is first touched after listing).
  - Accrual: per-coin `rewardPerWeight` accumulator (Synthetix-style, 1e18 precision) advanced only while `totalWeight[coinId] > 0`; time with no weight accrues nothing and is never minted.
  - Positions earn only while `now < end`; expired positions are removed from `totalWeight` lazily on their next touch, and `rollSeason` doesn't depend on that.
  - Views: `seasonIndex() returns (uint256)`, `coinSeason(bytes32 coinId, uint256 season) returns (uint256 budget, uint256 accrued, uint256 minted)`, `pending(uint256 positionId) returns (uint256 accrued, uint256 vested)`.
  - `setGlobalSeasonCeiling(uint256) onlyRole(TIMELOCK_ROLE)` (default 25,000,000e18).

- [ ] **Step 1: Write the failing tests**

```js
it("Tier 3 with no milestone and no launch overlap streams exactly 5,000,000e18 over a season to one position", async () => {});
it("milestone step-ups apply from the next season and can fall back", async () => {});
it("launch boost multiplies budget and ceiling by the overlap, e.g. 1.5x for a season inside the 56-day window", async () => {});
it("forfeits carry into the next season within the per-coin ceiling", async () => {});
it("budgets scale down proportionally when their sum exceeds the global ceiling", async () => {});
it("rolling after three idle seasons accrues each at its own rate and mints nothing for empty seasons", async () => {}); // Review Focus 3
it("holder boost reads the stake at the season-start block; staking later in the season gives no boost", async () => {}); // Review Focus 5
```

Foundry invariants (`RevivalPoolInvariant.t.sol`, handler calling burn/lock/claim/exitEarly/rollSeason/warp):
`invariant_mintedPerCoinSeasonWithinBudget`, `invariant_claimedPlusClaimableWithinBudgetsPlusCarry`, `invariant_globalSeasonWithinCeiling`, `invariant_noMintAboveMaxMintSupply`.

- [ ] **Step 2: Run** `npx hardhat test test/revival/RevivalPool.seasons.test.js` and `forge test --match-contract RevivalPoolInvariant` — Expected: FAIL.
- [ ] **Step 3: Implement** the season roll and accumulator per the interface.
- [ ] **Step 4: Run** both — Expected: PASS (invariants at the `foundry.toml` default 256 runs).
- [ ] **Step 5: Commit** `feat(revival): seasons, budgets and accrual`.

### Task 9: End-to-end lifecycle, roles, and local deploy script

**Files:**
- Create: `test/revival/RevivalLifecycle.test.js`, `scripts/revival/deploy.js`
- Modify: `test/SecurityRoles.test.js` (new contracts' role assertions)

**Interfaces:**
- Consumes: everything above.
- Produces: `scripts/revival/deploy.js` — preview unless `SEND=true`; refuses mainnet chain ids (`guardMainnetDeploys.isMainnetChainId`) in this plan; deploys the four proxies with every role to the timelock (guardian/pauser also to `GUARDIAN_ADDRESS`), grants `ESCROW_ROLE`/`POOL_ROLE` between them, then asserts the deployer holds no role and prints the timelock calls still needed (`authorizeStakingPool(RevivalPool)` and `authorizeStakingPool(AttesterRegistry)` on `RewardDistributor`, `admit` for each operator).

- [ ] **Step 1: Write the failing test** — one test running: open candidate → ERC-20 pledges with HoldingAge facts through `AttesterRegistry` (quorum 2 of 3, finalize after 72 h) → `closeRound` → Governor-free `confirmListing` from the timelock signer → `confirm` within 14 days → a season of accrual → claim → exitEarly forfeit → next season carry; plus a UTXO path: `UtxoPledge` fact → `recordUtxoPledge` → `UtxoBurn` fact → `confirm`. Role test: deployer holds no role on any new contract, and none holds `MINTER_ROLE` on the token.
- [ ] **Step 2: Run** `npx hardhat test test/revival/RevivalLifecycle.test.js test/SecurityRoles.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `scripts/revival/deploy.js` and any wiring fixes the lifecycle test exposes.
- [ ] **Step 4: Run** the full suites: `npx hardhat test`, `forge test`, `node scripts/checkUpgrades.js`, `npx hardhat run scripts/revival/deploy.js` (preview on the local network) — Expected: all PASS; the preview lists the timelock calls.
- [ ] **Step 5: Commit** `feat(revival): lifecycle test and deploy script`; update the TODO's "Dead-coin revival" section (contracts done; plans 2–4 next) in the same commit.
