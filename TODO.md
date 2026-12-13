# Resurgence Protocol — TODO

## Status: Phase 7 ready. Hub chain = Arbitrum. Testnet = Arbitrum Sepolia. Awaiting external audit engagement.

---

## ✅ COMPLETED

### Contracts
- [x] Contract standardization (ResurgeToken, consistent naming)
- [x] OpenZeppelin migration: v4 → v5 (contracts-upgradeable 5.x)
- [x] Local `ReentrancyGuardUpgradeable` shim (ERC-7201 slot, initializer-safe)
- [x] ReentrancyGuard on stake / unstake / claimRewards
- [x] Custom errors throughout (gas-efficient, OZ v5 compatible)
- [x] NatSpec documentation on all contracts
- [x] UUPS proxy pattern: ResurgeToken, DeadCoinStakingPool, ResurgeStakingPool, StakingPoolManager, RewardDistributor
- [x] Emergency pause / unpause on all core contracts
- [x] AccessControl roles: TIMELOCK_ROLE, EMERGENCY_PAUSER, MINTER_ROLE, PAUSER_ROLE, RATE_SETTER
- [x] Fix: DeadCoinStakingPool.initialize() grant EMERGENCY_PAUSER to manager (was missing, caused pauseStakingPool to always revert)
- [x] Fix: DeadCoinStakingPool.unpause() role changed DEFAULT_ADMIN_ROLE → TIMELOCK_ROLE
- [x] StakingPoolManager.getAllSupportedDeadCoins() view function
- [x] ResurgeStakingPool: boost mechanism, early-unstake penalty (5% burned), compounding
- [x] RewardDistributor: Chainlink oracle integration (1×–2× emission multiplier, staleness check)
- [x] Dynamic reward rate adjustment based on TVL in StakingPoolManager
- [x] ResurgenceGovernance: OZ Governor + TimelockControl, 7-day voting, 4% quorum, 100k threshold
- [x] Cross-chain contracts: LayerZeroBridge, ResurgeBridgeToken, GovernanceHub, GovernanceSpokeChain (NOTE: LayerZero approach superseded — Phase 10 uses Chainlink CCIP instead; these contracts are reference only)

### Tests (351 passing in CI as of December 2026)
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
- [x] Network switcher dropdown (Polygon, Amoy, Arbitrum, Optimism — Mumbai removed)
- [x] Dashboard: portfolio, positions, recent activity, Claim All button, RESURGE price
- [x] Staking Pools page: APR, TVL, user stake
- [x] Individual Pool page: stake / unstake / claim modals
- [x] Governance portal: proposal list, voting interface, create proposal form, delegation
- [x] Analytics page: TVL breakdown, emission schedule, token supply bar
- [x] Docs page: comprehensive protocol documentation
- [x] Gas estimation in StakeModal, UnstakeModal, ClaimModal
- [x] RESURGE price hook via CoinGecko API
- [x] All pages wired to subgraph via graphql.ts (no mock data in pages)
- [x] /api/subgraph dev simulator for local development without a deployed subgraph
- [x] Fix: generateStaticParams returning 'placeholder' → returns []
- [x] Fix: ProposalDetailClient state derivation covers all 6 proposal states
- [x] IPFS static export configured (output: 'export' in next.config.mjs)
- [x] fleek.config.json for Fleek IPFS deployment
- [x] EmergencyControls component in header

### Subgraph
- [x] schema.graphql with all entities
- [x] Mappings: staking, pools, governance, resurgeToken, rewardDistributor, resurgeStaking, timelock
- [x] subgraph.yaml manifest (placeholder addresses — replace after mainnet deployment)
- [x] graphql.ts query functions wired to all pages

### Tooling & Infrastructure
- [x] .github/workflows/ci.yml: contracts compile+test, frontend typecheck+build, subgraph build
- [x] monitoring/tenderly-alerts.json (9 alert rules)
- [x] monitoring/defender-sentinel.json (4 OZ Defender Sentinels)
- [x] monitoring/forta-bot/ (reentrancy, upgrade, role, large-claim detection)
- [x] docs/audit-scope.md (audit submission package)
- [x] docs/security-checklist.md
- [x] README.md (comprehensive)
- [x] Hardhat config: Polygon, Amoy, Arbitrum, Optimism networks (BSC, Base, Avalanche, Ethereum to be added in Phase 10)

