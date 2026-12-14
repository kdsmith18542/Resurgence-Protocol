# ZK dormancy claims v2 — buildable plan (checkpoint-anchored sparse proofs)

> **Status: plan, not yet implemented. zk stays off until this lands.**
>
> - Background and threat sketch: [`zk-anchoring.md`](zk-anchoring.md) (kept for history).
> - This file is the buildable spec: exact structs, encodings, guest checks, host/contract/BaaLS
>   diffs, tests, governance rollout, and exit criteria.
> - Testnet only. No mainnet deployment, no exposed-key reuse. Fresh hub is Arbitrum Sepolia
>   (see `agents.md` §Current testnet and `docs/testnet.md` §Contracts).

## 0. Current state (2026-12-14)

- Hub (Arbitrum Sepolia): registry `0x6fa40E3c126cF2D4d10a4ce46c9093378539303E`,
  controller `0x381866a63B43918B968ddF2F659abbe9c72919aB`,
  verifier (v1, non-upgradeable) `0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F`,
  distributor `0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8`,
  governance `0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3` (fast 2/50 L1 blocks),
  timelock `0xe404D4A415b956804383b0252C56C4aC8Fd7792B`.
- zk policy: `minThresholdBlocks(bitcoin)=10`, `zkRewardPerClaim(bitcoin)=500`,
  `zkProofEnabled=false` since 2026-12-13 (disable tx `0xca9ab0cc…040e4`). Production intent is
  ~262,800 BTC blocks (~5y) and ~2,103,840 DOGE blocks (~4y); do not set those until v2 lands.
- Guest v1 (`chrononode/chrononode/crates/chrononode-zkvm-program/src/main.rs`):
  commits one 288-byte `abi.encode(chainId, walletAddress, dormantSince, current, threshold,
  recipient)` via `commit_slice` (keccak `0xac0bd8…68ca00` golden vector). It checks heights and
  `prev_hash` linkage **only if `blocks` is non-empty**; empty list skips everything; no PoW; no
  header-to-trust-anchor binding.
- Host (`crates/chrononode-core/src/zkvm.rs`, `crates/chrononode-cli/src/main.rs`
  `cmd_prove_zkvm`): fetches **every** block `dormant_since..=current` from storage, builds
  `GuestInput{blocks}`, calls `generate_sp1_proof_onchain` (`proof.bytes()` for chain,
  bincode kept for off-chain verify). Real proof fails today on 64-bit ELF
  (`must be a 32-bit elf`); 32-bit rebuild with `ghcr.io/succinctlabs/sp1:v3.4.0`
  (`riscv32im`) gives program ID `0x000820d4…63d3`. **Do not put any v1 ID on chain.**
- BaaLS (`src/evm_submitter.rs` `submit_sp1_attestation`, `src/oracle.rs`): already submits
  `submitZkDormancyClaim(groth16Proof, publicInputs, walletAddress, dormantSince, current,
  threshold, claim)`; attested path (type 5) and zk path (type 8) share epoch caps in
  `DormancyRewardController.mintReward`.
- Live verifier v1 program ID on chain is stale by design; `claimedWallets` now lives in the
  minting path (controller + distributor), not the replaceable verifier.

### Why v1 can never go live

1. Empty `blocks` proves 50,000 blocks of dormancy with zero blocks.
2. Even with blocks, the prover supplies all hashes; no PoW, no trusted header.
3. `submitZkDormancyClaim` is permissionless, so a live v1 ID lets anyone mint for invented
   addresses (bounded only by epoch caps).
4. Full-window fetch does not scale to 262,800 blocks (≈21 MB headers + all txs) and Dogecoin
   Scrypt PoW is impractical in SP1.

## 1. Chosen architecture

**BAA​LS-signed checkpoint + sparse last-activity proof. The guest proves dormancy logic *given*
a signed checkpoint; it does not re-derive chain history.**

- BaaLS/ChronoNode publish per-chain checkpoints: `(chainId, tipHeight, tipHash, activityRoot,
  checkpointTime, nonce)`, EIP-712 signed by timelock-authorized checkpoint signers (initially the
  rotated submitter `0x01DD…B6Bc`, single signer documented as interim).
- ChronoNode maintains a per-chain sparse Merkle tree (SMT) `address → (lastActivity,
  firstSeen)`. Guest verifies one inclusion proof against the signed `activityRoot`.
- Contract verifies: BaaLS signature → freshness/height binding → SP1 Groth16 proof over v2 public
  values → policy/epoch/replay checks → mint.
- Trust: same oracle set as the attested path for *data availability*, plus zk correctness for the
  dormancy computation. This is strictly stronger than type-5 attested claims and feasible to
  prove in seconds, for 10 blocks and 262,800 blocks alike. Full PoW light-client verification is
  deferred to v2.1 (Bitcoin only, defense-in-depth); Dogecoin stays checkpoint-anchored by design.

