# Fresh testnet — Arbitrum Sepolia, 2026-12-13

This replaces the May 2026 v4 deployment. It is a **hub-only** testnet; the old Amoy/Base
deployments are historical. Everything below was verified from the host and the browser on
2026-12-13.

## Endpoints

| What | Where |
| --- | --- |
| Frontend | https://resurge.cc |
| Subgraph | https://subgraph.resurge.cc/subgraphs/name/resurgence-protocol |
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
| SP1DormancyVerifier (real) | `0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F` |
| DEADTEST demo token | `0x4567E150eb6dE906Fd3e33850f9f6CcB8e5b0666` |
| DEADTEST staking pool | `0xc3FD7768A43cE0d28E018534Dc0B705D7F172314` |
| BaaLS EVM submitter (rotated) | `0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc` |

The original deployer EOA `0x42060A5Fc138ee019BC3F777B51c6490A1b881f0` is **retired**. It holds
no privileged role, **0 RESURGE**, **0 votes**, and only `0.00000042` ETH dust. Its bootstrap
premint was moved to a fresh signer, `0x37eA10EE5fAd3b0C5862faDEb3Db888df015b911`, which holds
**990,000 RESURGE** and delegates to itself. The test wallet
`0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E` holds 10,800 RESURGE (10,000 premint + 800 claim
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
- `npm run audit:live`: **0 failures, 4 warnings** (manager has no `RATE_SETTER_ROLE` getter;
  no CCIP receiver; historical legacy timelock canceller; testnet premint).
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

A tip-started archive cannot see old activity, so `scripts/seed_watch_activity.py` backfilled each
address's newest provider transaction into the local `address_activity` index (idempotent; it
never moves an address backwards). The live Bitcoin scan at height 980,054 reported **1 dormant,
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

# Deployed code matches this build (immutables masked; 8/8 on 2026-12-13)
RPC_URL=https://sepolia-rollup.arbitrum.io/rpc node scripts/verifyDeployedBytecode.js

# Subgraph head
curl -s https://subgraph.resurge.cc/subgraphs/name/resurgence-protocol \
  -H 'content-type: application/json' -d '{"query":"{ _meta { block { number } hasIndexingErrors } }"}'

# Hybrid PQ TLS (Caddy 2.11.9)
echo | openssl s_client -connect resurge.cc:443 -servername resurge.cc \
  -groups X25519MLKEM768 -tls1_3 2>&1 | grep -i 'Negotiated TLS1.3 group'
```

## ZK canary status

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

### zk v2 implementation landed, not deployed (2026-12-14)

The Solidity and off-chain halves are now in the tree; the live hub is deliberately untouched and
still runs the v1 verifier with `zkProofEnabled=false`.

- **Contracts:** `SP1DormancyVerifierV2.sol` (EIP-712 checkpoint, EOA/EIP-1271 signer,
  `maxCheckpointAge` 5m–1h, `nonceLag`, coverage/freshness, `proofHashV2` replay guard),
  `LegacyClaimRegistry.submitZkDormancyClaimV2` + `zkProofVersion` gating (0 off / 1 v1 / 2 v2),
  and `DormancyRewardController.verifyZkProofV2`. 29 verifier tests + 9 wiring tests; 628 Hardhat
  and 69 Foundry pass; `checkUpgrades` and `checkAuditRefs` green.
- **Guest:** `chrononode-dormancy-v2` is a separate 32-bit RISC-V ELF,
  `program_id=0x003a5fbe608a3e35ca84ac4fe9a96043e3bc7e85e98d172ac9e86bc237f986d6`,
  `sha256=88255a49…3bfb7e`. Executing the real ELF commits the 416-byte v2 blob in 4,908,287
  cycles, byte-identical to the host encoder.
- **BaaLS:** canonical keccak `sourceAddressHash`, threshold-inclusive v1 hash, v2 `proofHashV2`,
  on-chain `zkRewardPerClaim` read, exact `submitZkDormancyClaimV2` calldata (matches
  `test/vectors/zk-v2-calldata.json`), and `src/checkpoint.rs` signing/recovering the EIP-712
  checkpoint with the separate signer key.

Remaining before the canary: the BaaLS checkpoint feed/submitter loop, a V2 verifier deployment
and timelock ownership, the registry/controller upgrade + `zkProofVersion(bitcoin)=2`, the
`minThresholdBlocks=10` / `zkRewardPerClaim=500` / `zkProofEnabled=true` proposal, then a real
`ClaimMinted`. Do not set 262,800 (or DOGE) until the challenge/independent-indexer and audit gates
in [`zk-plan-v2.md`](zk-plan-v2.md) §6.4/§10 pass.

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
`minThresholdBlocks(bitcoin)=10`, and the bitcoin policy still `zkProofEnabled=false`.

The live `SP1DormancyVerifier` remains the old non-upgradeable deployment; its wallet marker is now
unused by the upgraded consumers. The V2 verifier is written and tested but not deployed; it ships
with the zk re-enable batch after the BaaLS checkpoint feed and the live proof test.

## Known gaps

- No CCIP receiver or spoke in this deployment; cross-chain paths are offline.
- The Resurgence ChronoNode archives only recent blocks (BTC from 980,044, DOGE from 6,497,200);
  historical last-activity is provider-backfilled, not a full genesis archive.
- The attested-claim path is configured (BaaLS oracle role + conservative policy). The zk path is
  **off** (`zkProofEnabled=false` since 2026-12-13); the 10-block canary values
  (`minThresholdBlocks=10`, `zkRewardPerClaim=500`) remain set. The 32-bit guest is rebuilt and
  produces the golden-vector public values, but it is deliberately not on chain: it does not
  anchor blocks to the real chain, so an empty window would let anyone mint for made-up addresses.
  The prover also fetches every block in the dormancy window, so a five-year proof needs a sparse
  design before the threshold is raised. The anchoring model, guest input v2 and sparse address
  index are specified in [`zk-anchoring.md`](zk-anchoring.md) (background) and buildably in
  [`zk-plan-v2.md`](zk-plan-v2.md) (spec: checkpoint EIP-712, SMT rules, v2 public values,
  host/contract/BaaLS diffs, must-fail vectors, canary gates). The current zk path also has two
  concrete hash mismatches — BaaLS uses SHA-256 for `sourceAddressHash` while the controller
  checks keccak, and BaaLS `proofHash` omits `thresholdBlocks` — plus a local reward formula that
  can disagree with `zkRewardPerClaim`; the plan fixes all three and requires shared golden
  vectors.
- The `ResurgenceGovernance` windows are in **L1** blocks on Arbitrum (`block.number` is the L1
  number, ~12 s), not L2 blocks. The testnet uses explicit 2/50.
