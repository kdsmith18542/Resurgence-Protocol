# Fresh testnet — Arbitrum Sepolia, 2026-12-13

This replaces the May 2026 v4 deployment. It was initially deployed as a **hub-only** testnet;
the old Amoy/Base deployments are historical. A testnet-only fresh-hub Base Sepolia spoke
rehearsal was added on 2026-12-15 (see below). Everything in the original handoff below was
verified from the host and the browser on 2026-12-13.

## zk dormancy bounty removed (2026-12-17); testnet upgrade executed

The zk dormancy bounty (claim type 8) was removed from the contracts on 2026-12-17 and the testnet
hub was upgraded through governance the same day, so the bounded BTC canary no longer pays.
Script: `scripts/proposeBountyRemovalUpgrade.js` (rehearsed first on an Arbitrum Sepolia fork,
where post-upgrade state matched the live chain); record:
`deployments/upgrade-bounty-removal-20261217.json`.

| Proxy | New implementation |
| --- | --- |
| RewardDistributor `0xebeD…9ec8` | `0x210cE0EFAC1dEb70cECcdA4e72C647DD33C682c1` |
| LegacyClaimRegistry `0x6fa4…303E` | `0xa51F63CDA788c061de2f4F6813D2c2A9f613811B` |
| DormancyRewardController `0x3818…19aB` | `0xf35F8C360D661c0bc570f89529c007f03DC0928b` |

- Proposal `96834585…301522`: propose `0xa3824dfe…12c1`, vote `0x5c1f5303…38c8`, queue
  `0x7e37da00…4a84`, execute `0xe3814b11…c005` (2026-12-18 00:27 UTC).
- Checks after execution: each proxy points at its new implementation and none dispatches a
  retired bounty selector; a direct `submitZkDormancyClaimV2` call reverts;
  `checkMainnetReadiness.js` passes the bounty gate for both implementations (7 open gates remain:
  audit, `SUBMITTER_ADDRESS`, 60 s timelock, vesting delegate, the submitter's
  `DORMANCY_ORACLE_ROLE`/`RELAY_MINTER_ROLE`, `ATTESTATION_SIGNOFF`);
  `verifyDeployedBytecode.js` 9/9; `auditLiveAuthority.js` 0 failures / 3 warnings.
- No account held `SP1_VERIFIER_ROLE` on the distributor, so nothing needed revoking; the readiness
  role scan keeps watching it.
- Off chain on Dedi (2026-12-18 ~00:35 UTC): `chrononode-resurge-checkpoint.timer` stopped and
  disabled (unit files and the last `latest_checkpoint.json` kept; re-enable with
  `systemctl enable --now`). No proving jobs were running. `/opt/resurgence-monitor` now runs the
  current `monitorOperations.js` without the checkpoint-freshness checks (old scripts in
  `scripts.bak-20261218`); it reports HEALTHY. The ingest, API, BaaLS and dormancy-scan units are
  unchanged: the scans watch addresses for the dormancy reward path, not the bounty.
- Still to do: retire the SP1 verifiers (v1 `0x481c…3C6F`, V2 `0x22C9…FD6E`) and the checkpoint
  Safe `0x8F62…192F` from the runbooks. They no longer have a caller on the hub.

## Bitcoin node removed from Dedi (2026-12-18)

Bitcoin Core on Dedi (`bitcoind.service`, "Resurgence/ChronoNode archival") was installed on
2026-12-14 only for the bounty's Bitcoin archive; its only client was the ChronoNode Bitcoin
ingest, and no HashHard pool used it (the pools are scrypt plus their own daemons). Bitcoin is not
a dead coin, so it has no place in dead-coin revival. On 2026-12-18 ~02:20 UTC:

- Stopped and disabled `bitcoind`, `chrononode-resurge-bitcoin`, `chrononode-resurge-api`
  (chrono.resurge.cc), `chrononode-resurge-dormancy-scan@bitcoin.timer` and
  `bitcoin-sync-monitor.timer` (the checkpoint timer was already off).
- Deleted `/var/lib/bitcoin` (853 GB; root disk 1.4 TB → 533 GB used). Getting it back means a
  multi-day resync.
- Unchanged: every HashHard/LuckyLode/Pearlite pool unit, the Dogecoin node (HashHard merged
  mining) and `chrononode-resurge-dogecoin` with its scan, BaaLS, the operations monitor.
- Left in place (small): the ChronoNode Bitcoin index (`/var/lib/chrononode-resurge/data/bitcoin`,
  4.7 GB), `/opt/bitcoin*` binaries and the unit files. ChronoNode itself stays. `chrono.resurge.cc`
  now serves a temporary ChronoNode landing page (`ops/chrono-parked/`; Caddy file backup
  `/etc/caddy/sites/resurge.cc.caddy.bak-20261218`); restore a `reverse_proxy` when a new chain's
  API runs.
- Testnet side effects: the hub's Bitcoin claim policy stays configured but nothing feeds it, and
  the resurge.cc claim wizard still offers Bitcoin.

The sections below about the zk canary, SP1 rebuild, checkpoint Safe and two-indexer evidence
are a record of the old path.

## Endpoints

| What | Where |
| --- | --- |
| Frontend | https://resurge.cc |
| Subgraph | https://subgraph.resurge.cc/subgraphs/name/resurgence-protocol |
| BaaLS API | https://baals.resurge.cc |
| ChronoNode | https://chrono.resurge.cc — temporary landing page since 2026-12-18 (source `ops/chrono-parked/`, served by Caddy from `/var/www/chrono-parked`). The Bitcoin-only API was retired with the Bitcoin node; ChronoNode stays for dead-coin revival |
| RPC used by the frontend | `https://arbitrum-sepolia-rpc.publicnode.com` (`NEXT_PUBLIC_ARBITRUM_SEPOLIA_RPC_URL`) |
| Graph Node | `graphprotocol/graph-node:v0.35.0` on `hashhard-dedi`, host network, `127.0.0.1:8000` |
| Indexed database | host PostgreSQL `graphnew` (locale `C`) |

## Contracts

| Contract | Address |
| --- | --- |
| ResurgeToken | `0x235dc81977E6293e0F4a5A57E7f52bE064c9397c` |
| ResurgeVesting (premint, timelock-owned) | `0xC72576ba6f4B3032B9D5ed613026dDBd4781f291` |
| ResurgenceTimelockController | `0xe404D4A415b956804383b0252C56C4aC8Fd7792B` |
| RewardDistributor | `0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8` |
| StakingPoolManager | `0x94016FA59457705fEBeEDf2D2872d6ea14216417` |
| ResurgeStakingPool | `0xe0bD7c128E875fdE3B6c72C1cdC8f194feeF6018` |
| ResurgenceGovernance (2/50 blocks) | `0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3` |
| NonEvmStakingPool (implementation) | `0x2A6368Df4Aca2847c91E54213f2491A4CAdE3c9c` |
| NonEvmStakingPool (proxy) | `0x82EC59470C18b2293A6F6Ea4A296626Cd07435EC` |
| LegacyClaimRegistry | `0x6fa40E3c126cF2D4d10a4ce46c9093378539303E` |
| DormancyRewardController | `0x381866a63B43918B968ddF2F659abbe9c72919aB` |
| SP1DormancyVerifier (v1, retired; bounty removed 2026-12-17) | `0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F` |
| SP1DormancyVerifierV2 (retired once the bounty-removal upgrade runs) | `0x22C9ba523096F232ed5bC7130B240f461F90FD6E` |
| DEADTEST demo token | `0x4567E150eb6dE906Fd3e33850f9f6CcB8e5b0666` |
| DEADTEST staking pool | `0xc3FD7768A43cE0d28E018534Dc0B705D7F172314` |
| BaaLS EVM submitter (rotated) | `0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc` |

The original deployer EOA `0x42060A5Fc138ee019BC3F777B51c6490A1b881f0` is **retired**. It holds
no privileged role, **0 RESURGE**, **0 votes**, and only `0.00000042` ETH dust. Its bootstrap
premint was moved to a fresh signer, `0x37eA10EE5fAd3b0C5862faDEb3Db888df015b911`. On
2026-12-14 that 990,000 RESURGE was moved into the timelock-owned `ResurgeVesting` contract
`0xC72576ba6f4B3032B9D5ed613026dDBd4781f291`, which holds the tokens and votes today (the
bootstrap signer retains the vesting delegation on the testnet rehearsal; see `docs/role-check.md`). The test wallet
`0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E` holds 12,500 RESURGE (10,000 premint + 2,500 claim
rewards) and 10,000 DEADTEST. The test wallet must delegate to itself before it has voting power.