Non-goals for v2.0: trustless header relay, Scrypt in-guest, cross-chain spoke proofs, mainnet
parameters.

## 2. Data structures (exact)

### 2.1 Checkpoint

```solidity
struct ZkCheckpoint {
    bytes32 chainId;       // encodeBytes32String("bitcoin") / ("dogecoin")
    uint64  tipHeight;     // source-chain height
    bytes32 tipHash;       // source block hash, 32 bytes
    bytes32 activityRoot;  // SMT root, §2.2
    uint64  checkpointTime;// unix seconds (hub clock)
    uint64  nonce;         // monotonic per chainId
}
```

EIP-712:

```text
EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)
  name="BaaLSCheckpoint", version="1", chainId=421614, verifyingContract=<V2 verifier>

ZkCheckpoint(bytes32 chainId,uint64 tipHeight,bytes32 tipHash,bytes32 activityRoot,uint64 checkpointTime,uint64 nonce)
```

Contract checks:

```text
signer = ECDSA.tryRecover(checkpointDigest, signature); require(checkpointSigners[signer])
block.timestamp - checkpointTime <= maxCheckpointAge   // e.g. 24h, TIMELOCK_ROLE set
checkpoint.tipHeight >= claim.currentBlock
checkpoint.chainId == claim.sourceChainId
checkpoint.activityRoot == v2public.activityRoot (via public-values hash)
checkpoint.tipHash == v2public.tipHash
nonce not reused if replay-strict mode on (mapping usedNonces[chainId][nonce])
```

### 2.2 Activity SMT (per chain)

- Key: `keccak256(abi.encode(chainId, walletAddressString))` where `walletAddressString` is the
  exact source-chain string (e.g. `1Enjoy…`, UTF-8, no hex re-encoding for BTC/DOGE).
- Leaf: `keccak256(abi.encode(lastActivityHeight, firstSeenHeight))`; empty leaf = `bytes32(0)`.
- Tree: binary SMT, depth 256, standard empty-subtree hashes `E[0]=0, E[i+1]=keccak(E[i],E[i])`.
  Path bit `i` from key; sibling order committed explicitly to avoid ambiguity.
- Root recomputed per checkpoint; signed in §2.1. Rebuildable from archive + provider backfill.
- Proof JSON from ChronoNode: `{ key, leaf, siblings[32..256], isLeft[], lastActivity,
  firstSeen }`. Guest recomputes root; contract never sees the proof, only the signed root.

Anti-sybil rule (consensus-critical): **empty leaf always fails**. Guest requires
`firstSeen != 0 && firstSeen <= dormant_since && lastActivity <= dormant_since`. An address never
seen cannot be claimed.

### 2.3 v2 public values (single blob, versioned)

Keep v1 `expectedPublicValues` for regression. Add `expectedPublicValuesV2`:

```text
abi.encode(
  bytes32 chainId, string walletAddress,
  uint64 dormantSinceBlock, uint64 currentBlock, uint64 thresholdBlocks,
  address recipient,
  bytes32 tipHash, bytes32 activityRoot,
  uint64 lastActivity, uint64 firstSeen
)
```

- Rust: extend `crates/chrononode-core/src/public_values.rs` with
  `encode_dormancy_public_values_v2(...)`; keep v1 byte-identical. Shared `#[path]` include in
  guest guarantees host==guest bytes. Add twin golden vector to
  `test/ZkPublicValuesVector.test.js` (assert new length, recipient word, tip/root words, hash).
- `proofHash` binding: extend controller/registry to
  `keccak(chainId, walletAddress, dormantSince, current, threshold, tipHash, activityRoot)` so a
  signed checkpoint cannot be swapped under the same claim ID. Keep legacy `verifiedProofs` key
  for v1; v2 uses the extended hash.

## 3. Guest v2 (`chrononode-zkvm-program`)

New `GuestInputV2` (serde, defaults for merge_pow compat):

```rust
struct GuestInputV2 {
  chain_id: String, address: String,
  dormant_since_block: u64, current_block: u64, threshold_blocks: u64,
  recipient: String,
  tip_hash: String, activity_root: String,
  last_activity: u64, first_seen: u64,
  address_proof: Vec<[u8;32]>, address_proof_is_left: Vec<bool>,
  blocks: Vec<BlockSummary>, // v2.0: must be empty; canary may pass <=11 for extra linkage
}
```

Checks in order, all `assert!` with messages (any failure = invalid proof):

1. `current >= dormant_since`, `current - dormant_since >= threshold`.
2. `chain_id` valid for hub encoding; `recipient` parses as non-zero EVM.
3. Recompute SMT leaf/root from `(last_activity, first_seen)` + proof; require equals
   `activity_root`. Require proof length == tree depth and `is_left` consistent.
