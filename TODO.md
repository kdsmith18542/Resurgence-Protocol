# Resurgence Protocol — TODO

## Status (2026-12-17): fresh Arbitrum Sepolia hub live and verified (10/10 active-contract bytecode match, 0 authority failures); round-1 upgrade, v2 checkpoint/SMT verifier and real non-mock Groth16 canary claim (500 RESURGE), and 990k vesting are live; testnet launch tokenomics (`maxBoostBps=10000`, native `0.25/s`) executed. Dedi Bitcoin Core finished IBD (`980295/980295`, `initialblockdownload=false`, `prune=false`), the local-RPC cutover completed, and the 6 h clean cycle passed `2026-12-15T19:47:51Z..2026-12-16T01:49:53Z`. Canary evidence: the clean 6 h cycle backfill record remains at tip `980350` (`indexed_from=980044`, 1,324,195 leaves, tip hash `0x000000000000000000015f51a7…29e26`, root `0x77e4039c…7b875`, `deployments/backfill-evidence-421614.json`); the two-indexer evidence was refreshed on 2026-12-17 at tip `980572` (`indexed_from=980044`, 2,173,296 leaves, tip hash `0x00000000000000000001bbb4a4…6fcf`, root `0x066c20ae…7bb9`, `deployments/indexer-evidence-421614.json`, Dedi Safe nonce 688 + prlt EOA nonce 3, 73 s skew), so readiness passes gates 2 and 5 and reports **NOT READY** (7 failure lines since the readiness hardening added the Safe code, guest ELF and role-holder checks; the two new failures are the testnet submitter's attested/relay roles, which Option A closes on mainnet). Testnet checkpoint signer is the 2-of-3 EIP-1271 Safe (`0x8F62…192F`) wired through governance; freshness (`maxCheckpointAge=600s`, `nonceLag=3`) and operations monitor are healthy. ChronoNode `af3c704` (building on `77bcb1f`/`db708fb` cutover fixes and `6167193`/`2992194`; current release `--features zkvm` binary `914972fb…d535`, superseding `673e51d1…f361`) is deployed to Dedi and prlt with WAL/cache, O(n)-memory proofs, read-only startup registration, in-memory watched-address matching, and an early `--features zkvm` gate. Claim hardening is live: `LegacyClaimRegistry` and `DormancyRewardController` were upgraded through governance on 2026-12-16 (proposal `181759…25089`, execute `0xf57d7438…83f4`) to add timelock pause/unpause and enforce `maxRewardPerClaim` on zk claims; `10/10` bytecode and `0` authority failures remain. BaaLS `33e29f4` (`bcb3d09a…b920`) is deployed on Dedi/prlt with the ChronoNode operator-pubkey allowlist configured. Remaining gates are external/production: external audit, submitter separation/attested roles + Option A `ATTESTATION_SIGNOFF`, production full-history backfill/independent node (canary backfill is `980044`, not genesis 0), timelock >=2 days, and governance-controlled vesting delegate. Keep production thresholds (`262,800` BTC / `2,628,000` DOGE) off until all pass.

> **2026-12-17: the zk dormancy bounty is removed (user decision).** Claim type 8 paid a fixed
> reward to the first valid claimant of a dormant BTC/DOGE wallet without proof of ownership; it is
> no longer planned for launch. The code no longer has the SP1 v1/v2 verifiers, the checkpoint/SMT
> claim path or `verifyAndMint`, and the registry refuses type 8. LACE (owner-signed, transfer/burn
> and attested claims, quarantine/release, grandfathering) stays. Status notes below that mention
> the zk canary, checkpoint signer, indexer evidence or guest ELF describe the old path and are
> history. Open items from the removal:
> - [ ] Testnet: upgrade the `RewardDistributor`, `LegacyClaimRegistry` and
>   `DormancyRewardController` proxies through the timelock; until then the old canary code is live.
>   Optionally run `scripts/proposeZkDisable.js` first to turn the flag off.
> - [ ] Testnet: revoke every `SP1_VERIFIER_ROLE` holder and retire the SP1 v1 (`0x481c…3C6F`) and
>   V2 (`0x22C9…FD6E`) verifiers and the checkpoint Safe from the operating runbooks.
> - [ ] Decide whether to keep the oracle-evidence claim types (5–7), which can pay without proof of
>   ownership, and the first-come `NonEvmStakingPool` registry, which nothing reads.
> - [ ] Decide the mainnet claim route. Under Option A nobody holds `DORMANCY_ORACLE_ROLE` on
>   mainnet, and every remaining legacy-coin claim needs it: owner-signed type 4 goes through
>   `submitLegacyClaim`, and transfer/burn claims need an attestation signed by a role holder. So
>   mainnet launches with no legacy-coin claim path until this is decided (staking is unaffected).
> - [ ] ChronoNode's SP1 program and dormancy-proof endpoints and BaaLS's checkpoint feed are no
>   longer used by Resurgence; decide in those repos whether to keep them.


> **Deep code-vs-docs verification (2026-12-16):** re-checked the completed claims against source and tests. Core contract tests and fixes match; overclaims found in readiness/deploy tooling, frontend claims, monitoring templates and several docs were corrected. The two claim-contract gaps found by that review (inert pause entrypoints and `maxRewardPerClaim` on zk paths) were fixed in `f302d7b`, tested, and upgraded on the testnet canary. Remaining known gaps are tracked below (retired-pool saturation nuance, readiness-script limits that remain operational checks (owner independence, backfill signatures, claim policies), and external/production gates).

---

## ✅ COMPLETED

### Contracts
- [x] Contract standardization (ResurgeToken, consistent naming)
- [x] OpenZeppelin migration: v4 → v5 (contracts-upgradeable 5.x)
- [x] Local `ReentrancyGuardUpgradeable` shim (ERC-7201 slot, initializer-safe)
- [x] ReentrancyGuard on stake / unstake / claimRewards
- [~] Custom errors on the main mint/claim paths (gas-efficient, OZ v5 compatible); ~35 `require(...)` strings still remain in a few contracts/helpers and validation paths
- [x] NatSpec documentation on all contracts
- [x] UUPS proxy pattern: ResurgeToken, DeadCoinStakingPool, ResurgeStakingPool, StakingPoolManager, RewardDistributor
- [x] Emergency pause/unpause on token, pools, distributor, receiver, exit desk, and claim contracts (`LegacyClaimRegistry`/`DormancyRewardController` timelock-only pause/unpause added in `f302d7b` and upgraded on testnet 2026-12-16)
- [x] AccessControl roles: TIMELOCK_ROLE, EMERGENCY_PAUSER, MINTER_ROLE, PAUSER_ROLE, RATE_SETTER
- [x] Fix: DeadCoinStakingPool.initialize() grant EMERGENCY_PAUSER to manager (was missing, caused pauseStakingPool to always revert)
- [x] Fix: DeadCoinStakingPool.unpause() role changed DEFAULT_ADMIN_ROLE → TIMELOCK_ROLE
- [x] StakingPoolManager.getAllSupportedDeadCoins() view function
- [x] ResurgeStakingPool: boost mechanism, early-unstake penalty (5% burned), compounding
- [x] RewardDistributor: Chainlink oracle integration (1×–2× emission multiplier, staleness check)
- [x] Dynamic reward rate adjustment based on TVL in StakingPoolManager
- [x] ResurgenceGovernance: OZ Governor + TimelockControl, block-based voting window, 4% quorum, 1,000 RESURGE threshold (deploy-script defaults)
- [x] Cross-chain contracts: LayerZeroBridge, ResurgeBridgeToken, GovernanceHub, GovernanceSpokeChain (NOTE: LayerZero approach superseded — Phase 10 uses Chainlink CCIP instead; these contracts are reference only)