The bootstrap rotation was executed on 2026-12-13:

| Action | Tx |
| --- | --- |
| Transfer 990,000 RESURGE to the new signer | `0x1b2a71fcc7ed42a550eca050548c3c598506e5e2e467932ea67a33864d3cacea` |
| Sweep 0.032080496581373268 ETH | `0xc9777a654f49513006261c3f313cb463bcf490cbbf834b47cf318d49366a954c` |
| Delegate the new signer to itself | `0xf103fa07d8077c76e9673f310a708180b5909d186a6aa7f6619c136fbbcb5fd8` |

`.env` now contains only the new signer key and is mode `0600`. The old key must not be reused.

### All-chain sweep of the retired deployer

The old deployer still held funds on the v4 spokes and other testnets. They were swept on
2026-12-13 to the new signer (Ethereum Sepolia native went to the test wallet because that
chain's public RPC rejected value to the new signer):

| Chain | Before | After |
| --- | --- | --- |
| Arbitrum Sepolia | 1,044,092 old RESURGE, 990,000 DEADTEST, 50 LINK, 0.001 ETH gas | 0 native, 0 tokens |
| Polygon Amoy | 97.404 MATIC, 1,400 DEADTEST, 27 LINK | 0 |
| Base Sepolia | 0.003537 ETH, 42 LINK | 0.000000374 ETH dust, 0 tokens |
| Ethereum Sepolia | 1.251218 ETH, 25 LINK | 0.000004 ETH dust, 0 tokens (native to test wallet) |
| BSC Testnet | 25 LINK, 0 tBNB | **0** (after 0.002 tBNB gas) |
| Optimism Sepolia / Avalanche Fuji | 0 | 0 |

Sweep evidence:

| Chain | Txs |
| --- | --- |
| Arbitrum Sepolia | old RESURGE `0xfe937c21…5e09`, DEADTEST `0x16f21dfb…f91b`, LINK `0x5f74b406…a33d`, native `0x9cbf1280…9c7b` |
| Polygon Amoy | DEADTEST active `0x083a5f48…0e4b`, legacy `0x9bc9a4fe…98ae`, LINK `0x41acdb0d…88e6`, native `0x5b953050…8a47` |
| Base Sepolia | LINK `0x0086a74e…5e45`, native `0x91fecc32…751f` |
| Ethereum Sepolia | LINK `0x98841236…fcf8`, native `0x048d8a9a…e7ce` |

The recovered key was used only for this sweep and then deleted. The final 25 LINK on BSC
Testnet was moved after funding the old address with 0.002 tBNB: LINK tx
`0xf23566e3d46ac23e345bebdeef7bd892eb0818b4315dc4e73e7634889379a7fb`, leftover tBNB sweep
`0x79ef2fee69832b5157b91a156d069794118afac0dc2cf0e98d756f2b65b9952f`. The old address is now
0 tBNB and 0 LINK on BSC.

## Governance state at handoff

- LACE wiring proposal executed: controller authorized, real SP1 verifier set, verifier owner
  is the timelock, timelock delay shortened from 1 hour to **60 seconds**.
- DEADTEST pool proposal executed; the test wallet approved and staked 100 DEADTEST, and the pool now reports 100 staked / 1 staker in the UI and subgraph.
- `npm run audit:live`: **0 failures, 3 warnings** (manager has no `RATE_SETTER_ROLE` getter;
  historical legacy timelock canceller; testnet premint). The earlier "no CCIP receiver"
  warning cleared when the testnet-only `CrossChainReceiver` was deployed on 2026-12-15 and its
  deployer roles renounced; `auditLiveAuthority.js` now verifies the timelock holds all three
  receiver roles.
- Strict `checkRoles.js`: no unexpected EOA role holders.
- BaaLS EVM submitter `0x01DD…B6Bc` holds `DORMANCY_ORACLE_ROLE` on the registry and `RELAY_MINTER_ROLE` on the distributor (both via governance, 2026-12-13). The previous key `0x2016…a447` was exposed in a public test vector; its roles were renounced on the old hub and its balance swept.

## Claim pipeline canary

Two claims were exercised end to end. The first used a synthetic ChronoNode-signed Bitcoin
dormancy proof; the second used a proof signed with the real ChronoNode operator key
(`1fa9a764…c748`). Both were POSTed to `http://127.0.0.1:18080/api/v1/oracle/attest`; BaaLS
counter-signed and its EVMSubmitter wrote the claim to `LegacyClaimRegistry`.

| Claim | EVM tx | Gas | Claim ID | Result |
| --- | --- | --- | --- | --- |
| 1 — synthetic proof | `0xa845a8805ee99eec97a30f608452cfa97a08ef05d80ba00c2e8bd1c467a0862e` | 573,850 | `0x6981156f512e43943ca0c673bfe2120b0817c1cd3464596cdf5fa6226de8a10c` | 400 RESURGE |
| 2 — operator-key proof | `0x0acfe8da3b1a8207eb3eb2cafc8df9093c534c2e578b433b5e746b03eea0da84` | 488,350 | `0xfb0bb23a57823ea9399cc9c02b088e2b6c6247e1e46c8ede2a9529c1842bf73d` | 400 RESURGE |

Final state after both claims:

- Test wallet: **10,800 RESURGE** (10,000 premint + 800 rewards)
- `RewardDistributor.totalResurgeMinted()`: **800**
- Controller epoch 0 global minted: **800**, wallet minted: **800**

The first attempt reverted at a 500,000 gas limit (used 486,532); raising the
submitter's claim limit to 1,500,000 fixed it (successful claims used 573,850 and 488,350).

## Live ChronoNode ingest (BTC/DOGE)

The dedicated host now runs Resurgence-specific ingest instead of sharing the luckylode
service:

| Service | Chain | Source | Data |
| --- | --- | --- | --- |
| `chrononode-resurge-bitcoin` | bitcoin | `bitcoin-light` (mempool.space primary, blockstream.info fallback) | `/var/lib/chrononode-resurge/data/bitcoin` |
| `chrononode-resurge-dogecoin` | dogecoin | local `dogecoind` JSON-RPC (`127.0.0.1:22555`) | `/var/lib/chrononode-resurge/data/dogecoin` |

Both follow from a recent height (BTC `980044`, DOGE `6497200`) and record watched-address
activity. The dedicated operator key is `6a7b53e2…40d6` and is stored `0600`. The dormancy
thresholds are **262,800 BTC blocks (~5 years)** and **2,628,000 DOGE blocks (~5 years at 1-minute blocks)**; the
old 26,280 value was ~6 months, and the old `bitcoin-light` config key never matched the scanner's
`bitcoin` chain id (fixed in ChronoNode `40fb68d`).

The watch list is bound to the test wallet:

| Chain | Address | Last activity | Status at scan |
| --- | --- | --- | --- |
| bitcoin | `1Enjoy1C4bYBr3tN4sMKxvvJDqG8NkdR4Z` | 507,152 (~9 years) | dormant |
| bitcoin | `1QLbz7JHiBTspS962RLKV8GndWFwi5j6Qr` | 943,293 | active |
| bitcoin | `1FeexV6bAHb8ybZjqQMjJrcCrHGW9sb6uF` | 975,397 | active |
| dogecoin | `DDogepartyxxxxxxxxxxxxxxxxxxw1dfzr` | 6,497,087 | active |

A tip-started archive cannot see old activity, so a one-off watcher backfill (helper script is not
checked into this repo) inserted each address's newest provider transaction into the local
`address_activity` index (idempotent; it never moves an address backwards). The live Bitcoin scan at height 980,054 reported **1 dormant,
2 active**, and submitted the dormant proof to BaaLS:

- Proof: claim type 5 (`PublicRpcEvidenceProof`), confidence 2, dormant since 507,152, threshold 262,800
- Claim ID: `0x14fb270281a67e5b4f85f2d56e875089b912970137f8554b29514d4f8a75fd90`
- BaaLS EVM tx: `0x7365f28dbf21bfbead81ae810fc6f12f7c88205a37aebc29c896e49dbe15ac66` (status 1, 505,750 gas)
- `ClaimMinted`: **1,200 RESURGE** to `0x9922…EB1E`
- Test wallet: **10,800 → 12,000 RESURGE**; distributor minted: **800 → 2,000**; controller epoch: **2,000**

The first live attempt exposed two integration bugs. ChronoNode did not send `claim_type`, so BaaLS
defaulted to `ERC20Stake` (0) and computed 2,000 RESURGE against the then-400 policy; the registry
quarantined claim `0xab99…aa77` (tx `0x49da…e986`). Governance then rejected that claim and raised
the bitcoin/dogecoin cap to 2,000/epoch 10,000 (`0x7e8e…b8a2`). ChronoNode now sends
`claim_type=5` for RPC evidence and `8` for zk proofs. BaaLS also now resets its in-memory
submission state when a new proof replaces an address's old attestation (`is_replaced_by`), so a
re-attestation no longer needs a daemon restart.

The subgraph at block 337,491,972 reports the live claim as `Minted` (type 5, 1,200) and the old
type-0 claim as `Rejected` with `Quarantined` → `Rejected` events; the two earlier canaries are also
`Minted` at 400 each.

## SP1 rebuild

> History: the SP1 program is no longer used by Resurgence since the bounty was removed on
> 2026-12-17.

The guest was rebuilt from ChronoNode `fix/sp1-public-values-recipient` (merged PR #4):

```text
program_id = 0x003d5af2e972bdb7e28d92c17c1d1b45247b780c864de97a7074696605e91532
elf_sha256 = 6b565669876c189135107eb147702fc9166574cd8dcd29f5803a725f7e21a3b6
```

Rust `public_values` tests (including the shared keccak `0xac0bd8…68ca00`
golden vector) and Resurgence's `test/ZkPublicValuesVector.test.js` both pass.
The governance proposal executed (`0x81ad5dd6…f54a`); the fresh verifier now reports
`dormancyProgramId = 0x003d5af2…1532`, owner `0xe404…792B`, and authorised callers for both the
controller and distributor. `minThresholdBlocks(bitcoin)` was still 0 at that point; the later zk canary set it to 10 (see below).

## Verification commands

```bash
# Expected-holder audit (read-only, exits 1 on drift)
RPC_URL=https://sepolia-rollup.arbitrum.io/rpc node scripts/auditLiveAuthority.js

# Strict role scan against the fresh manifest
ROLE_CHECK_SKIP_LOGS=1 ROLE_CHECK_STRICT=1 npx hardhat run scripts/checkRoles.js --network arbitrumSepolia

# Deployed code matches this build (immutables masked; 10/10 active contracts on 2026-12-14)
RPC_URL=https://sepolia-rollup.arbitrum.io/rpc node scripts/verifyDeployedBytecode.js

# Subgraph head
curl -s https://subgraph.resurge.cc/subgraphs/name/resurgence-protocol \
  -H 'content-type: application/json' -d '{"query":"{ _meta { block { number } hasIndexingErrors } }"}'

# Hybrid PQ TLS (Caddy 2.11.9)
echo | openssl s_client -connect resurge.cc:443 -servername resurge.cc \
  -groups X25519MLKEM768 -tls1_3 2>&1 | grep -i 'Negotiated TLS1.3 group'
```

## ZK canary status

> History: the zk dormancy bounty was removed from the code on 2026-12-17 (see the top of this
> file).

> Historical log from v1 / pre-rollout. For the current live v2 testnet canary and its evidence,
> see **zk v2 rollout + launch tokenomics (2026-12-14)** below.

The v2 plan (2026-12-14) decides the claim model is a **dormancy bounty**: the first valid claim
wins, there is no source-key ownership proof, the reward is the fixed RESURGE bounty, and the
claimant never receives the dormant wallet or its assets. The UI/terms must label it
“Dormancy bounty — first valid claim wins”; see [`zk-plan-v2.md`](zk-plan-v2.md) §1.1.

The zk policy is armed for a **testnet canary**, not production: governance tx
`0xe87aabddf15a5baa9e154ff7b87d81d414facf2bf13fb9c1d3b10faee2bdfcfb` set
`minThresholdBlocks(bitcoin)=10`, `zkRewardPerClaim(bitcoin)=500`, and `zkProofEnabled=true`.

The first real proof attempt got through input loading and SP1 setup but failed with:

```text
called `Result::unwrap()` on an `Err` value: must be a 32-bit elf
```

The vendored `sp1-elf/chrononode-zkvm-program` is **RISC-V 64-bit**
(`file` says `ELF 64-bit LSB executable, UCB RISC-V`), while SP1 3.4 expects the
32-bit `riscv32im-succinct-zkvm-elf`. The current program ID on the verifier was derived from
that 64-bit ELF, so it must be rebuilt with the matching SP1 3.4 toolchain and the verifier
program ID updated again before a proof can verify.

ChronoNode now emits `proof.bytes()` (the on-chain Groth16 encoding) in `zk_proof` and keeps the
bincode struct in `zk_proof_bincode` for its off-chain verifier. The prover also still fetches
every block in the dormancy window, so a five-year proof needs a sparse design before the
threshold can be raised from the 10-block canary.

### 32-bit rebuild (2026-12-13) — do not put this program ID on chain yet

ChronoNode's guest was rebuilt with the pinned `ghcr.io/succinctlabs/sp1:v3.4.0` image (32-bit
`riscv32im`, reproducible across two clean builds):

```text
program_id = 0x000820d4668c0872145b65c9c45c3aa4979a1c28b51dc758dda7b07735ca63d3
elf_sha256 = b7f7c731dbceab4a3cf3cd55f12f39cb7ed180bf02771dfff9103c89f308ba65
```

Executing it on the golden vector commits exactly the 288 bytes `expectedPublicValues` builds
(keccak `0xac0bd8…68ca00`). The earlier program ID `0x003d5af2…1532` matched no valid ELF.

**The verifier must not be switched to this ID yet.** The guest proves only arithmetic over data the
prover supplies. With an empty `blocks` list it skips every chain check, and even with blocks it
never checks proof-of-work or ties any block hash to a trusted header. The golden-vector run
proves 50,000 blocks of dormancy with no blocks at all. `LegacyClaimRegistry`'s zk entry point
needs no role, so once the verifier carries this ID, anyone could mint `zkRewardPerClaim` for
made-up addresses (limited only by epoch caps). Today the stale ID means no proof verifies. Leave it
as is, or set `zkProofEnabled=false`, until the guest anchors to real chain data.

**zk claims are now off (2026-12-13).** `scripts/proposeZkDisable.js` re-set the bitcoin policy with
only `zkProofEnabled` changed (proposal `75130416…9420`; queue tx
`0x43586fca2ca3eb6370fbaac0fe67bc608ae407a15ec5019521a9191cab885ca1`, execute tx
`0xca9ab0cc12d7c56870cf2c770286c71433ab1bf7f7ab3f85d9fb16a1509040e4`). Both bitcoin and dogecoin now
read `zk=false`; caps and the attested claim types are unchanged. For example: require
a non-empty window, check header proof-of-work, and commit the tip block hash so the contract can
compare it with an oracle-attested checkpoint.

### zk v2 implementation landed (2026-12-14)

The Solidity and off-chain halves landed in the tree first; the live rollout follows in the next
section (this subsection is the pre-rollout implementation record).

- **Contracts:** `SP1DormancyVerifierV2.sol` (EIP-712 checkpoint, EOA/EIP-1271 signer,
  `maxCheckpointAge` 5m–1h, `nonceLag`, coverage/freshness, `proofHashV2` replay guard),
  `LegacyClaimRegistry.submitZkDormancyClaimV2` + `zkProofVersion` gating (0 off / 1 v1 / 2 v2),
  and `DormancyRewardController.verifyZkProofV2`. 29 verifier tests + 9 wiring tests; 628 Hardhat
  and 69 Foundry pass; `checkUpgrades` and `checkAuditRefs` green.
- **Guest:** `chrononode-dormancy-v2` is a separate 32-bit RISC-V ELF,
  `program_id=0x003a5fbe608a3e35ca84ac4fe9a96043e3bc7e85e98d172ac9e86bc237f986d6`,
  `sha256=88255a49…3bfb7e`. Executing the real ELF commits the v2 public-values blob (416 bytes
  for the canary wallet) in 4,908,121 cycles, byte-identical to the host encoder.
- **BaaLS:** canonical keccak `sourceAddressHash`, threshold-inclusive v1 hash, v2 `proofHashV2`,
  on-chain `zkRewardPerClaim` read, exact `submitZkDormancyClaimV2` calldata (matches
  `test/vectors/zk-v2-calldata.json`), and `src/checkpoint.rs` signing/recovering the EIP-712
  checkpoint with the separate signer key.

The remaining steps (BaaLS submitter loop, V2 deployment + timelock ownership, registry/controller
upgrade + `zkProofVersion(bitcoin)=2`, canary policy and a real `ClaimMinted`) are recorded in the
rollout section below. Do not set 262,800 (or DOGE) until the challenge/independent-indexer and
audit gates in [`zk-plan-v2.md`](zk-plan-v2.md) §6.4/§10 pass.

### Round-1 contract upgrade (2026-12-14)

The six UUPS proxies were upgraded through governance in one batch: proposal
`17095967061137542159331817876113594162262289741312941885039435154334482495082`, propose tx
`0x8d313fc8465505e85c70709712bb1982b8542d76b42e48d4178cf35b8bced117`, vote tx
`0xe32ecb38f182135105d851d137f18718a5bb48b8284f947171c536961b5e1dce`, queue tx
`0x14b40928bab1de672f36e3adf3ba712c1afb10219e192f8594e07f50ac2d79f3`, execute tx
`0xef7e6825f2fb736c71eb1d44051555e3808856acb6db2a1eedde985caaea0333`.

| Proxy | New implementation |
|---|---|
| ResurgeStakingPool | `0xe09Ef7eFC0deCb47d49fe13452f563ab8cAD3085` |
| DeadCoinStakingPool (DEADTEST) | `0xf7285Bd83Fe06f28F0F1104cE9f62658eb5C1790` |
| StakingPoolManager | `0x32e34Bf819053e799B11c44af6B31E224aCa908E` |
| LegacyClaimRegistry | `0x8c2A1678c8C5EB32700A9BcaACaE39acEE4C442A` |
| DormancyRewardController | `0x299C4cfF0925351DA475Bbb30D5eF280B6738be9` |
| RewardDistributor | `0xE35Edd98Ad5b16C0adBd61A4aEa7A6B031172662` |

The batch blends the staking lock on top-up, settles boosts at the old multiplier before a boost
change, adds `totalAccrued`/`totalClaimed`/`outstandingRewards()` to the dead-coin pool and makes
retirement require zero outstanding rewards, moves the one-claim-per-wallet marker into the
controller and distributor, removes the unreachable `markClaimQuarantined`, and deprecates
`minHistoricalBalance` in place for storage safety. Post-upgrade reads: dead-coin totals `0/0`,
outstanding `0`, both wallet markers `false`, `zkRewardPerClaim(bitcoin)=500`,
`minThresholdBlocks(bitcoin)=10`, and the bitcoin policy still `zkProofEnabled=false` at that point
(before the v2 rollout below).

The live `SP1DormancyVerifier` remains the old non-upgradeable deployment; its wallet marker is
unused by the upgraded consumers. Its deployed bytecode predates the round-1 source change that
removed `isWalletClaimed` (4,236 bytes on chain vs 3,801 in the current artifact), so it is
excluded from the active `verifyDeployedBytecode` run and unreachable under `zkProofVersion=2`
(see [`audit-scope.md`](audit-scope.md) §9.1). The V2 verifier deployment and
registry/controller upgrade are recorded in the rollout section below.

### zk v2 rollout + launch tokenomics (2026-12-14)

**V2 verifier deployed** (testnet-only, non-upgradeable, timelock-owned):

| Item | Value |
|---|---|
| `SP1DormancyVerifierV2` | `0x22C9ba523096F232ed5bC7130B240f461F90FD6E` |
| deployment tx | `0x3f274ad38968ce78cc6064b1d4ddfa1da2d39dcce383205b9518e951185a6ee5` |
| `sp1Verifier` | `0xE780809121774D06aD9B0EEeC620fF4B3913Ced1` (canonical SP1 v3.0.0 Groth16) |
| SP1 verifier fix | proposal `93801415…584314`; execute tx `0x1ec6cf05…449472` (2026-12-14) |
| `dormancyProgramIdV2` | `0x003a5fbe608a3e35ca84ac4fe9a96043e3bc7e85e98d172ac9e86bc237f986d6` |
| EIP-712 checkpoint signer (2-of-3 Safe, replaced EOA) | `0x8F62d657bcE256aC5d383e226118F77cA9E4192F` |
| authorized controller | `0x381866a63B43918B968ddF2F659abbe9c72919aB` |
| bitcoin `minThresholdBlocks` / `maxCheckpointAge` / `nonceLag` | `10` / `3600 s` / `3` |
| ownership | timelock `0xe404D4A415b956804383b0252C56C4aC8Fd7792B` (pending handoff then governance accepted) |
| record | `deployments/zk-verifier-v2-1797267213989.json` |

The checkpoint signer was initially a separate testnet EOA
(`0x953d9Bbb499b1c63e8582c54fdF43286fB96D216`) with its key in root-owned `/etc/baals/evm.env`;
on 2026-12-14 governance rotated `checkpointSigner` to the testnet 2-of-3 EIP-1271 Safe
`0x8F62d657bcE256aC5d383e226118F77cA9E4192F` (see “EIP-1271 Safe checkpoint rehearsal” below).
The Safe mode config (`BAALS_CHECKPOINT_SAFE_ADDRESS` + `BAALS_CHECKPOINT_SAFE_OWNER_KEYS`,
keys from root-only `/etc/baals/checkpoint-safe-owners.json`) is in `/etc/baals/evm.env` mode
0600; `BAALS_CHECKPOINT_PRIVATE_KEY` was removed and backed up in
`/etc/baals/evm.env.pre-safe`. Checkpoint signer keys remain distinct from the rotated submitter
key `0x01DD…B6Bc`.

**SP1 verifier repair (2026-12-14).** The first V2 deployment inherited
`sp1Verifier=0x3e7f60a7…4802` from the retired v1 verifier. That address has no code on
Arbitrum Sepolia, so the first real proof relay reverted with “call to non-contract address”
(tx `0xd020b9c4…6283`, status 0, gas 426,425) before any verification. A timelock governance
proposal (`93801415…584314`) replaced it with the canonical SP1 v3.0.0 Groth16 verifier
`0xE780809121774D06aD9B0EEeC620fF4B3913Ced1`:
propose `0x2a446c11…e325`, vote `0x976ec679…8ef3`, queue `0xd77fd5d5…12db`, execute
`0x1ec6cf05…9472` (block 337,714,299). `deployZkVerifierV2.js` now defaults to this address and
fails closed if the verifier has no code; `checkMainnetReadiness.js` also checks it.

**Governance rollout batch** (proposal
`43133173121914182447838213150523793047838279427936675825598969459212759684861`):

| Step | Tx |
|---|---|
| propose | `0x5e523c7d10863603bd070b5122fa339575c4095255ae7274288a3914010e6d85` |
| vote | `0x66e3585b05115ab15cd274c1fc80e9e15c5ddcdf83b1be94457ea6216d3215e1` |
| queue | `0x64bee99424651de65c9deb28a9d005ce467abfa414e6da47686d0b1bdc31471c` |
| execute | `0x31de6c993da2aebc8f182b4346f1e7e50bfca6b6f8173f5d79e350d3b16b0d57` |

Executed batch results (read back on-chain):

- `LegacyClaimRegistry` implementation `0xd7cfc0269266D1F02DE6361f986946a2186b203B`
- `DormancyRewardController` implementation `0xEAb2eFEdF0496Cab21B6875975BE704569cF9439`
- `RewardDistributor.sp1DormancyVerifier` → V2 verifier `0x22C9…FD6E`
- `zkProofVersion(bitcoin)=2`, `zkRewardPerClaim(bitcoin)=500 RESURGE`
- V2 verifier owner → timelock, `pendingOwner=0`
- `zkProofEnabled(bitcoin)` remained `false` until the separate canary proposal

**zk v2 canary policy** (proposal
`22424999592791447823359821696309221319744364201574754794616372928380277489868`):

| Step | Tx |
|---|---|
| propose | `0x8e329defef124c83355bce77cea1adb925161d5841082e7e6d669ca0184c8e1f` |
| vote | `0x3039e2c338729c44669a88c149f021c1b994a810aaa3a451904fa0dc3694939f` |
| queue | `0xae8958094ad883804dfb4296045369dc14f0773d33dc3d8ff350c8ebdac5230c` |
| execute | `0xbc793507b9722a51a272377c60b3428f0026744fe11413f5b3fdb3a10f36d52e` |

Readbacks: `zkProofEnabled(bitcoin)=true`, `minDormancySeconds(bitcoin)=0`,
`maxRewardPerClaim=2000`, `maxRewardPerEpoch=10000`, `zkProofVersion(bitcoin)=2`,
`zkRewardPerClaim(bitcoin)=500`. DOGE remains off (`zkProofEnabled=false`,
`zkProofVersion=0`). This is explicitly a 10-block testnet canary.

**Launch tokenomics governance** (proposal
`49739925824169531087996346754454736377427734227505446017058234750439996214156`):

| Step | Tx |
|---|---|
| propose | `0xcde9686fe7d5d26630487dd9ce961b2ce37f30f90395b0c074cda86d4f64abaa` |
| vote | `0xbf2fe0078058f175d6e5b0cc3dd634caba7642013607f02aae0fcdedae99625b` |
| queue | `0x760719450cbfadb3be39697def51a530ceb338f389915b5a040296c8dc09fc73` |
| execute | `0xc46c33c7cb6b1fd34708e009feccaa5bfa66a9be58b78d7806ec2e2ff45ee6b5` |

Readbacks: `maxBoostBps=10000` (1x launch cap) and `rewardRatePerSecond=250000000000000000`
(0.25 RESURGE/s bootstrap rate). The 3x reserve remains an explicit future budget vote.

**Real v2 proof + ClaimMinted (2026-12-14).** After the SP1 verifier repair, the non-mock proof
was relayed with a fresh BaaLS checkpoint (same tip/root) from the rotated BaaLS submitter EOA
`0x01DD…B6Bc` via `scripts/submitZkV2Claim.js`, and it succeeded:

| Item | Evidence |
|---|---|
| proof wallet / recipient | `112xYUtf1FjQPCdNds5BXVJjcuEMeU5CKW` → `0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E` |
| proof window | `last_activity=first_seen=980044`, `current=980056`, `threshold=10` |
| proof/checkpoint | v2 ELF `0x003a5fbe…f986d6`; proof used checkpoint tip 980056 / nonce 4 (EOA signer `0x953d…D216` at proof time; later rotated to Safe; live nonce 5 is Safe-signed) |
| proof hashes | `sourceAddressHash=0x7536f252…a1ff`, `proofHashV2=0x4ed8302d…d3ec` |
| prover | real SP1 Groth16, 4,908,121 cycles, public values 416 bytes, 256 siblings |
| claim tx | `0x21fdcd401dad8dc0422f115c49f07d0ac174aeefb8933a939eac86d1edfbc19f` |
| claim block / gas / status | `337,714,391` / `904,400` / `1` |
| `ClaimMinted` | `claimId=0x186c9b440158a51a546716464f032a739375b0ccddf82f9a49a203aab33eab58`, `to=0x9922…EB1E`, `amount=500 RESURGE` |
| live readbacks (at claim time) | `totalSupply=1,002,500`; test wallet `12,500 RESURGE`; distributor minted `2,500`; V2 `latestNonce(bitcoin)=4`; `verifiedProofsV2(proofHash)=true`; `isWalletClaimed(bitcoin,112x…)=true` (later 2026-12-15 cross-chain E2E mints take this to `1,002,916` / `2,916`) |

BaaLS stored and counter-signed the proof; its automatic first relay (`0xd020…6283`) failed
before the verifier repair, so the successful relay above used the same rotated BaaLS submitter
key through the permissionless entrypoint with a fresh checkpoint. The claim is version-2,
first-valid-claim-wins, and does not move or custody the dormant BTC; the test wallet balance
rose from 12,000 to 12,500 RESURGE.

### EIP-1271 Safe checkpoint rehearsal (testnet, 2026-12-14)

- **Safe:** canonical Safe v1.4.1 2-of-3 at
  `0x8F62d657bcE256aC5d383e226118F77cA9E4192F`, deployed via SafeProxyFactory
  `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67` (singleton
  `0x41675C099F32341bf84BFc5382aF534df5C7461a`, compatibility fallback handler
  `0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99`) in tx
  `0xc08bab0762baba35d38e2f723fec54ae4370b3e5f256371f318f59122c28e439` (block `337736296`).
  Owners: `0xe3a0cB73B0cE0E3C6ce9024113E27DAf79868850`,
  `0xfabF3b0eD9Fd87718f34dE9043de7B6b118353b3`, `0xeD9CD5781d8cf742503c9FEe3bc147775b0eD429`
  (fresh testnet-only keys; not production owners). Record:
  `deployments/checkpoint-safe-421614.json`; deploy script: `scripts/deployCheckpointSafe.js`.
- **BaaLS/ChronoNode code:** BaaLS `bec02ce` adds Safe EIP-1271 mode (computes the Safe
  `SafeMessage(bytes)` wrapper hash, signs with >=2 configured owner keys, sorts signatures by
  owner address, returns a 130-byte Safe blob with `signer`=Safe address); `c340849` adds
  read-only `GET /api/v1/oracle/checkpoint/latest/{chain}`. Deployed `baalsd` sha256
  `f0e3df6dfdfa40164d22db765e36b8fa4ebed1574c22ba146199080fa57277f5` (later superseded on
  2026-12-15 by `d431f51`, sha256 `25521a4c36b27bbbf344b9342367532cd12b5769a9379f35636bb998cc894e76`,
  which raised the relay `mintForRelay` gas limit and enabled the relay watcher). ChronoNode `81159db`
  accepts variable-length EIP-1271 checkpoint signatures (no longer hard-coded to 65 bytes);
  rebuilt release binary installed on Dedi.
- **Pre-wire verification:** a temporary BaaLS instance in Safe mode produced a 130-byte
  signature for digest `0x881834e7…8c2a`, and an on-chain RPC `Safe.isValidSignature` check on
  the deployed Safe returned the EIP-1271 magic `0x1626ba7e` (`verifyCheckpointSignature` in
  `scripts/lib/indexerEvidence.js` reported `type=eip1271`, `ok=true`).
- **Governance rotation:** proposal
  `100658303175210902102608310018277491731358419590030355726065785381992982627504` — propose tx
  `0x9bcea0d9c231c942b7e35fa789f3137a40b2df660e227ab68685097590fc26c6`, vote tx
  `0xed6ec25afc22601aad3cccc8f49509d4f71ee1110bb293981ae6cfdc7c529367`, queue tx
  `0x46da5a2acfd76f0297ff2551573a4b7071989ded84d57a4e63beea92261b9789`, execute tx
  `0x8d710556ab43faf11b465be95bf4b533f59cdd86892aa447677570704f468dfa` (script
  `scripts/proposeCheckpointSigner.js`). On-chain `checkpointSigner()` is now the Safe.
- **Live post-wire check:** after updating `/etc/baals/evm.env` to Safe mode and restarting
  `baalsd`, `POST /api/v1/oracle/checkpoint` returned nonce 5 with `signer`=Safe and a 130-byte
  signature over digest `0x45f5336e7f50919c7b92a6a4de9d70590795a6cc45044868b4723c3c29172844`
  (tip 980056, coverage 980044..980056, root
  `0x00231e32…44d91`); RPC verification against the deployed Safe returned EIP-1271 `ok=true`.
  `checkMainnetReadiness.js` now passes the EIP-1271 2-of-3 Safe signer check and still reports
  **NOT READY (8 gate(s) open)** before the two-host evidence is supplied. A follow-up
  `chrononode-cli prove --mock --zkvm sp1v2` on Dedi against the live BaaLS fetched checkpoint
  nonce 6 and attached its 130-byte Safe signature, confirming the ChronoNode EIP-1271 client
  path end-to-end.

### Second-host two-indexer rehearsal (testnet canary, 2026-12-14)

- **Second operator host:** `prlt-vps` (Ubuntu 26.04, 4 vCPU, 7.6 GB RAM, 75 GB NVMe; also runs
  Pearlite services untouched). Record: `deployments/second-indexer-421614.json`.
- **Separate services/keys:** `resurgence-baalsd.service` on loopback `127.0.0.1:18090` with
  its own testnet checkpoint EOA signer `0x788768AAdd6cFB53A6e28d6aB7B57b1dF247Ba9F` (distinct
  from Dedi Safe and submitter), plus ChronoNode `resurgence-chrononode-bitcoin.service` under
  `/home/ubuntu/resurgence-indexer/`. Public Esplora endpoints were used only for this canary
  range (`mempool.space` primary after `mempool.emzy.de`/`blockstream.info` 429 throttling).
- **Independent index result:** after archiving blocks 980044–980056, `chrononode-cli
  index-activity --chain bitcoin --from 980044 --to 980056 --reset` on `prlt-vps` produced
  **47,090 leaves** and root
  `0x00231e32ffca5bc3ded978c1490a8c8864642de5fab3a27ffbd10355df344d91` — identical to Dedi's
  index and tip hash `0x000000000000000000007a26f2a5f15841cc40735dd850756e53628cd81dd307`.
- **Pre-ingest while Dedi awaits local RPC (2026-12-15):** the second host upgraded to ChronoNode
  `6167193` (`cafd2de7…7378`, later `221bd85`/`2b27f39`/`c34d9ba`/`db708fb` for cutover fixes,
  binary `bbb40c08…8a1e`) and independently archived/indexed blocks 980044–980213 over
  public Esplora, producing **772,192 leaves** and root
  `0x35de2a5d…3628c5` with tip hash
  `0x000000000000000000016de332aa7f0fe450ba0d8a43bbf33b31eeec5ea10810` (cross-checked against
  mempool.space). This is a pre-ingest state, not final `INDEXER_EVIDENCE`: both hosts must refresh
  to the same Dedi local-RPC tip after cutover and the 6 h cycle. While Dedi caught up, `prlt-vps`
  advanced independently to `980297` (1,100,242 leaves, root `0x9534bc1a…f5433b5`, tip hash
  `0x00000000000000000000d92696ff4399c5a6cf15f65be42b8d0b2c8158551c3a`); it will be extended to
  the final cycle-end Dedi tip before collecting refreshed evidence.
- **Fresh signed checkpoints:** Dedi BaaLS returned nonce 8 signed by the Safe (130-byte EIP-1271
  blob); `prlt-vps` BaaLS returned nonce 1 signed by its EOA (65-byte), 2 s timestamp skew.
  `scripts/collectIndexerEvidence.js` verified both signatures (Dedi via on-chain Safe
  `isValidSignature`, prlt EOA via ECDSA recovery) and wrote
  `deployments/indexer-evidence-421614.json`; `checkMainnetReadiness.js` with
  `INDEXER_EVIDENCE` now passes the signed two-indexer gate and reports **NOT READY (7 gate(s)
  open)**. After the freshness tightening (below: `maxCheckpointAge` 3600s -> 600s, proposal
  `46282233…016786`, execute tx `0x7238ebb2…bd94e`) it reports **NOT READY (6 gate(s) open)**:
  audit, submitter separation/attested roles, backfill/ELF evidence, timelock delay (60s),
  vesting delegate, attestation signoff.
- **Production caveat:** this is a 13-block canary rehearsal with public Esplora; production
  thresholds still require full-history backfill + independent full-node/provider evidence (or
  an audited challenge window). The 75 GB host cannot hold an unpruned Bitcoin Core node or
  self-hosted Esplora (~1 TB+/multi-TB).

**Service/runtime checks:** BaaLS and ChronoNode release binaries were built on the operator
workstation (Ubuntu 24.04, glibc 2.39) and ran on Dedi (Ubuntu 26.04, glibc 2.43) after deploy:
`baalsd` healthy on `127.0.0.1:18080` and `chrononode-cli index-activity`/`prove` executed there.
Re-verified 2026-12-15 on the upgraded binaries: Dedi and prlt run Ubuntu 26.04 / glibc 2.43;
ChronoNode `af3c704` (`914972fb…d535`, superseding `77bcb1f` `673e51d1…f361`) and BaaLS `33e29f4`
(`bcb3d09a…b920`, superseding `d431f51` `25521a4c…4e76`) require at most `GLIBC_2.39` and are deployed on
Dedi and prlt; both run live and prlt's Pearlite/nginx services remain active. On 2026-12-17 both
hosts moved to BaaLS `e01c900` (`628436e0…37e0`, same `GLIBC_2.39` ceiling; prlt kept
`bin/baalsd.bak-20261217` and `baals/data.bak-20261217`); prlt's ChronoNode was already `af3c704`
(`914972fb…d535`). prlt's `resurgence-chrononode-bitcoin.service` is stopped/disabled; its
archive and index were refreshed from 980350 to 980572 on 2026-12-17 and
`deployments/indexer-evidence-421614.json` now signs that tip (see below). ChronoNode tests pass
with both the default feature set (290 tests) and `--features zkvm` (299 tests, including the SP1
integration suite); fmt, clippy `-D warnings`, `cargo audit` (0 unignored vulnerabilities under 2
configured ignores, 20 warnings), and the release `--features zkvm` build are green. BaaLS tests pass
(176 tests, fmt/clippy green, `cargo audit` 0 vulnerabilities/5 warnings).
The refreshed v2 Bitcoin activity index covers blocks 980044–980056 (47,090 leaves, root
`0x00231e32ffca5bc3ded978c1490a8c8864642de5fab3a27ffbd10355df344d91`) with the Esplora
pagination/prevout fix; the 32-bit v2 ELF on Dedi matches `sha256=88255a49…3bfb7e`. The index
was built with bounded page concurrency and synced to Dedi before proving.

### Local-RPC cutover + clean 6-hour cycle evidence (2026-12-16)

- **Cutover:** preflight returned `CUTOVER PREFLIGHT: READY` with Bitcoin Core synced/unpruned;
  local-RPC configs went live at 2026-12-15 16:33 UTC, archive catch-up completed at 18:56:40 UTC,
  and Dedi followed the live chain from local RPC. The 6 h clean-cycle monitor ran
  `2026-12-15T19:47:51Z..2026-12-16T01:49:53Z`, with all 5-minute checks `code=0` and final
  `CANARY 6H CYCLE CLEAN`.
- **Final evidence:** post-cycle alignment froze both indexers at tip **`980350`**, tip hash
  `0x000000000000000000015f51a7376f946e083300efbcc99d47e291c43e829e26`, root
  `0x77e4039cc5dc03be595d53f3ba1ff23721ed880c6467bc40f767ca83b247b875`, **1,324,195 leaves**,
  coverage `980044..980350`. Fresh checkpoints: Dedi Safe nonce `314` (130-byte EIP-1271) and
  prlt EOA nonce `2` (65-byte), 1 s skew. `scripts/collectIndexerEvidence.js` verified both and
  wrote `deployments/indexer-evidence-421614.json`; `createBackfillEvidence.js` wrote
  `deployments/backfill-evidence-421614.json` with `six_hour_cycle_completed_at=2026-12-16T01:49:53Z`.
- **Refreshed two-indexer evidence (2026-12-17):** prlt-vps was extended from 980350 to tip
  **`980572`** (2,173,296 leaves, tip hash
  `0x00000000000000000001bbb4a4d49d8d3230f4498902af62e152396b9ab46fcf`, root
  `0x066c20ae1084c659addd2e096bc7918e77dadf05b24c778e5844a999cf147bb9`). Dedi Safe nonce `688` and
  prlt EOA nonce `3` agree (73 s skew); `scripts/collectIndexerEvidence.js` re-verified both and
  rewrote `deployments/indexer-evidence-421614.json` (sha256 `1f3a4e4a…4951`). Blocks
  980351..980572 were fetched through a temporary tunnel to Dedi's synced Bitcoin Core RPC after
  public Esplora endpoints throttled; prlt computed the activity root and signed its checkpoint
  independently. Readiness still passes gates 2 and 5 with `BACKFILL_EVIDENCE` at 980350 (the
  clean 6 h cycle record) and reports 7 open gates. `chrono.resurge.cc` now serves the Resurgence
  Bitcoin API (`chrononode-resurge-api.service` on `127.0.0.1:18102`), not the legacy luckylode
  service.
- **Readiness (2026-12-16 snapshot):** with `INDEXER_EVIDENCE`, `BACKFILL_EVIDENCE`, and `SUBMITTER_ADDRESS`, gates 2
  and 5 now pass and `checkMainnetReadiness.js` reports **`NOT READY (5 gate(s) open)`**:
  external audit; timelock >= 2 days; vesting delegate; attested/relay submitter roles still
  granted on this testnet canary; and Option A `ATTESTATION_SIGNOFF` not yet adopted. This is
  canary-only evidence (`--expected-from 980044`); production still requires full history from
  genesis height `0`, an independent unpruned indexer/provider (or audited challenge window),
  production custody/timelock/vesting-delegate, and audit/signoff.
- **Runtime hardening:** ChronoNode `77bcb1f` (`673e51d1…f361`) deployed post-cycle to Dedi/prlt
  with the SQLite WAL/cache/busy-timeout fixes, O(n)-memory proof generation, read-only startup
  registration, and in-memory watch-list matching. Mock v2 proof smoke test passed; Dedi ingest
  resumed live follow at 02:07:46 UTC, and the dormancy-scan timer was re-enabled after the cycle.
  Full recovery/evidence record: `docs/chrononode-local-rpc-cutover.md`.
- **Claim hardening + operator allowlist (2026-12-16):** governance proposal
  `18175956862872883647098514119257298543682847054935721672052851977421031125089` upgraded
  `LegacyClaimRegistry` to impl `0xe0d89334…25c3` and `DormancyRewardController` to impl
  `0x3776D804…a2ac` (txs propose `0xb461a020…a105`, vote `0x76c3d1d2…e992`, queue `0xae006594…10cd`,
  execute `0xf57d7438…83f4`, 2026-12-16T04:07:30Z; manifest
  `deployments/upgrade-claim-hardening-20261216.json`). Adds timelock-only pause/unpause and
  enforces `maxRewardPerClaim` on zk claims. After upgrade: `verifyDeployedBytecode` 10/10,
  `auditLiveAuthority` 0 failures/3 warnings, Hardhat 682 passing/2 pending. BaaLS `33e29f4`
  (`bcb3d09a…b920`) deployed to both hosts with `BAALS_ORACLE_SIGNER_PUBKEYS` pinned to Dedi
  `6a7b53e2…40d6` and prlt `9d976963…65bca`; a live non-allowlisted synthetic proof was rejected
  with HTTP 400. ChronoNode `af3c704` (`914972fb…d535`) deployed to Dedi/prlt with the early
  zkvm CLI gate; subgraph redeployed as `QmfJbWYXvAvUc5QeytQfS1XrDeAkFdTGjZSLRtgVWf54fj` on the
  manager pool-lookup fix and synced to tip with no indexing errors.

### Fresh-hub Base Sepolia spoke + relay/CCIP rehearsal (testnet, 2026-12-15)

The fresh hub was initially deployed hub-only; on 2026-12-15 a **testnet-only** Base Sepolia spoke
and hub CCIP receiver were added for the Phase 13/CCIP rehearsal. Mainnet CCIP/spokes remain off
until a separate audit and relay-limits proposal (`docs/mainnet-readiness.md`).

- **Hub receiver (`CrossChainReceiver`, non-upgradeable):** `0x2f3D13D5d02ac9b865159Ff48836B96865374B43`
  (deploy tx `0xc7417fc9…3b90ee`, block `337773709`, router
  `0x2a9C5afB0d0e4BAb2BCdaE109EC4b0c4Be15a165`, RewardDistributor
  `0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8`, timelock `0xe404D4A4…792B`). The constructor
  gave the timelock all roles; the deployer renounced `EMERGENCY_PAUSER`/`TIMELOCK_ROLE`/
  `DEFAULT_ADMIN_ROLE` (txs `0x57c3b1f6…d2947`, `0x4dd9c202…ef671`, `0xbadf46bd…666f2`).
  `auditLiveAuthority.js` now checks this receiver from
  `deployments/crosschain-hub-421614.json` (0 failures / 3 warnings).
- **Base Sepolia spoke:** `CrossChainSender` `0x13156b2d32C7bBaCccF1fb659B4CD3FDbE111d3B`
  (deploy tx `0x1a532e4f…d600`, block `71870369`); stub RESURGE `0x3B2689A961B6A3dF869b83f401b772Bd3dDe301C`;
  DEADBASE2 `0x85BDF20F1EAE998fD497d66BB5c43D2804034d6a`; `DeadCoinStakingPool` impl
  `0x0A040E5E77Ffeb829627F00c85Ff16d0adB4F758`, pool proxy
  `0xEDA3558a8Bc1524f6e98C23b347CF25ad3Be6B79`; sender funded with 5 LINK
  (tx `0xdc80b29b…e2f813`). Deployer retains the testnet TIMELOCK_ROLE on the spoke sender/pool;
  production governance/audit are separate gates.
- **Governance wiring:** proposal `5728113774866323144144377539540753228968123783049462110576459658398650551571`
  (propose `0xc1eb504e…0e835b4`, vote `0x9c8f44f1…319f43`, queue `0xcacc66bd…f8be55`, execute
  `0xfdd5c561…a2dea5`) authorized the receiver in `RewardDistributor.authorizedBridges`, authorized
  relay sender `(84532, sender)`, set relay limits `1000 / 10000 RESURGE per 86400s`, and set
  `CrossChainReceiver.authorizedSources[10344971235874465080] = abi.encode(sender)`.
- **Dedi BaaLS relay watcher:** `/home/ubuntu/baals/config.toml` backed up as `config.toml.pre-relay`;
  `[relay] enabled=true`, spoke label `base-sepolia-fresh` pointing at the sender, state
  `/var/lib/baals/relay_state.json`. BaaLS `d431f51` raised the relay tx gas limit from 200,000 to
  400,000 after every claim reverted out-of-gas (`mintForRelay` estimates ~228k gas on the live
  distributor); deployed binary sha256 `25521a4c…4e76`, watcher logs `[Relay] Watcher initialized`.
- **Relay E2E:** pool `bridgeClaimRelay()` tx `0x6d0a0b1e…2fac25` (block `71874256`, nonce 0,
  2 RESURGE). BaaLS relay watcher called `mintForRelay` in tx `0xfe443a48…26e80`;
  `processedRelays[relay_key]=true` and the recipient's hub RESURGE balance increased by exactly
  2 RESURGE.
- **CCIP E2E:** pool `bridgeClaim()` tx `0xf442dd28…50aa35` (block `71876326`, 414 RESURGE,
  fee `0.017457362831677468 LINK`), CCIP message ID
  `0xfd15454b10a0f59ab269c7a51af19934986ed4d4576823f5be212e7059157dac`; sender gas limit raised
  from 200,000 to 500,000 (tx `0xfe87921b…a5abf5`) after the receiver `ccipReceive` simulation
  estimated 199,251 gas. Chainlink delivered the message on 2026-12-15
  (`https://ccip.chain.link/msg/0xfd1545…157dac`): hub execution tx
  `0x84f438a7c81baa68b22a53dd7683587268d43103064a3c47ce637ed5f39962fb` (block `337781626`, status
  1, 366,610 gas), `RewardBridged` emitted for 414 RESURGE, `receiver.processedMessages[id]=true`,
  and recipient balance rose exactly 414 RESURGE. Hub `totalResurgeMinted` is now `2,916`
  (2,500 + 2 relay + 414 CCIP), supply `1,002,916`; the deployer signer holds 416 RESURGE
  while the test wallet remains 12,500. Evidence in
  `deployments/base-spoke-e2e-421614.json`.
- **Evidence / scripts:** `deployments/crosschain-hub-421614.json`,
  `deployments/crosschain-base-spoke-421614.json`, `deployments/base-spoke-e2e-421614.json`;
  `scripts/deployFreshHubReceiver.js`, `scripts/deployFreshBaseSpoke.js`,
  `scripts/proposeFreshCrossChainWiring.js`, `scripts/testFreshBaseSpokeE2E.js`. Testnet
  thresholds/DOGE stay unchanged; production `262,800`/`2,628,000` remain off.

## Known gaps

- Mainnet CCIP/spokes are off pending audit; the fresh hub's Base Sepolia relay/CCIP path is a
  testnet-only rehearsal (deployer keeps testnet TIMELOCK_ROLE on the spoke sender/pool).
- The Resurgence ChronoNode archives only recent blocks (BTC from 980,044, DOGE from 6,497,200);
  historical last-activity is provider-backfilled, not a full genesis archive.
- The attested-claim path is configured (BaaLS oracle role + conservative policy). Until the
  bounty-removal upgrade runs (top of this file), the zk path on chain is still
  a **bounded testnet v2 canary**: BTC min threshold 10 blocks, fixed 500 RESURGE bounty,
  `zkProofEnabled=true`, `zkProofVersion=2`, V2 verifier timelock-owned, 2-of-3 EIP-1271 Safe
  checkpoint signer, 600 s freshness (tightened from 1h on 2026-12-14), `nonceLag=3`; real Groth16 proof verified and `ClaimMinted` 500 to the
  test wallet on 2026-12-14. The initial V2 deployment's inherited `sp1Verifier` had no code; it
  was repaired by governance and the proof re-relayed successfully. Production thresholds
  (`262,800` BTC / `2,628,000` DOGE)
  remain disabled because the checkpoint is trusted for index completeness until an audited
  challenge window or two independent indexers + backfill + external audit pass
  ([`mainnet-readiness.md`](mainnet-readiness.md)). The old v1 program IDs
  (`0x003d5af2…1532`, `0x000820d4…63d3`) are not used on chain; the v2 program is
  `0x003a5fbe…f986d6`.
- The v2 activity index is a derived store rebuilt from archived/provider blocks. Public
  Esplora endpoints are rate-limited (Blockstream ~700 requests/hour per IP), which blocked a
  full historical archive on Dedi. **Resolved 2026-12-15/16:** Dedi runs an unpruned Bitcoin Core
  32.1 full node (`bitcoind.service`, `prune=0`, `blocksonly=1`, RPC on `127.0.0.1:8332`,
  database cache 24 GB); IBD completed at `980295/980295` (`initialblockdownload=false`),
  ChronoNode `1edbdbf`+ uses `getblock(..., 3)` in JSON-RPC mode and preserves
  `vin[].prevout.scriptPubKey` for the activity index, the local-RPC cutover completed, and the
  clean 6 h cycle passed `2026-12-15T19:47:51Z..2026-12-16T01:49:53Z`. The backfill evidence covers
  blocks 980044–980350 (1,324,195 leaves); the two-indexer evidence was refreshed on 2026-12-17 to
  tip 980572 (2,173,296 leaves). Neither covers genesis history.
  A full self-hosted Esplora stack is intentionally not planned on Dedi's HDD RAID1 (~2.5–3 TB+
  index, SSD recommended).