---

## 🔲 REMAINING

### ⛔ Launch blockers from the December 2026 review
A full review in December 2026 found security and economics issues that must be fixed before an audit or mainnet.
The detailed findings are kept in the private plan, not in this public repo. Order of work:
- [x] **Phase A — harden reward minting:** fix the reward-claim, proof-verification and relay minting paths (done in PR #2)
- [ ] **Phase A — finish the minting fixes outside the contracts:** update the zk program to send the new proof fields, choose the per-chain reward and dormancy limits, epoch cap and relayer limits, and decide who holds the direct mint role; keep those claim types switched off on testnets until then
- [ ] **Phase A — fix CI on `main`:** upgrade-safety step (`scripts/checkUpgrades.js` is missing), Foundry job dependencies, subgraph schema
- [ ] **Phase B — core pool correctness:** tokens with transfer fees or rebases, withdrawing while paused, rewards after a pool is removed, lock timing in `ResurgeStakingPool`, timelock of at least 2 days, a role check across every deployed contract
- [ ] **Phase C — economics:** published emission schedule and per-pool budgets, pool admission rules, launch bootstrap plan, no USD APR in the frontend, treasury fee disclosure, legal review (including whether the exit desk's buy-and-burn of RESURGE with fees raises securities risk)
- [ ] **Phase D — audit:** expand `docs/audit-scope.md` to every contract that can mint, then audit a single-chain v1
- [ ] **Phase E — expansion:** spoke chains, non-EVM claims and the relay only after their own audits
- [ ] **Ongoing — post-quantum readiness:** hybrid post-quantum TLS and SSH on the frontend and servers, swappable signature verifiers, a migration path for BaaLS attestations

The items below wait until Phase A is done.

### External gates (require action outside the repo)
- [ ] **Engage professional audit firm** — CertiK, ConsenSys Diligence, OpenZeppelin, or Halborn. Budget $15k–$80k. Submit `docs/audit-scope.md`.
- [x] **Arbitrum Sepolia testnet rehearsal** — contracts deployed, subgraph live (indexing), frontend live at resurge.baals.network
- [ ] **Launch Immunefi bug bounty** — after audit completes. Tiers defined in `docs/security-checklist.md`.
- [ ] **Arbitrum mainnet deployment** — deploy hub contracts after audit passes
- [ ] **Multi-chain spoke deployment** — deploy StakingPoolManager + CrossChainSender on Polygon, BSC, Base (Phase 10)
- [ ] **Set up initial dead coin pools** — run `scripts/proposeInitialPools.js` post-mainnet
- [ ] **Seed DEX liquidity** — Uniswap v3 or Camelot RESURGE/ETH pool on Arbitrum
- [ ] **Exit desk buyback** — after the RESURGE pool exists: write a time-weighted price source (at least 30 minutes, minimum-liquidity check), have it audited, deploy `UniswapV3SwapAdapter` with the USDC and ETH paths, and approve both through the timelock (a Camelot pool would need its own adapter). Until then the burn half of exit desk fees waits in `BuybackBurner`. See `docs/exit-desk-launch-values.md`
- [ ] **Wire monitoring** — import `monitoring/tenderly-alerts.json`, `monitoring/defender-sentinel.json`, deploy Forta bot
- [ ] **Frontend already live** at resurge.baals.network (VPS static export via rsync; Fleek/IPFS is optional)

### Optional improvements
- [x] Foundry fuzz tests — `test/fuzz/LegacyClaimFuzz.t.sol` (10 fuzz tests, 256 runs each): claim lifecycle state machine, ID determinism, RBAC, re-submission semantics
- [x] Existing fuzz tests: StakingPoolFuzz, ResurgeStakingFuzz, RewardDistributorFuzz, DormancyOracle, DormancyOracleE2E, NonEvmStakingPool
- [ ] Mainnet fork tests against live Arbitrum state
- [ ] Formal verification (Certora) for reward accumulator math
- [ ] Subgraph deployment and address population in `subgraph.yaml`
- [ ] Community channels (Discord, Telegram, Twitter/X)