### Tests (698 passing, 2 pending as of 2026-12-17; Foundry 69 passed)
- [x] ResurgeToken.test.js: ERC20Votes, ERC20Permit, ERC20Capped, burn, pausable, UUPS
- [x] DeadCoinStakingPool.test.js: stake/unstake/claim, rewards, access control, pause, upgrade
- [x] ResurgeStakingPool.test.js: boost, penalty, compound, delegation, access control, upgrade
- [x] RewardDistributor.test.js: minting, oracle multiplier, pause, upgrade
- [x] StakingPoolManager.test.js: addStakingPool, removeStakingPool, pause/unpause pool, getAllSupportedDeadCoins
- [x] StakingPoolManagerAdvanced.test.js: dynamic rates, batch operations, oracle integration
- [x] ResurgenceGovernance.test.js: propose, vote, queue, execute, defeat, quorum failure, threshold, double-vote guard
- [x] SecurityIntegration.test.js: reentrancy, access control, supply invariants, pause mechanisms
- [x] CrossChain.test.js: bridge, message relay, governance hub/spoke
- [x] integration/fullLifecycle.test.js: full multi-contract lifecycle
- [x] randomized/StakingRandomized.test.js: 100 random operations, invariant checks
- [x] Fix OZ v5 test assertions: EnforcedPause custom error, upgradeToAndCall

### Deployment Scripts
- [x] deployResurgenceProtocol.js (local / testnet)
- [x] deployPolygonMainnet.js (legacy Polygon script — exists; Arbitrum is now hub, use deployResurgenceProtocol.js)
- [x] deployArbitrum.js, deployOptimism.js (L2)
- [x] upgradePool.js, upgradeManager.js, upgradeDistributor.js
- [x] addLiquidity.js (Quickswap V3/WMATIC — Polygon-specific; needs update for Arbitrum/Uniswap v3/ETH pair)
- [x] proposeInitialPools.js (governance proposal for initial dead coin pools)
- [x] voteProposal.js, queueAndExecuteProposal.js

### Frontend
- [x] Next.js 15 + wagmi v2 + Tailwind CSS scaffold
- [x] Wallet connection (WalletConnect, MetaMask, Coinbase)
- [x] Network switcher dropdown (Arbitrum One/Sepolia, Polygon/Amoy, BSC/BSC Testnet, Base/Base Sepolia; Optimism and others remain in config)
- [x] Dashboard: portfolio, positions, recent activity, Claim All button, RESURGE price
- [x] Staking Pools pages: RESURGE-per-day reward display (no USD APR), TVL, user stake
- [x] Individual Pool page: stake / unstake / claim modals
- [x] Governance portal: proposal list, voting interface, create proposal form, delegation
- [x] Analytics page: TVL breakdown, emission schedule, token supply bar
- [x] Docs page: comprehensive protocol documentation
- [x] Gas estimation in StakeModal, UnstakeModal, ClaimModal
- [x] Network-aware RESURGE price hook via CoinGecko API (`arbitrum-one` / `polygon-pos`; returns null when the token is unlisted, as on testnets)
- [x] All pages wired to subgraph via graphql.ts (no mock data in pages)
- [x] /api/subgraph dev simulator for local development without a deployed subgraph (gated behind `?demo=1`; unavailable in the static export, which requires `NEXT_PUBLIC_SUBGRAPH_URL`)
- [x] Fix: `generateStaticParams` no longer returns 'placeholder'; it returns hardcoded placeholder route lists for static export (redirect routes moved to query-param pages)
- [x] Fix: ProposalDetailClient state derivation covers all 6 proposal states
- [x] IPFS static export configured (output: 'export' in next.config.mjs)
- [x] fleek.config.json for Fleek IPFS deployment
- [x] EmergencyControls component in header

### Subgraph
- [x] schema.graphql with all entities
- [x] Mappings: staking, pools, governance, resurgeToken, rewardDistributor, resurgeStaking, timelock
- [x] subgraph.yaml manifest populated with the fresh Arbitrum Sepolia hub testnet addresses (update addresses for any new/production deployment)
- [x] graphql.ts query functions wired to all pages

### Tooling & Infrastructure
- [x] .github/workflows/ci.yml: contracts compile+test, frontend typecheck+build, subgraph build
- [x] monitoring/tenderly-alerts.json (9 alert rules)
- [x] monitoring/defender-sentinel.json (4 OZ Defender Sentinels)
- [x] monitoring/forta-bot/ (reentrancy, upgrade, role, large-claim detection)
- [x] docs/audit-scope.md (audit submission package)
- [x] docs/security-checklist.md
- [x] README.md (comprehensive)
- [x] Hardhat config defines Polygon/Amoy, Arbitrum/Arbitrum Sepolia, Optimism, BSC/BSC Testnet, Base/Base Sepolia, Ethereum/Sepolia, Avalanche/Fuji

---

## 🔲 REMAINING

### ▶ Work plan (ordered, as of 2026-12-13)
Every open decision has been made (see "Decided 2026-12-13" below). What is left is implementation, then the audit.
Order: in-repo contract changes first, so the audit sees frozen code; sibling-repo work last.

1. **Contract decision fixes (in this repo, round 1).** One upgrade batch, each with a regression test, then a testnet upgrade through governance and dispositions in `docs/contract-reviews.md`:
   - [x] `ResurgeStakingPool` lock: blend the lock start on top-up (amount-weighted, same as compounding). Closes the medium per-position lock finding
   - [x] `DeadCoinStakingPool` `totalAccrued`/`totalClaimed`; `deauthorizeRetiredPool` requires zero outstanding (pre-upgrade claims subtracted saturatingly). Finding 12
   - [x] Delete `markClaimQuarantined` and its error. Finding 8
   - [x] Drop `minHistoricalBalance` from the claim policy — implemented as a deprecated, unenforced field retained for proxy storage layout; governance sets it to 0
   - [x] Boost changes settle at the old boost first, so they affect future accrual only. Finding 16
   - [x] Move the claimed-wallet registry from the verifier into the minting path: `DormancyRewardController` for registry claims and `RewardDistributor` for the direct path. Finding 5
   - [x] Document first-come `NonEvmStakingPool` registration; add an ownership proof when an oracle starts reading `getStaker`. Finding 17
   - [x] Storage-layout check (`scripts/checkUpgrades.js`) covers every deployed UUPS contract: the 6 contracts recorded in `.openzeppelin/` plus `DeadCoinStakingPool` and `NonEvmStakingPool`, which run behind raw ERC1967 proxies and now have baselines in `storage-layouts/` (recorded 2026-12-17 with `scripts/recordStorageLayout.js`, which refuses unless the source matches the deployed commit ignoring comments; implementation slots read live). UUPS contracts with no recorded layout (the undeployed exit-desk contracts) are reported as warnings

   Code, regression tests and the testnet upgrade are complete (suite at the time: Hardhat 694 passing/2 pending; 622 passing/2 pending after the 2026-12-17 bounty removal deleted the zk tests and the walkthrough/manifest tests landed; Foundry 69/69, `scripts/checkUpgrades.js` green with all 8 deployed UUPS contracts covered; governance execute tx `0xef7e6825…0333`). Claim hardening (`f302d7b`): timelock-only pause/unpause on both claim contracts and `maxRewardPerClaim` enforced on zk claims; testnet upgrade proposal `18175956862872883647098514119257298543682847054935721672052851977421031125089`, txs propose `0xb461a020…a105`, vote `0x76c3d1d2…e992`, queue `0xae006594…10cd`, execute `0xf57d7438…83f4` (2026-12-16); `verifyDeployedBytecode` 10/10 and `auditLiveAuthority` 0 failures/3 warnings after upgrade.