- **Mainnet-readiness tooling hardened (2026-12-14):** `scripts/collectIndexerEvidence.js` reads
  two independent BaaLS checkpoint responses, verifies EOA EIP-712 signatures offline and
  EIP-1271 contract signatures through RPC, requires distinct operator/signer pairs with matching
  chain/tip/coverage/root and timestamp skew <= 900 s, and writes `INDEXER_EVIDENCE`. The
  fail-closed `scripts/checkMainnetReadiness.js` now re-verifies every evidence signature under
  the live V2 verifier/domain and also checks: `BACKFILL_EVIDENCE` completeness plus guest
  program ID/ELF hash against the manifest (`guestElfSha256=88255a49…3bfb7e`); native pool
  `maxBoostBps`/rate and dormancy epoch/caps; timelock `getMinDelay() >= 2 days`; and a distinct,
  non-exposed `SUBMITTER_ADDRESS`, plus on-chain checks that the submitter holds no attested
  oracle/relay roles. Run on the canary after the Safe rotation: `NOT READY (8 gate(s) open)` —
  audit, indexer evidence, freshness (currently 3600s), submitter separation env/attested roles,
  backfill/ELF evidence, timelock delay (60s), vesting delegate, attestation signoff; the
  EIP-1271 2-of-3 Safe signer check passes. After supplying the two-host
  `deployments/indexer-evidence-421614.json` (see below), the signed two-indexer gate also
  passes and the script reports `NOT READY (7 gate(s) open)`. After executing the freshness
  proposal (`46282233…016786`, txs `0xf80306aa…63588` propose / `0x9d035dd9…10fc` vote /
  `0x9e6e1702…90088` queue / `0x7238ebb2…bd94e` execute, block timestamp
  `2026-12-14T22:41:42Z`), `maxCheckpointAge()` reads back `600` s and readiness reports
  `NOT READY (6 gate(s) open)`. Verification that day: Hardhat `656 passing, 1 pending`,
  Foundry `69 passed`, `checkUpgrades` OK (12 implementations, 3 manifests),
  `verifyDeployedBytecode` 10/10 active contracts, `auditLiveAuthority` 0 failures/3 warnings,
  `checkAuditRefs` 19/19. Re-run 2026-12-15 after the exit-desk TWAP price-source tests:
  Hardhat `679 passing, 2 pending`, Foundry `69 passed`, `checkAuditRefs` 21/21,
  `guardMainnetDeploys` 16 manifests, live bytecode/authority unchanged (10/10, 0 failures/3
  warnings).