4. Require `first_seen != 0`, `first_seen <= dormant_since`, `last_activity <= dormant_since`.
5. Require `tip_hash` non-empty 32 bytes. If `blocks` non-empty (canary only), enforce existing
   height/linkage checks; v2.0 production path requires `blocks.is_empty()` to make the sparse
   model explicit and avoid accidental full-scan proofs.
6. `commit_slice` exactly the v2 blob from §2.3. No second commit.

Must-fail vectors (guest unit + `sp1_execute` example): empty proof, broken sibling, empty leaf,
`first_seen=0`, `last_activity>dormant_since`, wrong tip/root, wrong recipient encoding, threshold
not met.

Bitcoin PoW: deferred to v2.1 as optional `header_hex/target_hex` check for BTC only; v2.0 does
not claim PoW verification. Document the Doge exception.

## 4. Host changes (ChronoNode)

- `crates/chrononode-core/src/activity_index.rs` (new): build per-chain SMT from archive slices;
  `root(chain)`, `prove(chain, wallet) -> proof JSON`; backfill from providers marked
  `backfilled=true` in checkpoint metadata until full history exists.
- `crates/chrononode-cli`: `index-activity --chain bitcoin --out root.json`,
  `prove --zkvm sp1v2 --chain --address --recipient` fetches **only** tip header + Merkle proof,
  never `dormant_since..=current` blocks. Keep old `prove` for attested types.
- `crates/chrononode-core/src/zkvm.rs`: `GuestInputV2`, `generate_sp1_proof_onchain_v2`,
  `verify_sp1_proof_v2`; `CHRONONODE_SP1_ELF` now points at v2 32-bit ELF.
- Toolchain (unchanged): `cargo prove build --docker --tag v3.4.0` → `riscv32im`;
  `cargo prove vkey --elf …` is the program ID (never ELF sha256); record in `sp1-elf/VKEY`.
- Config: `[zkvm] sp1_elf_path`, checkpoint RPC URL, `max_blocks_fetch` guard that refuses full
  scans for v2.

## 5. Contract changes (Resurgence)

- New `SP1DormancyVerifierV2.sol` (non-upgradeable, `Ownable2Step`, timelock-owned):
  `sp1Verifier`, `dormancyProgramIdV2`, `authorizedCallers`, `minThresholdBlocks`,
  `checkpointSigners`, `maxCheckpointAge`, `usedNonces`, `verifiedProofsV2`,
  `expectedPublicValuesV2`, `verifyDormancyProofV2(proof, publicInputs, claim fields...,
  checkpoint, signature)`. Emits `CheckpointSignerSet`, `MaxCheckpointAgeSet`,
  `DormancyProgramIdUpdated`, `DormancyProofVerifiedV2`.
- Upgrade `DormancyRewardController` + `LegacyClaimRegistry` (UUPS, `scripts/checkUpgrades.js`
  must stay green): controller calls V2, enforces extended `proofHash`, keeps `claimedWallets`;
  registry adds `submitZkDormancyClaimV2` (keep V1 entrypoint but it reverts unless policy
  explicitly allows legacy; canary uses V2 only).
- No change to epoch caps for v2.0: per-wallet/per-chain/global caps + `zkRewardPerClaim`
  continue to bound a compromised checkpoint. `minThresholdBlocks` stays 10 until §7 gates pass.
- Gas: Groth16 verify dominates; checkpoint ECDSA + ~10 storage reads are marginal. Measure on
  Sepolia and record in `docs/testnet.md`.

## 6. BaaLS changes

- `POST /oracle/checkpoint {chain_id, tip_height}` → returns `ZkCheckpoint + signature` using the
  EVM submitter key; persisted under `oracle:checkpoint:{chain}:{nonce}` alongside existing
  `oracle:attest:*` keys. Same keystore, no new secrets; document single-signer interim.
- `evm_submitter`: extend calldata builder to
  `submitZkDormancyClaimV2(..., checkpoint, signature)`; keep `submit_sp1_attestation` retry,
  replacement-attestation reset, and gas (re-measure; 1.5M may need bump for V2 calldata).
- Publish checkpoint feed for auditors: every signed root + tip hash logged, fetchable without auth.

## 7. Tests and gates (all must be green before `zkProofEnabled=true`)

- Unit: Rust v2 encoder == Solidity v2 encoder (twin test); SMT recompute vectors; EIP-712 digest
  vector shared with BaaLS.
- Guest: valid 3-level SMT proof passes; six must-fail vectors above fail; `sp1_execute` through
  the real 32-bit ELF on the golden vector.