2. **Premint vesting (mainnet gate).** [x] Timelock-owned `ResurgeVesting` (four-year linear vest, one-year cliff) deployed and disclosed in `docs/economics.md`; the testnet rehearsal moved the 990,000 RESURGE from `0x37eA…b911` into `0xC72576ba6f4B3032B9D5ed613026dDBd4781f291` (fund tx `0x82b7cd1f…3671`), with the vesting votes delegated back so governance still reaches quorum. [x] `CANCELLER_ROLE` on the timelock is held by the governance contract, not an EOA (verified 2026-12-14). [ ] Repeat the deployment against the production treasury at mainnet launch
3. **Attested path — Option A selected 2026-12-14.** Keep type-5 attested/oracle claims disabled on mainnet; BaaLS submitter is relayer-only. (Until 2026-12-17 zk v2 was the intended public claim path; it has been removed, see the note at the top.) Proposal tooling landed: `scripts/proposeAttestationResolution.js` + `scripts/lib/attestationResolution.js` (record-only governance view-call anchor — it does not itself revoke roles or disable policies; submitter role/exposed-key preflight; local governance execution test). [ ] Adopt `RES-MAINNET-ATTESTATION-001` in `docs/attestation-signoff-resolution.md` via governance, revoke/never grant the privileged roles on chain, and save the real adoption record as `ATTESTATION_SIGNOFF` (gate 8; since 2026-12-17 the readiness check also rebuilds every holder of the attested/relay roles from the role logs and requires a signoff hash to be an executed governance/timelock transaction). [ ] Keep any future signature-scheme change inside the EIP-712 digest when ML-DSA keys are introduced; on-chain BaaLS attestation-envelope verification is deferred unless a proven product need appears
4. **Testnet spoke.** [x] Redeployed a testnet-only Base Sepolia spoke against the fresh hub (`deployments/crosschain-hub-421614.json`, `crosschain-base-spoke-421614.json`, `base-spoke-e2e-421614.json`; timelock-owned receiver `0x2f3D…4B43`, sender `0x1315…1d3B`, pool `0xEDA3…6B79`); governance wiring executed 2026-12-15 and both relay (BaaLS `mintForRelay`, +2 RESURGE) and CCIP (message `0xfd15…7dac`, +414 RESURGE) paths passed E2E. Also fixed BaaLS relay gas limit (`d431f51`, 200k → 400k) after out-of-gas reverts; mainnet CCIP/spokes remain off pending audit.
5. **Audit engagement.** [x] Candidate freeze record with exact protocol/ChronoNode/BaaLS commits, binaries, manifests, and upgrade/evidence hashes added to `docs/audit-scope.md` §10 (claim-hardening contracts `f302d7b` / tree `7568548f…8afa`, ChronoNode `af3c704`, BaaLS `33e29f4`). [x] Contract freeze candidate: last `contracts/` change is claim hardening (`f302d7b`; previously exit-desk TWAP `2d88d19`); `docs/audit-scope.md` refreshed against it (contract list and line counts, test files, test counts; testnet upgrade executed 2026-12-16). [ ] Engage a firm for a single-chain v1 audit. Legal review runs in parallel
6. **zk re-enable: retired 2026-12-17.** The zk dormancy bounty was removed, so this item is closed and the checklist below is history. Former spec:
  [`docs/zk-plan-v2.md`](docs/zk-plan-v2.md) (background: [`docs/zk-anchoring.md`](docs/zk-anchoring.md)).
  [x] Canonical Solidity hashes/vectors are landed: `SP1DormancyVerifierV2.sol` computes
  `sourceAddressHash = keccak256(bytes(wallet))` and `proofHashV2` over the tip/root, with
  `test/vectors/zk-v2-vectors.json` as the shared golden vector. [x] BaaLS switched its v2
  builders/submitter to the canonical values (`6eb177d`, CI green; real canary relayed).
  [x] Claim model is a **dormancy
  bounty**: first valid claim wins, no source-key proof, UI/terms label “Dormancy bounty — first
  valid claim wins” and state that claiming does not transfer the dormant assets. Owner-only mode,
  if ever required, is a separate claim type. [x] Guest v2 + host v2: BaaLS-signed checkpoint
  (coverage `indexedFrom/indexedHeight`, production 10–15 min max age with a 1h hard cap,
  `nonceLag=3`) + sparse last-activity SMT (depth 256, canonical wallet strings, 1–128 byte
  wallets, empty leaf always fails); one v2 `abi.encode` blob (keep v1 encoder for regression).
  [x] 32-bit Docker build (`sp1:v3.4.0`, `riscv32im`), program ID from `cargo prove vkey`, V2
  verifier deployment (timelock-owned) with a **separate** checkpoint signer: testnet initially
  EOA (`0x953d…D216`), rotated 2026-12-14 to 2-of-3 Safe `0x8F62…192F`; the claim submitter key
  never signs checkpoints. [x] EIP-1271 Safe support + testnet Safe rehearsal: BaaLS `bec02ce`
  Safe signing mode (130-byte blob verified via `Safe.isValidSignature`), ChronoNode `81159db`
  variable-length checkpoint signatures, Safe deploy/proposal scripts, live checkpoint nonce 5
  Safe-signed. [dropped] Production Safe with independently held owners/governance setup.
  [x] Controller/registry V2 code: `submitZkDormancyClaimV2`, `verifyZkProofV2`, extended
  `proofHashV2`, and `zkProofVersion` gating (0 off / 1 v1 / 2 v2); 9 wiring tests and
  `checkUpgrades.js` green; deployment/proposal executed 2026-12-14. [x] BaaLS checkpoint
  endpoint + V2 submitter (checkpoint signer, registry `zkRewardPerClaim`, no local reward
  formula). [x] Twin golden vectors (hashes, SMT, EIP-712/1271) + must-fail guest vectors +
  Sepolia V2 `ClaimMinted` (real non-mock Groth16 proof, tx `0x21fd…c19f`, 500 RESURGE).
  [x] Governance re-enable on canary only (`minThresholdBlocks=10`, `zkRewardPerClaim=500`,
  `zkProofEnabled=true`, `minDormancySeconds=0`). [x] Canary signed two-indexer evidence
  (`deployments/indexer-evidence-421614.json`, refreshed 2026-12-17 at tip `980572`, root
  `0x066c20ae…7bb9`) and `980044..980350` backfill/ELF evidence
  (`deployments/backfill-evidence-421614.json`) generated 2026-12-16 after the clean 6 h local-RPC
  cycle; readiness passes gates 2 and 5 and reports 7 open
  gates as of 2026-12-17 (the hardened role-holder check counts the testnet submitter's
  attested/relay roles). [dropped] Before production 262,800: external audit, full-history backfill from genesis `0`
  with an independent unpruned node/provider (or audited challenge window), and the remaining
  production gates. Keep production thresholds off until all pass