- **Periodic checkpoint publisher + operations monitor (2026-12-14):** ChronoNode now has a
  `checkpoint-publish` command (commits `f116cbb`, `c5f4742`, `898abce`, `f64f3a4`, `2992194`,
  `6167193`, `221bd85`, `2b27f39`, `c34d9ba`, `db708fb`, `77bcb1f`: root cache, activity-index
  batching/prevout fast path, skip-path local checkpoint refresh, single-pass `extra_data`
  parsing/canonicalization, dependency/audit cleanup clearing 12 of 14 advisories, SQLite
  WAL/busy-timeout/cache fixes, read-before-write chain registration, O(n)-memory
  `proof_from_leaves`, and in-memory watched-address matching; current Dedi/prlt binary sha256
  `673e51d1…f361`, superseding `bbb40c08…8a1e`, `cafd2de7…7378`, `4a1b8205…2302`,
  `8a685dd1…47e9`, and `b2c004b1…5b94`) that advances the activity index to the archive tip and posts the covered
  tip/root to BaaLS. On Dedi, `chrononode-resurge-checkpoint.service` + `.timer` run every 5 min
  with `--min-interval-seconds 240` and write
  `/var/lib/chrononode-resurge/data/bitcoin/latest_checkpoint.json`. Live timer runs published
  Safe-signed EIP-1271 checkpoints from nonce 9 onward (130-byte blobs; nonce 24 was issued by
  the mock-v2 smoke test at 23:41 UTC, the first timer run on the `898abce` binary published
  nonce 25 at 23:48 UTC, and timer publishing continues every 5 min with the unchanged root) for
  tip 980056 / root `0x00231e32…44d91`; the cached SMT root is computed in ~5 s and 54 MB RSS
  instead of rebuilding the node map (1.6 GB). The
  operations monitor `scripts/monitorOperations.js` is deployed at
  `/opt/resurgence-monitor` (`resurgence-monitor.timer`, every 5 min) and re-verifies the BaaLS
  checkpoint signature/signer, freshness vs the on-chain `maxCheckpointAge`, nonce window,
  `totalResurgeMinted`/`maxMintSupply` (cap warning 80%), the `totalSupply == premint + minted -
  burned` invariant, freshness/lag ceilings, Safe 2-of-3 signer config, verifier-owner pinning,
  and the pool/dormancy tokenomics readbacks; alerts go to its log and optional
  `ALERT_WEBHOOK_URL`. First live monitor run: `HEALTHY` (checkpoint age 41–57 s, minted 2,500 /
  500,000,000 RESURGE = 0 bps, supply invariant 1,002,500 matched; later 1,002,916 after the
  cross-chain E2E mints). Config/tests:
  `monitoring/operations-monitor.md`, `test/OperationsMonitor.test.js`. See
  [`attestation-signoff-resolution.md`](attestation-signoff-resolution.md) for gate 8 (draft, not
  adopted).
- **Backfill evidence tooling (2026-12-14):** `scripts/createBackfillEvidence.js` builds
  `BACKFILL_EVIDENCE` from a BaaLS checkpoint JSON and the verifier manifest, requiring
  `--confirm-complete` and matching `--expected-from` so a partial canary index cannot be
  mislabeled as full-history production coverage; covered by `test/CreateBackfillEvidence.test.js`.
  It copies checkpoint fields/digest and does **not** cryptographically verify the checkpoint
  signature; retain the raw signed checkpoint and ingest logs separately. Dedi Bitcoin Core IBD
  completed on 2026-12-15, the local-RPC cutover completed, and the clean 6 h cycle and final
  canary evidence (`980044..980350`) completed on 2026-12-16; production genesis-0 backfill
  remains a mainnet gate.
- The `ResurgenceGovernance` windows are in **L1** blocks on Arbitrum (`block.number` is the L1
  number, ~12 s), not L2 blocks. The testnet uses explicit 2/50.