- Contracts (Hardhat + Foundry): wrong checkpoint signer fails, stale checkpoint fails
  (`maxCheckpointAge`), tip too low fails, empty-leaf claim fails, invented-address claim fails,
  second block-range for same wallet fails on controller **and** distributor, epoch caps still
  enforced, `checkUpgrades.js` green.
- E2E on Sepolia: non-mock `prove v2` (10-block window) → BaaLS submit → `ClaimMinted`; assert
  `isWalletClaimed=true`, balances, subgraph indexing.
- Promotion to 262,800 (BTC) / DOGE equivalent only after: backfill complete (or explicit
  backfilled-risk acceptance), audit-scope refresh, external audit, mainnet treasury/vesting
  params set. Keep canary `maxRewardPerClaim=2000`, `zkRewardPerClaim=500` until then.

## 8. Rollout order (testnet)

1. ChronoNode: land index + guest v2 + host v2; 32-bit Docker build; `cargo prove vkey`; update
   `sp1-elf/VKEY` (program ID, elf sha, toolchain `ghcr.io/succinctlabs/sp1:v3.4.0`, source commit).
2. BaaLS: land checkpoint endpoint + V2 submitter; deploy `baalsd` to dedi from merged master;
   health `200`, backup kept.
3. Resurgence: deploy V2 verifier; transfer to timelock; authorize controller/distributor;
   UUPS-upgrade controller/registry; wire V2 address; verify with
   `scripts/verifyDeployedBytecode.js` + `scripts/auditLiveAuthority.js` (0 failures).
4. Governance (fast 2/50 L1 blocks on Sepolia): set program ID → set checkpoint signer + age →
   set `minThresholdBlocks(bitcoin)=10`, `zkRewardPerClaim=500` → set `zkProofEnabled=true`.
5. Real V2 proof + claim; record proposal/vote/queue/execute txs, `ClaimMinted`, implementation
   addresses in `docs/testnet.md` as with the round-1 batch.
6. Monitor one full 6h ingest cycle; then decide on threshold raise (separate proposal, separate
   audit gate).

Rollback: `zkProofEnabled=false` (single proposal, as in `scripts/proposeZkDisable.js`); stale V2
program ID by timelock rotation; no proxy rollback needed because V1 entrypoints remain but are
policy-disabled.

## 9. Threat model (v2.0, explicit)

| Threat | Mitigation | Residual |
|---|---|---|
| Invented address, empty leaf | Guest + contract require `firstSeen!=0`; empty leaf fails | None if implemented + tested |
| Checkpoint forgery | Timelock-managed signers, EIP-712 domain bound to V2 verifier + hub chain ID | Single signer interim; needs multisig before mainnet |
| Stale checkpoint replay after re-activation | `maxCheckpointAge` + `tipHeight>=currentBlock` + epoch caps + monitoring | Accepted for 500 RESURGE canary; light-client tips post-audit |
| Prover lies about activity given honest checkpoint | Impossible without breaking SMT proof (guest-verified) | None |
| Front-running a dormant wallet to attacker's recipient | Inherent to permissionless bounty; first valid claim wins, one-claim-per-wallet + caps bound loss | Document as bounty model; owner-presale would need source-key ownership proof (out of scope v2.0) |
| Doge PoW spoof | Not claimed; checkpoint is the anchor, documented | Accepted; BTC PoW added v2.1 as defense-in-depth |

## 10. Commands (canonical)

```bash
# guest 32-bit build
cargo prove build --docker --tag v3.4.0
file target/elf-compilation/riscv32im-succinct-zkvm-elf/release/chrononode-zkvm-program
# program ID (never ELF sha256)
cargo prove vkey --elf target/elf-compilation/riscv32im-succinct-zkvm-elf/release/chrononode-zkvm-program
# host canary (non-mock, v2)
CHRONONODE_DATA_DIR=/var/lib/chrononode-zk \
CHRONONODE_SP1_ELF=/var/lib/chrononode-zk/chrononode-zkvm-program \
  chrononode-cli prove --chain bitcoin --address 1Enjoy1C4bYBr3tN4sMKxvvJDqG8NkdR4Z \
  --recipient 0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E --zkvm sp1v2 --out /tmp/zk-v2.json
# live checks
node scripts/auditLiveAuthority.js
npx hardhat run scripts/checkUpgrades.js
```

## 11. Definition of done

zk may be re-enabled **iff**: 32-bit v2 ELF built reproducibly; program ID from `vkey` on the
timelock-owned V2 verifier; twin golden vectors pass; all must-fail vectors fail; Sepolia V2
`ClaimMinted` verified end-to-end with BaaLS submission; `auditLiveAuthority` 0 failures;
`checkUpgrades` green; `zk-anchoring.md` retained as background and this plan referenced from
`TODO.md` work-plan 6 and `docs/testnet.md` gaps.