7. **Sibling-repo hygiene.** [x] Merge ChronoNode PR #7 (tracked `Cargo.lock`, CI audit). [x] Merge BaaLS PR #28 (CI fixes and the round-robin consensus fix); merged as `a505457`, CI was green at that merge (deep re-verification 2026-12-16 found `d431f51` later introduced a Clippy `assertions_on_constants` failure in a test, fixed in the sibling-repo follow-up). [x] Clear the BaaLS advisories with major upgrades: `tiny_http_dh` replaces `tiny_http` (rustls 0.23), `k256` 0.14, `ed25519-dalek` 3.0, `lru` 0.18, and refreshed tokio/rustix; `cargo audit` reports 0 vulnerabilities (5 allowed warnings). [x] ChronoNode audit/proof/index hygiene (`6167193` onward, now `af3c704` — docs/config follow-up `e5023ca` plus early zkvm CLI gate): cleared 12 of 14 advisories (reqwest 0.13, sp1-sdk default network feature off removing ethers/ring/jsonwebtoken, k256 0.14, ed25519-dalek 3, sqlx 0.9 SQLite-only with libsqlite3-sys 0.40, object_store 0.14, utoipa 6/swagger-ui 10); `cargo audit` passes with 0 unignored vulnerabilities. The 2 remaining ignores (`crypto-bigint` via k256 0.13, `h2` 0.3 via reqwest 0.11) are confined to the optional pinned SP1 3.4 proving stack; the default build excludes them, but the production `--features zkvm` proving binary includes that stack, so clearing them requires an audited SP1 guest/VKEY migration. `cargo audit` exits 0 under `.cargo/audit.toml` with the 2 configured ignores and reports 20 warnings. Deployed to Dedi and prlt (current release `af3c704` binary sha256 `914972fb…d535`, superseding `77bcb1f` `673e51d1…f361`, through cutover fixes `221bd85`/`2b27f39`/`c34d9ba`/`db708fb`; 290 default tests / 299 `--features zkvm` tests green; max GLIBC 2.39). [x] Redeploy `baalsd` to dedi from master (`d431f51` on `c340849`; latest source `33e29f4`, current binary sha256 `bcb3d09a…b920`, superseding `25521a4c…4e76` and `f0e3df6d…77f5`; operator-pubkey allowlist `oracle.oracle_signer_pubkeys`/`BAALS_ORACLE_SIGNER_PUBKEYS` implemented in `a121246` and configured on Dedi `6a7b53e2…40d6` and prlt `9d976963…65bca`; live non-allowlisted synthetic proof rejected 400); relay gas limit raised to 400k after live out-of-gas reverts, relay watcher enabled for the Base Sepolia rehearsal; 176 tests, health 200, backups kept.
8. **Tokenomics decisions before mainnet.** Review: [`docs/tokenomics-review.md`](docs/tokenomics-review.md).
   - [x] Choose the launch boost policy: `setMaxBoost(10000)` (no boost) until a separate 3×
     budget vote (native worst case 94.6M/yr, Year-1 worst case 174.6M = 34.9% of maxMint; do not
     publish 111.5M as the maximum). Executed on testnet 2026-12-14; carry into the mainnet
     launch proposal.
   - [x] Mainnet native rate: bootstrap at 0.25 RESURGE/s, not the 1 RESURGE/s deploy default;
     Year-1 table updated for the 14-day bootstrap path in `docs/economics.md`; testnet executed
     2026-12-14; carry into the mainnet launch proposal.
   - [x] Disclose the 1,000,000 bootstrap premint (990,000 in `ResurgeVesting`, 10,000 test wallet)
     in README, economics and the tokenomics review; remove the “no pre-mine” claim.
   - [ ] Mainnet vesting delegate: governance-controlled multisig/timelock, not the bootstrap
     signer (testnet signer currently controls 98.7% of votes). Proposal script/tests ready:
     `scripts/proposeVestingDelegate.js` + `test/VestingDelegate.test.js` (local governance
     execution rehearsal passes; do not run on testnet yet because the bootstrap signer holds the
     quorum votes).
   - [x] Separate live testnet values (10k/20k/50k per 1-day epoch, zk 500/10, attested path on)
     from contract defaults and the mainnet proposal in `docs/minting-parameters.md` and
     `docs/economics.md`.
   - [x] zk bounty removed from the code 2026-12-17 (was: keep it behind the v2 gates). The live testnet global cap is 50k/day
     (~18.25M/yr max if fully exploited), the mainnet proposal is ~1.3M/yr.

### ⛔ Launch blockers from the December 2026 review
A full review in December 2026 found security and economics issues that must be fixed before an audit or mainnet.
The detailed findings are kept in the private plan, not in this public repo. Order of work:
- [x] **Phase A — harden reward minting:** fix the reward-claim, proof-verification and relay minting paths (done in PR #2)
- [x] **Phase A — close two minting holes found while choosing the limits:** (1) the dormancy-oracle path could mint a `ZkDormancyProof` claim with no proof and a caller-chosen amount — `LegacyClaimRegistry.submitLegacyClaim` now refuses that claim type, which is proof-path only; (2) `DormancyRewardController.setEpochDuration(0)` made the epoch reset on every call and silently disabled every epoch cap — the setter now requires 1 hour–365 days
- [x] **Phase A — finish the minting fixes outside the contracts:** zk v2 canary is live; per-chain reward/dormancy limits, epoch caps and relayer limits are documented; Option A keeps type-5 attested/oracle direct-mint roles off on mainnet (governance adoption tracked in work plan 3)
  - [x] Limits chosen and documented in [`docs/minting-parameters.md`](docs/minting-parameters.md), with testnet/mainnet params in `scripts/minting/` and `test/MintingParams.test.js` checking them against the contract bounds; `scripts/minting/printMintingPlan.js` prints the read-only governance plan
  - [x] Update the zk program to emit the public inputs the hub expects (v2, work plan 6).
    The v1 32-bit `0x000820d4…63d3` build was never set on chain. The deployed checkpoint-anchored
    sparse v2 guest (`0x003a5fbe…f986d6`, ELF sha256 `88255a49…3bfb7e`) emits the v2 public-values
    blob and was exercised by the real Groth16 canary claim; see [`docs/zk-plan-v2.md`](docs/zk-plan-v2.md).
    The old “guest is missing recipient” note is obsolete.
    - [x] Golden vector pinned on the Solidity side: [`test/ZkPublicValuesVector.test.js`](test/ZkPublicValuesVector.test.js) fixes the 288-byte `abi.encode` for a known vector (keccak `0xac0bd8…68ca00`), asserts the `0xc0` dynamic-string offset, that the recipient is the last head word, that changing the recipient changes the hash, and that the five-separate-values layout can never match. The v2 twin golden vectors (hashes, SMT, EIP-712/1271) and must-fail guest vectors landed and were exercised by the live v2 canary claim
- [x] **Phase A — fix CI on `main`:** upgrade-safety step (`scripts/checkUpgrades.js` exists and passes), Foundry job dependencies, subgraph schema — every job verified locally (contracts, foundry, frontend, subgraph) and **confirmed green in GitHub Actions** — 8 consecutive successful `main` runs through 2026-12-13, including the `checkUpgrades` and `guardMainnetDeploys` steps
- [x] **Phase B — core pool correctness** — contracts fixed and covered by regression tests, and **verified live on the fresh hub (2026-12-13)**: `scripts/verifyDeployedBytecode.js` now masks immutables and the metadata trailer and reports **10 of 10** active in-scope contracts (8 core proxies plus `DormancyRewardController` and `SP1DormancyVerifierV2`) running this repo's code, each UUPS `__self` equal to its implementation (evidence in [`docs/audit-scope.md`](docs/audit-scope.md) §9.1). `scripts/auditLiveAuthority.js`: 0 failures, 3 warnings. The retired v4 hub predates these fixes and is no longer used. The premint item below is a mainnet gate, not a testnet one:
  - [x] Tokens with transfer fees or rebases are rejected at stake time (`FeeOnTransferNotSupported`)
  - [x] Withdrawals stay open while a pool is paused (`unstake` is no longer pause-gated on either pool)
  - [x] Removing a pool stops accrual but keeps earned rewards claimable; `deauthorizeRetiredPool()` closes it out
  - [x] `ResurgeStakingPool` lock timing: compounding blends the lock timestamp instead of re-locking the whole position
  - [x] Timelock floored at 2 days on mainnet (`scripts/lib/timelockDelay.js`)
  - [x] `scripts/checkRoles.js` — rebuilds live role holders from `RoleGranted`/`RoleRevoked` and flags unexpected EOA holders
  - [x] `scripts/checkRoles.js` run against the live Arbitrum Sepolia hub; findings and remediation recorded in [`docs/role-check.md`](docs/role-check.md)
  - [x] Same check run against the Base Sepolia and Polygon Amoy spokes (`ROLE_CHECK_ADDRESSES` from `agents.md`); 6 and 7 EOA-held roles respectively, including the Amoy timelock being fully EOA-controlled. Recorded in [`docs/role-check.md`](docs/role-check.md)
  - [x] **Resolved by the fresh hub (2026-12-13); kept for history — the retired v4 hub was governed by an orphaned 60-second timelock.** `ResurgeToken`, `StakingPoolManager` and `ResurgeStakingPool` have `TIMELOCK_ROLE` and `DEFAULT_ADMIN_ROLE` (plus the manager/pool `EMERGENCY_PAUSER`/`RATE_SETTER_ROLE`) held by `0x65ddC441…D869` (minDelay 60 s), not by the active timelock `0xf412…cE87`; `RewardDistributor.EMERGENCY_PAUSER` is also on the orphan. The legacy timelock's `PROPOSER_ROLE`/`EXECUTOR_ROLE` are held by the **legacy** governance `0x2E3817C7…1228` and its `CANCELLER_ROLE` by EOA `0x9922…EB1E`, so the live DAO cannot set pool rates, add pools, pause or upgrade — only the distributor's minting parameters and the receiver are under the current timelock. The fix must be proposed on the legacy governance and cover **all four contracts** (token, manager, RESURGE pool, distributor pauser), revoking each `DEFAULT_ADMIN_ROLE` last: [`scripts/migrateTokenAuthority.js`](scripts/migrateTokenAuthority.js) is token-only today and must be widened. Evidence and the full table are in [`docs/role-check.md`](docs/role-check.md) §Finding 1b
  - [x] **Premint vested on the testnet rehearsal (2026-12-14); repeat for mainnet.** The 990,000 RESURGE moved from the bootstrap signer `0x37eA…b911` into the timelock-owned vesting contract `0xC72576ba6f4B3032B9D5ed613026dDBd4781f291` (fund tx `0x82b7cd1f…3671`), disclosed in `docs/economics.md`, and `CANCELLER_ROLE` on the timelock is held by governance rather than an EOA. Repeat the vesting deployment and authority checks on the production deployment (work plan 2)
  - [x] (Retired v4 hub only for the original v4 receiver; the fresh hub's testnet-only `CrossChainReceiver` was deployed 2026-12-15 with the timelock as sole role holder and the deployer's roles renounced immediately.) Revoke `DEFAULT_ADMIN_ROLE`/`TIMELOCK_ROLE`/`EMERGENCY_PAUSER` from the deployer EOA on the active `CrossChainReceiver` v2 and revoke the dead `DORMANCY_ORACLE_ROLE` on `RewardDistributor` — batch prepared and dry-run by [`scripts/revokeDeployerRoles.js`](scripts/revokeDeployerRoles.js) (grants a replacement pauser before revoking; see [`docs/role-check.md`](docs/role-check.md))
  - [x] **Governance windows are counted in blocks, and Arbitrum's `block.number` is the L1 number.** Solidity on Arbitrum returns the **L1 Ethereum block number** (≈12 s cadence), not the L2 number (≈0.25 s). The previous fix assumed 0.25 s and would have made a 7-day mainnet vote ~48× too long. `scripts/lib/governanceTiming.js` now uses 12 s for Arbitrum One/Sepolia, converts the intended durations, refuses a mainnet window under 2 days, and every deploy script logs the resolved values. `ResurgenceGovernance` is not upgradeable, so the fresh testnet was deployed with the explicit fast cycle (2/50 blocks). `test/GovernanceTiming.test.js` covers both the L1 cadence and the old 0.25 s mistake.
- [ ] **Phase C — economics:** (in-repo work done) published emission schedule and per-pool budgets, pool admission rules and launch bootstrap plan in [`docs/economics.md`](docs/economics.md); frontend shows pool rewards as RESURGE per day shared by stakers and no longer prices dead-coin TVL in dollars; 10%/30% treasury fee disclosure added to the docs, pool flows and claim modal; treasury fees are now indexed by the subgraph and shown on the treasury page
  - [ ] **Legal review** — including whether using exit desk fees to buy back and burn RESURGE raises securities risk (blocking before any real-money deploy; see [`docs/exit-desk-launch-values.md`](docs/exit-desk-launch-values.md))
- [x] **Pre-audit contract findings resolved** — three independent reviews found nothing critical or high; every finding below is fixed or dispositioned (round-1 fixes in `e86fa9d`, upgraded on testnet in `f1ef502`). Every finding with its disposition is in [`docs/contract-reviews.md`](docs/contract-reviews.md).
  - [x] **`setMinStakeDuration` is bounded (medium):** capped at `MAX_MIN_STAKE_DURATION` (365 days), so a long duration can no longer overflow `userStakedAt + minStakeDuration` and panic every `unstake`
  - [x] **Per-epoch reward cap is real now:** `maxRewardPerEpoch` is charged per chain per one-day epoch on the legacy, zk and `releaseClaim` paths and raises the previously-dead `RewardCapExceeded`; a cap of 0 means uncapped (`_chargeEpoch`)
  - [x] **Source-transaction replay:** `consumedSourceTxHashes` rejects a second claim naming an already-minted source transaction, on the legacy, permissionless and zk paths, and `releaseClaim` re-checks it because a quarantined claim reserves neither its proof nor its transaction while it waits
  - [x] **Chain policy disable actually disables:** a `claimPolicyConfigured` flag stops `setClaimPolicy(X, {enabled:false})` from falling back to the enabled default policy
  - [x] **A paused RESURGE pool can be retired:** `setRewardRate` is no longer pause-gated
  - [x] **Boost multiplier is bounded:** `setMaxBoost` is capped by `MAX_BOOST_BPS_CEILING` (10x), so governance cannot raise the multiplier far enough to overflow reward maths and freeze exits. Retroactive boost (finding 16) is fixed: `setUserBoost` settles accrued rewards at the old multiplier first (`e86fa9d`)
  - [x] **A bad reward rate can no longer block withdrawals:** both pools cap `setRewardRate` at `MAX_REWARD_RATE` (1e27 wei/s, the whole supply per second), because `unstake` runs `updateReward` and an overflowing accumulator would have frozen exits, not just rewards
  - [x] **`deauthorizeRetiredPool` can no longer sever an arbitrary pool:** it requires the pool to report this manager through `stakingPoolManager()` and refuses the RESURGE pool, which must keep minting for every compound
  - [x] **Quarantine is still unreachable** — `markClaimQuarantined` and its error were removed; auto-quarantine and risk-manager release/reject remain (work plan 1)
  - [x] **`minHistoricalBalance` cannot be enforced** — marked deprecated/unenforced, storage slot retained for proxy layout, governance sets it to 0 (work plan 1)
  - [x] **Medium — the lock is per position, not per token:** fixed by blending the lock start on top-up (amount-weighted), with regression test (work plan 1)
### Decisions (all made 2026-12-13)
**Decided 2026-12-13 (owner approved the recommendations; implemented in `e86fa9d`, testnet upgrade `f1ef502`):**
- Lock: on top-up, blend the lock start to the amount-weighted average timestamp (same method as compounding).
- Retirement (finding 12): add `totalAccrued`/`totalClaimed` to `DeadCoinStakingPool`; `deauthorizeRetiredPool` requires zero outstanding; pre-upgrade claims subtracted saturatingly.
- Quarantine (finding 8): delete `markClaimQuarantined` and its error; auto-quarantine above `maxRewardPerClaim` stays.
- `minHistoricalBalance`: drop the field from the claim policy.
- Boost (finding 16): boost changes affect future accrual only — settle at the old boost first.
- Verifier swap (finding 5): move the claimed-wallet registry into `DormancyRewardController`.
- `NonEvmStakingPool` registration (finding 17): document now; add an ownership proof when an oracle starts reading `getStaker`.
- EIP-712 signature-scheme binding: decided in the second round below.

**Decided 2026-12-13, second round (implemented except the EIP-712 signature-scheme binding, which waits for ML-DSA keys):**
- (Retired 2026-12-17 with the zk bounty.) zk anchoring: oracle checkpoint. The guest checks header proof-of-work and linkage and commits the tip block hash, and the contract compares it with a BaaLS-attested block hash.
- zk on testnet now: a governance proposal sets `zkProofEnabled=false` until the guest is anchored. **Done 2026-12-13** (execute tx `0xca9ab0cc…040e4`; bitcoin and dogecoin both `zk=false`).
- Mainnet premint: vest it to the treasury in a timelock-owned vesting contract, disclosed in `docs/economics.md`.
- ~~BaaLS submitter on mainnet: keep one submitter key, have the registry verify the BaaLS attestation signature on chain, and keep tight epoch caps.~~ Superseded 2026-12-14 by Option A: keep attested type-5/oracle and relay-mint paths disabled on mainnet; the zk bounty was later removed (2026-12-17), and the submitter is relayer-only.
- EIP-712 signature-scheme binding: change the format once, together with the post-quantum (ML-DSA) keys.
- (Retired 2026-12-17 with the zk bounty.) Sparse zk proofs: address index proof. ChronoNode commits a per-address activity Merkle root at each checkpoint, and the guest proves no entry exists after the last activity.
- dedi listeners: bind `baalsd` (18080) and `chrononode-cli` (18100) to 127.0.0.1. **Done 2026-12-13.**
- Spokes: redeploy one testnet spoke now to keep the relay and CCIP paths exercised before the audit.

**Decided 2026-12-14 (zk v2 plan review), superseded 2026-12-17 when the bounty was removed:**
- Claim model: **dormancy bounty** — first valid claim wins; no source-key ownership proof; the
  claimant receives the fixed RESURGE bounty, never the dormant assets. UI/terms must say so.
  An owner-only mode, if ever required, is a separate claim type/allowlist.
- Checkpoint signer: **separate from the claim submitter**; EOA on testnet, EIP-1271 Safe
  2-of-3 on production. The submitter key never signs checkpoints.
- Checkpoint freshness: 10–15 min on production, 1 hour hard cap; `nonceLag=3` so an in-flight
  proof is not invalidated by the next checkpoint.
- Production gate: a challenge window (24–72h + bond) or two independent indexers before the
  262,800 threshold; the 500 RESURGE canary may skip it.

The options weighed for each decision are kept in git history and in [`docs/contract-reviews.md`](docs/contract-reviews.md); the work plan above turns them into tasks.

- [ ] **Phase D — audit:** (scope done) [`docs/audit-scope.md`](docs/audit-scope.md) now covers all in-scope contracts and every mint/burn path with its guard, and the exit desk has its own pre-audit review with dispositions in [`docs/exit-desk-review.md`](docs/exit-desk-review.md) (no critical/high/medium findings); remaining is the external engagement of a single-chain v1 audit (listed under external gates)
- [ ] **Phase E — expansion:** spoke chains, non-EVM claims and the relay only after their own audits
- [ ] **Ongoing — post-quantum readiness** — plan written in [`docs/post-quantum.md`](docs/post-quantum.md), with every signature/key surface inventoried and cited:
  - [x] Inventory and threat ranking, including the finding that the live `LegacyClaimRegistry.submitLegacyClaim` path discards the BaaLS attestation blob (`:279`) and authorises purely on the caller's role, so no on-chain attestation envelope exists today
  - [x] Ordered roadmap marked `[NOW]` / `[BEFORE MAINNET]` / `[POST-AUDIT]` / `[WATCH]`
  - [x] `[NOW]` — fix the admin/authority gaps first (they dominate a quantum threat and are fixable today). The fresh hub closed the timelock and deployer-role gaps (0 audit failures) and vested the premint 2026-12-14; repeat these checks on the production deployment
  - [x] `[BEFORE MAINNET]` — **hybrid PQ SSH is already live**: the host runs OpenSSH 10.2p1 whose default `KexAlgorithms` leads with `mlkem768x25519-sha256`, and a default connection from an OpenSSH 9.6 client negotiates `sntrup761x25519-sha512@openssh.com`, so every deploy is hybrid today with no config change. Remaining is client currency: below 9.9 a client cannot use ML-KEM and falls back to `sntrup761` (still hybrid). Measured in [`docs/post-quantum.md`](docs/post-quantum.md) §3.0
  - [x] `[BEFORE MAINNET]` — **PQ TLS is live.** Caddy was upgraded from 2.6.2 to 2.11.9 from the official Caddy apt repository; `openssl s_client` reports `Negotiated TLS1.3 group: X25519MLKEM768` on `resurge.cc`, `subgraph.resurge.cc` and `chrono.resurge.cc`, and an explicit classical `X25519` probe still completes. The old binary is backed up at `/usr/bin/caddy-2.6.2.bak`; revert and restart if a client regression appears. Remaining: monitor the negotiated group. `baalsd`/`chrononode-api` were rebound to `127.0.0.1` on 2026-12-13 (see `docs/post-quantum.md`)
  - [x] `[BEFORE MAINNET]` — **BaaLS EVM key rotated after public exposure.** The old key `0x2016…a447` (in a public unit test) was renounced on the old hub and replaced by `0x01DD…B6Bc` on the fresh hub; see `docs/role-check.md` §Key rotation. The signature-scheme binding remains open below.
  - [ ] `[BEFORE MAINNET]` — put the signature scheme inside the EIP-712 digest so old and new attestations cannot be replayed against each other
  - [ ] `[POST-AUDIT]` — add a PQ attestation verifier behind a timelock-set address and run a dual-verify window (the SP1 verifier this first referred to was removed 2026-12-17)

### Open items found 2026-12-17 (tooling pass, prlt-vps check, resurge.cc walkthrough)
- [x] **Wallet-connected walkthrough of resurge.cc.** Ran on the live site with funded test wallet `0x9922…EB1E` on Arbitrum Sepolia (browser + MetaMask), 2026-12-17. Fixed the blockers found:
  - `StakeModal`/`UnstakeModal` added hooks after `if (!isOpen) return null`, crashing the pool page on open; hooks moved above the early return, Unstake MAX/amount precision fixed (`formatUnits`/`parseUnits`), gas label corrected from MATIC to native.
  - `fetchUserPosition` built the subgraph position id with an extra `0x` (`user0xpool`), so wallet positions read as indexer-unavailable and disabled Unstake/Claim; fixed. Pool detail, pool list and dashboard now read `userStakedAmount`/`earned` on chain for user amounts (subgraph `unclaimedRewards` is only reset on claims and always read 0 between claims).
  - Proposal detail read Governor `state()` with the hex subgraph id instead of uint256 `proposalId`, showing every proposal Defeated; fixed. Added Queue proposal and Execute proposal buttons for Succeeded/Queued proposals, and added the missing Arbitrum Sepolia gas-price fee overrides to vote/propose/queue/execute/bridge hooks (the first vote failed at RPC with MetaMask's low suggested max fee).
  - Claim wizard left-padded chain ids with `pad(..., {size:32})`; fixed to right-pad (matching `encodeBytes32String`) so vault/burn reads and `sourceChainId` work. Submitting now explains that legacy claims go through the BaaLS oracle/attestation pipeline instead of sending the guaranteed-revert `submitLegacyClaim` (it is `DORMANCY_ORACLE_ROLE`-only).
  - Verified live: claimed 331.4 RESURGE, approved + staked 1 DEADTEST, unstaked 1 DEADTEST, delegated to self, created a no-op test proposal, voted with the test wallet (the first proposal correctly Defeated below the 40k quorum; second proposal `698192…22381` passed with `0x37eA…b911`'s vote), queued and executed through the UI (final on-chain state Executed; timelock 60s); network switcher round-tripped Arbitrum Sepolia → Arbitrum One (empty mainnet config, no testnet fallback) → Arbitrum Sepolia.
- [x] **Redeploy resurge.cc without the bounty wizard.** Done 2026-12-17 from `6f2f445` (backup `/var/www/resurge.bak-20261217-2`). The build rsynced during the walkthrough included a v2 zk-bounty submission path in the claim wizard (`submitZkDormancyClaimV2`); the bounty was removed in code the same day (PR #11), so rebuild from `main` and redeploy. The `chrononode-resurge-api.service` added on Dedi (`127.0.0.1:18102`, behind `chrono.resurge.cc`) served that path; decide whether to keep it for the explorer or retire it with the bounty services in `docs/testnet.md`.
- [x] **Testnet bounty-removal upgrade.** `RewardDistributor`, `LegacyClaimRegistry` and `DormancyRewardController` upgraded through governance (proposal `96834585…301522`, execute `0xe3814b11…c005`, 2026-12-18 00:27 UTC); readiness bounty gate passes, `verifyDeployedBytecode` 9/9, `auditLiveAuthority` 0 failures. Record: `deployments/upgrade-bounty-removal-20261217.json`.
- [x] **Stop the bounty's off-chain services on Dedi.** Checkpoint publisher timer stopped and disabled 2026-12-18; no proving jobs were running; the deployed monitor updated to the version without checkpoint checks (`docs/testnet.md`).
- [ ] **Retire the SP1 verifiers and checkpoint Safe from the runbooks.** v1 `0x481c…3C6F`, V2 `0x22C9…FD6E`, Safe `0x8F62…192F`; nothing on the hub calls them any more.
- [~] **Mainnet frontend build config.** Set `NEXT_PUBLIC_DEFAULT_CHAIN_ID=42161` and every `NEXT_PUBLIC_ARBITRUM_*_ADDRESS` key, including `NEXT_PUBLIC_ARBITRUM_NON_EVM_POOL_ADDRESS` and `NEXT_PUBLIC_ARBITRUM_LEGACY_CLAIM_REGISTRY_ADDRESS`. Since `ac78946` the unprefixed keys feed only 421614 and 31337, so a mainnet build without the prefixed keys shows empty contracts rather than testnet ones. `frontend/next.config.mjs` now refuses a `42161` build that is missing any required Arbitrum One hub key, and `.env.example` lists them; supply the real mainnet addresses at deployment.
- [x] **Serve resurge.cc HTML with `Cache-Control: no-cache`** (Caddy on hashhard-dedi). Applied 2026-12-17 in `/etc/caddy/sites/resurge.cc.caddy` (backup `.bak-20261217`): HTML/fallback responses send `Cache-Control: no-cache`, `_next/*` hashed assets send `public, max-age=31536000, immutable`; verified live via `curl -sI https://resurge.cc`.
- [x] **Two-indexer evidence refresh (superseded by the bounty removal).** Before PR #11 landed, prlt-vps was extended from 980350 to 980572 and `scripts/collectIndexerEvidence.js` re-run (matching tip `980572`, root `0x066c20ae…7bb9`, 2,173,296 leaves, Dedi Safe nonce 688 / prlt EOA nonce 3, 73 s skew). Blocks 980351..980572 reached prlt through a temporary SSH tunnel to Dedi's Bitcoin Core RPC (disclosed in `deployments/second-indexer-421614.json`); prlt config/service restored to stopped/disabled. The evidence only served the removed bounty and no readiness gate reads it now; it is kept as a record.
- [x] **Exit-desk upgrade coverage at deploy time.** `BuybackBurner`, `DeadTokenRegistry`, `DeskVault` and `ExitDesk` are UUPS and not deployed yet. `scripts/exitDesk/deploy.js` deploys through the OZ plugin and now fails closed unless a `.openzeppelin/*.json` manifest records all four proxy addresses and impl layouts (helper `scripts/lib/ozManifest.js`, tested in `test/OzManifest.test.js`), so the committed manifest gives `checkUpgrades.js` coverage; if a future deployment bypasses the plugin, record `storage-layouts/` with `scripts/recordStorageLayout.js`.
- [~] **Readiness checks that stay manual.** `checkMainnetReadiness.js` checks the audit report, that the live implementations expose none of the removed bounty functions, the submitter's roles, tokenomics, the timelock delay, the vesting delegate, every attested/relay/SP1 role holder and the adoption tx. Still operational: claim-policy/relay-limit closure and gate 9's tool outputs. `docs/mainnet-evidence-pack.md` is the template for recording them at launch. (The Safe, guest ELF and checkpoint checks went with the bounty on 2026-12-17.)
- [x] **Stale host docs in `agents.md`.** Updated "Hosting Infrastructure", the frontend rsync/SSH-tunnel snippets, and the frontend env example to `hashhard-dedi` (`40.160.34.83`), `/var/www/resurge/`, `resurge.cc`, and `subgraph.resurge.cc` (fresh hub addresses; see `docs/dns.md`). `agents.md` is gitignored, so this lives only in the local checkout.
- [x] **Contracts registry page** (`frontend/src/app/resurgence/contracts/page.tsx`) now lists the DEADTEST `DeadCoinStakingPool` proxy `0xc3FD7768A43cE0d28E018534Dc0B705D7F172314` (env-overridable in `frontend/src/lib/contracts.ts`). The checkpoint Safe row added during the walkthrough was dropped with the bounty.

- [ ] **Finish the Bitcoin removal (node deleted 2026-12-18, see `docs/testnet.md`).** ~~Remove the Bitcoin option from the resurge.cc claim wizard~~ (done 2026-12-18, deployed; backup `/var/www/resurge.bak-20261218`); turn off the hub's Bitcoin claim policy by governance; **keep ChronoNode and `chrono.resurge.cc`** (ChronoNode is the revival design's evidence, screener and proof source for UTXO coins and runs the attester daemons) (done 2026-12-18: `chrono.resurge.cc` serves a temporary ChronoNode landing page from `ops/chrono-parked/` until a revival chain's API runs); optionally delete only the Bitcoin leftovers on Dedi: the 4.7 GB ChronoNode Bitcoin index, `/opt/bitcoin*` and the Bitcoin unit files.

### Dead-coin revival (design approved 2026-12-17; plan next)
Direction for replacing the removed wallet-dormancy bounty, approved by the owner. Read
[`docs/superpowers/specs/2026-12-17-dead-coin-revival-design.md`](docs/superpowers/specs/2026-12-17-dead-coin-revival-design.md)
before any work here; it lists the decisions, how they fit the existing contracts, and 11 open questions.
- [~] **Full design:** Part 2 of the spec (contracts, lifecycle, season accounting, bonded attester network, invariants, rollout) is drafted, builder-checked and approved by the owner (2026-12-17); next a plan via `superpowers:writing-plans`. No contract work before that.
- [ ] **Third attester operator:** recruit at least one independent operator before mainnet relies on the attester quorum.
- [ ] **Revise `docs/attestation-signoff-resolution.md`** to name the bonded attester network before governance adopts it.
- [ ] **One audited contract release** (owner's choice: reopen the freeze rather than phase it): listing with evidence hash and RESURGE listing stake (launch window free/discounted), mechanism presets chosen per coin by vote (burn-then-stream, lock-as-hedge, revival rounds, burns-as-voice), per-coin tiered epoch budgets split pro rata. Add to `docs/audit-scope.md` and the RFP.
- [ ] **Graveyard page on resurge.cc:** dead-coin screener (Candidates) + revival board (Listed), watchlist, "Propose" prefilling a listing proposal; needs an off-bundle data job.
- [ ] **Premint split (decided 2026-12-17):** on mainnet 20% (200,000) goes to the treasury as an operations fund spent by proposal (hosting, frontend work); 80% (800,000) stays in `ResurgeVesting` (4-year vest, 1-year cliff). Update `docs/economics.md` §4.4 and the mainnet deploy/vesting scripts. The launch boost is a time-limited multiplier on minted rewards, not paid from the premint.
- [ ] **Counsel review** of listing stake, launch boost, burn-for-reward and exit-desk buy-and-burn together (no random draws, no price-rise marketing).
- Not planned: more bridge chains for "value" (keep Arbitrum canonical) and an own PoW L1.

### External gates (require action outside the repo)
- [ ] **Engage professional audit firm** — CertiK, ConsenSys Diligence, OpenZeppelin, or Halborn. Budget $15k–$80k. Submit `docs/audit-scope.md`.
- [x] **Fresh Arbitrum Sepolia testnet rehearsal** — redeployed the hub from `main` on 2026-12-13: token, timelock, distributor, manager, RESURGE pool, fast governance (2/50 blocks), non-EVM pool, real SP1 verifier and LACE claim contracts. The authority audit is 0 failures; the subgraph is live at `subgraph.resurge.cc` (Graph Node 0.35 + host Postgres `graphnew`); frontend at `resurge.cc`. Addresses in [`agents.md`](agents.md) §Current testnet and [`deployments/resurgence-deployment-manifest-20261213T190000Z.json`](deployments/resurgence-deployment-manifest-20261213T190000Z.json). SP1/claim wiring and the demo DEADTEST pool proposals have both executed (`7cb9ec2`, `b0d3eb1`)
- [ ] **Launch Immunefi bug bounty** — after audit completes. Tiers defined in `docs/security-checklist.md`.
- [ ] **Arbitrum mainnet deployment** — deploy hub contracts after audit passes
- [ ] **Multi-chain spoke deployment** — deploy StakingPoolManager + CrossChainSender on Polygon, BSC, Base (Phase 10)
- [ ] **Set up initial dead coin pools** — run `scripts/proposeInitialPools.js` post-mainnet
- [ ] **Seed DEX liquidity** — Uniswap v3 or Camelot RESURGE/ETH pool on Arbitrum
- [ ] **Exit desk buyback** — [x] time-weighted price source written: `UniswapV3TwapPriceSource` (30-minute Uniswap v3 TWAP of the adapter's own pools, per-pool liquidity floor, no owner; unit, burner-integration and Arbitrum fork tests). After the RESURGE pool exists: set its liquidity floors and pool observation cardinality, have it audited, deploy `UniswapV3SwapAdapter` with the USDC and ETH paths, and approve both through the timelock (a Camelot pool would need its own adapter). Until then the burn half of exit desk fees waits in `BuybackBurner`. See `docs/exit-desk-launch-values.md`
- [ ] **Wire monitoring** — import `monitoring/tenderly-alerts.json`, `monitoring/defender-sentinel.json`, deploy Forta bot
- [x] **Frontend live** at https://resurge.cc (VPS static export via rsync on `hashhard-dedi`; Fleek/IPFS is optional). The old `resurge.baals.network` name remains an alias

### Optional improvements
- [x] Foundry fuzz tests — `test/fuzz/LegacyClaimFuzz.t.sol` (9 fuzz tests, 256 runs each; the quarantine test went with `markClaimQuarantined` in `e86fa9d`): claim lifecycle state machine, ID determinism, RBAC, re-submission semantics
- [x] Existing fuzz tests: StakingPoolFuzz, ResurgeStakingFuzz, RewardDistributorFuzz, DormancyOracle, DormancyOracleE2E, NonEvmStakingPool
- [ ] Mainnet fork tests against live Arbitrum state
  - [x] Exit desk: `test/ExitDeskFork.test.js` deploys all four contracts on an Arbitrum One fork against the real USDC/USDC.e/WETH/router, reads every `initialize` field back, and checks the role split. Gated behind `FORK_ARBITRUM=true` so CI stays offline
  - [ ] Protocol-level fork tests (pools, claims, governance) need an Arbitrum mainnet deployment to fork against
- [ ] Formal verification (Certora) for reward accumulator math
- [x] Subgraph deployed for the current testnet hub and `subgraph.yaml` populated with testnet addresses (update addresses for production)
- [x] **Stop pages from fabricating zeros when the indexer is down.** `fetchPools` returns `null` (unreachable) instead of `[]` (no rows); `/pools/detail` and the current list views show explicit unavailable states instead of a card reading 0 staked. Legacy `/resurgence/pools` routes now redirect to the consolidated pages.
- [x] **Finish the same treatment on the pool list and analytics views.** `fetchPoolsWithUserPosition` also returns `null` now, so both list pages show "Pool data unavailable on {chain}" (pools may still be live on-chain) instead of "No staking pools available yet", and analytics carries an explicit "indexed data is unavailable — these are not measurements" banner rather than letting its 0s read as measured KPIs.
- [x] **Same collapse, lower harm, fixed:** the six list fetchers (`fetchUserStakingHistory`, `fetchProposals`, `fetchUserVotes`, `fetchUserRewardClaims`, `fetchLegacyClaims`, `fetchAllUsers`) now return `null` when the indexer is unreachable instead of inventing `[]`, and the single-row fetchers (`fetchUser`, `fetchProposal`, `fetchLegacyClaim`, `fetchUserPosition`) return `undefined` for an outage so `null` can keep meaning “no such row”. The dashboard, governance list and detail, legacy-claim list and detail, user profile, treasury, and pool-detail views render “data unavailable — unknown, not empty” and dash out counts instead of reporting 0 or “not found”.
- [ ] Community channels (Discord, Telegram, Twitter/X)
