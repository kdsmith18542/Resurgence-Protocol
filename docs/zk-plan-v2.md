# ZK dormancy claims v2 — buildable plan (checkpoint-anchored sparse proofs)

> **Status: plan, not yet implemented. zk stays off until this lands.**
>
> - Background and threat sketch: [`zk-anchoring.md`](zk-anchoring.md).
> - This file is the source of truth: exact structs, hashes, SMT rules, guest checks,
>   host/contract/BaaLS diffs, must-fail vectors, canary gates, rollout.
> - Testnet only. Fresh hub is Arbitrum Sepolia (`docs/testnet.md` §Contracts).

## 0. Current state and review findings (2026-12-14)

- Hub: registry `0x6fa40E3c126cF2D4d10a4ce46c9093378539303E`,
  controller `0x381866a63B43918B968ddF2F659abbe9c72919aB`,
  V1 verifier `0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F`,
  distributor `0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8`,
  governance `0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3` (2/50 L1 blocks),
  timelock `0xe404D4A415b956804383b0252C56C4aC8Fd7792B`.
- zk policy: `minThresholdBlocks(bitcoin)=10`, `zkRewardPerClaim(bitcoin)=500`,
  `zkProofEnabled=false` since 2026-12-13 (tx `0xca9ab0cc…040e4`). Production intent is
  ~262,800 BTC blocks (~5y) and ~2,103,840 DOGE blocks (~4y); do not set those until v2 lands.
- Guest v1 commits one 288-byte `abi.encode(chainId, walletAddress, dormantSince, current,
  threshold, recipient)` (keccak `0xac0bd8…68ca00`) but only checks heights/linkage when
  `blocks` is non-empty; empty list skips everything; no PoW, no trusted header. The 32-bit
  rebuild (`0x000820d4…63d3`, `sp1:v3.4.0`, `riscv32im`) is reproducible but **must not go on
  chain**.
- Host `cmd_prove_zkvm` fetches every block `dormant_since..=current`; this does not scale to
  262,800 blocks and is not needed under v2.
- BaaLS already has `submit_sp1_attestation`; the public path is
  `LegacyClaimRegistry.submitZkDormancyClaim` → controller → verifier → mint.

### 0.1 Blocking cross-implementation mismatches found in the current code

These guarantee failure even with a valid proof and must be fixed in the same change:

1. **`sourceAddressHash` hash mismatch.** BaaLS `encode_submit_zk_dormancy` uses
   `SHA256(address)` (`src/evm_submitter.rs:201-206`); `DormancyRewardController.verifyZkProof`
   checks `keccak256(abi.encodePacked(walletAddress))` (`DormancyRewardController.sol:253`).
2. **`proofHash` hash mismatch.** BaaLS uses
   `SHA256("proof:", chain_id, address, dormant_since, current)` and omits `threshold_blocks`
   (`src/oracle.rs:208-216`); the controller checks
   `keccak256(abi.encodePacked(chain, address, dormant_since, current, threshold))`
   (`DormancyRewardController.sol:263-271`).
3. **Reward mismatch risk.** BaaLS computes `rewardAmount` from a local multiplier table
   (`src/evm_submitter.rs:254-280`); the registry requires exact
   `zkRewardPerClaim(chain)` (`LegacyClaimRegistry.sol:424-426`). For a 5-year BTC window the
   local table yields 2000, not the governance value.
4. **Signer mismatch risk.** `OracleAttestation.baals_signature` is ed25519
   (`src/oracle.rs:171-235`); the checkpoint must be ECDSA over EIP-712 from the BaaLS EVM key
   (`0x01DD…B6Bc`), a separate signature.
5. **Self-attested fields.** `dormancySeconds` and `confidenceTier` are supplied by the
   claimant; BaaLS derives seconds from a block-time heuristic (`src/evm_submitter.rs:245-252`).
   v2 must not rely on them for security.
6. **Index freshness/replay.** A checkpoint can be replayed after a wallet becomes active again
   unless the contract enforces freshness and a monotonic nonce, and the root must cover the
   claimed window start and end (`indexedFromHeight`, `indexedHeight`).
7. **Address canonicalization.** The SMT key and one-claim-per-wallet marker use the wallet
   string; alternate encodings of the same address would be separate keys. Canonicalize per
   chain before hashing.

## 1. Architecture

**BAA​LS-signed checkpoint + sparse last-activity proof.** The guest proves dormancy logic
*given* a signed checkpoint; it does not re-derive chain history.

- BaaLS/ChronoNode publish a per-chain checkpoint:
  `(sourceChainId, tipHeight, tipHash, indexedFromHeight, indexedHeight, activityRoot,
  checkpointTime, nonce)`, EIP-712 signed by timelock-authorized ECDSA signers (initially the
  rotated EVM submitter `0x01DD…B6Bc`; single signer is an explicit interim risk).
- ChronoNode maintains a per-chain SMT `canonicalAddress → (lastActivity, firstSeen)`. The guest
  verifies one inclusion proof against `activityRoot`.
- Contract verifies: ECDSA signature → freshness/coverage/nonce → SP1 Groth16 proof over v2
  public values → policy/epoch/replay checks → mint.
- Trust: the signer is trusted for **data availability and index completeness** (same class as
  the attested path); zk proves the dormancy computation and binds the claimant's address to the
  signed root. This is strictly stronger than type-5 attested claims and proves in seconds for
  both 10 and 262,800 blocks.

Non-goals v2.0: trustless header relay, Scrypt in-guest, cross-chain spoke proofs, mainnet
thresholds. Bitcoin PoW is v2.1 defense-in-depth only; Dogecoin stays checkpoint-anchored.

## 2. Checkpoint

```solidity
struct ZkCheckpoint {
    bytes32 sourceChainId;    // encodeBytes32String("bitcoin") / ("dogecoin")
    uint64  tipHeight;        // v2.0: must equal indexedHeight
    bytes32 tipHash;          // source block hash at tipHeight, 0x-prefixed lowercase hex
    uint64  indexedFromHeight;// earliest height covered by the index (0 = genesis)
    uint64  indexedHeight;    // height the activityRoot covers
    bytes32 activityRoot;     // SMT root, §3
    uint64  checkpointTime;   // unix seconds (BaaLS clock)
    uint64  nonce;            // monotonic per sourceChainId
}
```

EIP-712:

```text
EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)
  name="BaaLSCheckpoint", version="1", chainId=<hub chain id>, verifyingContract=<V2 verifier>

ZkCheckpoint(bytes32 sourceChainId,uint64 tipHeight,bytes32 tipHash,uint64 indexedFromHeight,
             uint64 indexedHeight,bytes32 activityRoot,uint64 checkpointTime,uint64 nonce)
```

Contract checks, all mandatory:

```text
signer = ECDSA.tryRecover(checkpointDigest(checkpoint), signature); require(checkpointSigners[signer])
checkpoint.sourceChainId == claim.sourceChainId
checkpoint.tipHeight == checkpoint.indexedHeight          // v2.0, no lagged root
checkpoint.indexedHeight >= claim.currentBlock            // root covers the claimed end
checkpoint.indexedFromHeight <= claim.dormantSinceBlock   // root covers the claimed start
checkpoint.tipHash != 0 && checkpoint.activityRoot != 0
checkpoint.checkpointTime <= block.timestamp
block.timestamp - checkpoint.checkpointTime <= maxCheckpointAge  // recommend 1 hour
checkpoint.nonce >= latestNonce[sourceChainId]; latestNonce[sourceChainId] = checkpoint.nonce
```

`maxCheckpointAge` recommendation: **1 hour** on testnet and mainnet, with BaaLS publishing at
least every 30 minutes. This bounds the window in which a wallet can become active after the
checkpoint but before the claim. `latestNonce` forces the newest signed checkpoint; an older one
is rejected even if it is still within the age window. A future `checkpointTime` reverts (Solidity
0.8 underflow) and is rejected explicitly for clarity.

## 3. Activity SMT

Per chain, one tree:

- Key: `keccak256(abi.encode(bytes32 sourceChainId, string canonicalWallet))`.
  Canonicalization is part of the protocol, §3.1.
- Leaf: `keccak256(abi.encode(uint64 lastActivity, uint64 firstSeen))`.
- Empty leaf: `bytes32(0)`. The guest **always rejects an empty leaf**; `firstSeen != 0` is
  mandatory. This stops invented-address sybils.
- Depth: **256**, fixed. Bit `i` of the key, `i=0..255`, is
  `(uint256(key) >> (255 - i)) & 1` (MSB first). `0` = left, `1` = right.
- Empty subtree hashes: `E[0] = bytes32(0)`, `E[i+1] = keccak256(E[i] || E[i])`.
- Proof: exactly 256 siblings, leaf-to-root. No `is_left` array; the verifier derives the side
  from the key. `h_0 = leaf`; for `i=0..255`,
  `h_{i+1} = keccak256(h_i || sibling_i)` if bit `i` is 0, else
  `keccak256(sibling_i || h_i)`. Root = `h_256`.
- Sibling encoding: 32-byte values, 0x-prefixed lowercase hex in JSON, raw bytes in the guest.

### 3.1 Canonical wallet strings

The SMT key and the one-claim-per-wallet marker must use one representation per chain:

- Bitcoin: bech32/bech32m lowercased; base58 exact (case-sensitive); strip whitespace; reject
  mixed-case bech32 instead of silently changing it. Preserve the exact string ChronoNode stores
  for base58.
- Dogecoin: base58 exact (case-sensitive); strip whitespace.
- Others: the adapter's stored representation; reject empty/whitespace.

ChronoNode exposes `canonicalize_address(chain, s)`; BaaLS and the claim builder use it; the
registry's `sourceAddressHash` and the controller's wallet key use it. Tests must prove that
uppercase bech32 and lowercase bech32 map to the same leaf/key, while distinct base58 addresses
do not collide.

### 3.2 Index completeness and size

`indexedFromHeight` is the signer's assertion that the tree covers every address with activity at
or after that height. The contract requires `indexedFromHeight <= dormantSinceBlock`, so a root
that starts after the claimed dormancy start is rejected. `indexedHeight >= currentBlock` ensures
the root covers the claimed end. v2.0 requires `tipHeight == indexedHeight`; a lagged-root mode is
future work.

Operationally the SMT contains every address seen in the retained archive (tens of millions for a
full Bitcoin history). It is a derived store, rebuilt incrementally; proofs are 8 KB. Addresses
older than the archive are backfilled from providers before signing. If the index cannot cover a
claim's start, the claim is rejected rather than guessed; this is the safe failure mode.

## 4. Public values and canonical hashes

### 4.1 v2 public values (one blob)

```text
abi.encode(
  bytes32 sourceChainId, string walletAddress,
  uint64 dormantSinceBlock, uint64 currentBlock, uint64 thresholdBlocks,
  address recipient,
  bytes32 tipHash, bytes32 activityRoot,
  uint64 lastActivity, uint64 firstSeen
)
```

Keep v1 `expectedPublicValues` for regression. Add `expectedPublicValuesV2` to the verifier and
the twin Rust encoder in `crates/chrononode-core/src/public_values.rs`. The guest commits exactly
this blob via `commit_slice`; no separate commits.

### 4.2 Canonical hashes (one definition, three implementations)

Use `abi.encode` (not `abi.encodePacked`) for v2 to avoid dynamic-string ambiguity:

```text
sourceAddressHash = keccak256(bytes(canonicalWallet))            // == keccak256(abi.encodePacked(wallet))
proofHashV2 = keccak256(abi.encode(
    bytes32 sourceChainId, string canonicalWallet,
    uint64 dormantSinceBlock, uint64 currentBlock, uint64 thresholdBlocks,
    bytes32 tipHash, bytes32 activityRoot))
claimId = keccak256(abi.encode(
    bytes32 sourceChainId, bytes32 sourceAddressHash, address evmWallet,
    uint8 claimType, bytes32 proofHashV2, bytes32 sourceTxHash, uint256 campaignId))
```

`proofHashV2` binds the checkpoint tip and root, so a different signed checkpoint cannot be
substituted under the same claim. The existing v1 `proofHash` remains
`keccak256(abi.encodePacked(chain, wallet, dormant, current, threshold))` and is only used when
`zkProofVersion == 1`.

New claims (attested and zk) use the keccak `sourceAddressHash`; existing stored claims are
unaffected because the attested path treats the field as opaque. BaaLS must switch both builders
to the canonical value in the same release that adds v2.

Golden vectors required before implementation is accepted:

- `sourceAddressHash` for a known canonical address (Rust, Solidity, BaaLS).
- `proofHashV2` for a fixed checkpoint/claim (Rust, Solidity, BaaLS).
- `expectedPublicValuesV2` bytes + keccak (Rust + Solidity twin, like `ac0bd8…68ca00`).
- SMT key, leaf, root, and one proof for a 4-leaf test tree (depth 2) and a 256-depth vector with
  empty siblings.
- EIP-712 checkpoint digest + signature recovery for a fixed private key (BaaLS + Solidity).

## 5. Guest v2

```rust
struct GuestInputV2 {
  source_chain_id: String, address: String,
  dormant_since_block: u64, current_block: u64, threshold_blocks: u64,
  recipient: String,
  tip_hash: String, activity_root: String,
  last_activity: u64, first_seen: u64,
  address_proof: Vec<[u8; 32]>, // exactly 256 siblings
}
```

No `blocks`, no `start_hash`, no `is_left`. Checks in order:

1. `current >= dormant_since`, `current - dormant_since >= threshold`.
2. `source_chain_id` valid for hub encoding; `recipient` parses as non-zero EVM.
3. Recompute key/leaf/root from `(last_activity, first_seen)` + 256 siblings; require root equals
   `activity_root`. Require `address_proof.len() == 256`.
4. Require `first_seen != 0`, `first_seen <= dormant_since`,
   `last_activity <= dormant_since`.
5. Require `tip_hash`/`activity_root` are 32-byte hex.
6. Commit exactly the §4.1 blob.

Must-fail vectors: empty proof, 255/257 siblings, wrong sibling order, empty leaf,
`first_seen=0`, `last_activity > dormant_since`, wrong tip/root, wrong recipient, threshold not
met, non-canonical address.

`dormancySeconds` and `confidenceTier` are not security inputs in v2. The claim builder sets
`dormancySeconds=0`, `confidenceTier=1`, and `lastSeenTimestamp=checkpointTime` (informational);
zk-enabled policies must set `minDormancySeconds=0` and may set `minConfidenceTier<=1`. The
contract enforces `thresholdBlocks` via the verifier.

## 6. Contracts

### 6.1 `SP1DormancyVerifierV2` (new, non-upgradeable, `Ownable2Step`)

State: `sp1Verifier`, `dormancyProgramIdV2`, `authorizedCallers`, `minThresholdBlocks`,
`checkpointSigners`, `maxCheckpointAge`, `latestNonce`, `verifiedProofsV2`. Setters are
`onlyOwner`; `maxCheckpointAge` is bounded to 5 minutes–7 days (recommended 1 hour).

```solidity
function verifyDormancyProofV2(
    bytes calldata proof, bytes calldata publicInputs,
    bytes32 sourceChainId, string calldata walletAddress,
    uint64 dormantSince, uint64 current, uint64 threshold, address recipient,
    uint64 lastActivity, uint64 firstSeen,
    ZkCheckpoint calldata checkpoint, bytes calldata checkpointSignature
) external returns (bytes32 proofHash);
```

Checks: §2, §4; plus `recipient != 0`, `threshold >= minThresholdBlocks[sourceChainId]`,
`lastActivity <= dormantSince`, `firstSeen != 0 && firstSeen <= dormantSince`,
`keccak(publicInputs) == keccak(expectedPublicValuesV2(...))`, SP1 verify, proofHash replay guard.
`checkpointDigest` is public for tests/BaaLS.

### 6.2 Registry and controller (UUPS upgrade, append-only)

- Registry: append `mapping(bytes32 => uint8) public zkProofVersion`; `setZkProofVersion(chainId, 1|2)`
  only TIMELOCK. `submitZkDormancyClaim` (v1) requires `== 1`; new
  `submitZkDormancyClaimV2` requires `== 2` and takes `lastActivity`, `firstSeen`, `checkpoint`,
  `checkpointSignature`. Both keep the policy, fixed reward, claim-ID, consumed proof/tx, and
  epoch checks. The V2 claim's `proofHash` must equal `proofHashV2`.
- v2.0 sets `zkProofVersion=2` and never sets 1. The V1 entrypoint stays in the ABI but reverts
  `ZkProofVersionMismatch`; the V1 verifier is not wired to the distributor. This avoids a
  half-live V1 path.
- Controller: add `verifyZkProofV2` mirroring `verifyZkProof`, calling the V2 verifier and
  enforcing the canonical `sourceAddressHash`, the extended proof hash, and `claimedWallets`.
  The V1 function remains but is unreachable under version 2.
- Distributor: the direct `verifyAndMint` path remains V1 and is **role-unheld/deprecated** when
  V2 is active. The V2 verifier authorizes the controller (and only the controller in v2.0); the
  distributor's `sp1DormancyVerifier` points at V2 so the old path fails closed. There is no V2
  direct-mint path in v2.0.
- Add `ISP1DormancyVerifierV2.sol`; do not overload the V1 interface.
- Storage: registry appends one mapping; controller adds no state. `scripts/checkUpgrades.js`
  must pass for both proxies.

### 6.3 Policy constraints

`zkProofEnabled` remains the on/off switch. For `zkProofVersion==2`, the registry requires
`policy.minDormancySeconds == 0` (rely on the proven block threshold) and
`claim.rewardAmount == zkRewardPerClaim[chain]`. `confidenceTier` is informational only.

## 7. ChronoNode changes

- `crates/chrononode-core/src/activity_index.rs` (new): incremental SMT; `root(chain)`,
  `prove(chain, canonicalWallet)`, `coverage(chain) -> (indexedFrom, indexedHeight)`.
  Persist in a derived store; rebuild from the archive; backfill older addresses.
- `canonicalize_address(chain, s)` shared by host/BaaLS/claims.
- `crates/chrononode-cli`: `index-activity --chain --out`, and
  `prove --zkvm sp1v2 --chain --address --recipient` fetches only the tip header + proof.
- `crates/chrononode-core/src/zkvm.rs`: `GuestInputV2`,
  `generate_sp1_proof_onchain_v2`, `verify_sp1_proof_v2`; `CHRONONODE_SP1_ELF` points at v2.
- 32-bit build: `cargo prove build --docker --tag v3.4.0`; program ID from
  `cargo prove vkey --elf …`; record in `sp1-elf/VKEY`.
- Proof JSON includes `sourceAddressHash`, `proofHashV2`, canonical wallet, checkpoint fields,
  and the 256 siblings; the host refuses a full-window fetch for v2.

## 8. BaaLS changes

- New `POST /oracle/checkpoint` (loopback/authenticated, rate-limited): accepts
  `{source_chain_id, tip_height, tip_hash, indexed_from_height, indexed_height, activity_root}`,
  validates coverage (`indexed_from <= indexed_height`, `tip_height == indexed_height`), assigns
  `checkpointTime = now` and `nonce = last + 1`, signs the EIP-712 checkpoint with the **EVM
  submitter ECDSA key**, and returns `{checkpoint, signature}`. Persist under
  `oracle:checkpoint:{chain}:{nonce}`; publish a feed for auditors.
- Keep the ed25519 `OracleAttestation` signature separate; do not reuse it as the checkpoint
  signature.
- `evm_submitter`: V2 calldata builder uses the canonical hashes in §4.2, reads
  `zkRewardPerClaim(chain)` from the registry (no local reward formula for zk), sets
  `dormancySeconds=0`, `lastSeenTimestamp=checkpointTime` (informational), and passes
  `lastActivity`, `firstSeen`, checkpoint, and signature. Re-measure gas; 1.5M may need a bump.
- If the registry reward is zero or differs from the governance value, abort before submitting.

## 9. Tests and gates (all green before `zkProofEnabled=true`)

- Hash alignment: Rust/Solidity/BaaLS golden vectors for `sourceAddressHash`, `proofHashV2`,
  `expectedPublicValuesV2`, EIP-712 digest/signature.
- SMT: 4-leaf depth-2 vector + 256-depth vector; canonicalization (uppercase bech32 vs lowercase;
  base58 case); empty leaf and wrong sibling failures.
- Guest: valid proof passes; ten must-fail vectors above fail; `sp1_execute` through the real
  32-bit ELF.
- Contracts: wrong signer, stale checkpoint, future `checkpointTime`, replayed nonce, indexedFrom
  after dormantSince, indexedHeight before current, empty leaf, invented address, wrong
  tip/root, second block-range for the same wallet (controller and distributor), epoch caps,
  `zkProofVersion` gating, `minDormancySeconds>0` rejected for v2. `checkUpgrades` green.
- E2E Sepolia: non-mock `prove v2` (10-block) → BaaLS submit → `ClaimMinted`; balances,
  `isWalletClaimed`, subgraph indexing.
- Live: `auditLiveAuthority.js` 0 failures; `verifyDeployedBytecode.js`; `cargo audit` clean.

## 10. Rollout order (testnet)

1. ChronoNode v2 (index + guest + host); 32-bit build; `cargo prove vkey`; update `VKEY`.
2. BaaLS checkpoint endpoint + V2 submitter; deploy `baalsd` from merged master; health 200.
3. Deploy V2 verifier; transfer ownership to timelock and have the timelock accept; authorize
   the controller; set signer/age/program ID.
4. UUPS-upgrade registry/controller (one governance batch); wire the distributor verifier to V2;
   set `zkProofVersion(bitcoin)=2`.
5. Governance: `minThresholdBlocks(bitcoin)=10`, `zkRewardPerClaim=500`,
   `zkProofEnabled=true`, `minDormancySeconds=0`.
6. Real V2 proof + claim; record all txs, `ClaimMinted`, implementations in `docs/testnet.md`.
7. Monitor one full 6h ingest cycle; only then consider 262,800 (separate proposal, audit/backfill
   gates).

Rollback: `zkProofEnabled=false` (one proposal); rotate the V2 program ID/signer; no proxy
rollback needed because V1 remains but is version-gated.

## 11. Threat model (v2.0, explicit)

| Threat | Mitigation | Residual |
|---|---|---|
| Invented address, empty leaf | Guest + contract require `firstSeen!=0`; empty leaf fails | None if tested |
| Checkpoint forgery | Timelock-managed ECDSA signers; EIP-712 bound to V2 verifier + hub chain | Single signer interim; multisig before mainnet |
| Old-checkpoint replay after re-activation | `latestNonce`, 1h `maxCheckpointAge`, `tipHeight==indexedHeight`, epoch caps | Signer withholding a newer checkpoint; monitor feed |
| Partial/stale index | `indexedFromHeight <= dormantSince`, `indexedHeight >= current`, `tipHeight==indexedHeight` | Signer lies about coverage; multisig + audit |
| Prover lies about activity given honest root | SMT proof is guest-verified; contract binds root/tip/leaf fields | None |
| Address-encoding double claim | Canonicalization + one-claim key on canonical string | Chain-specific canonicalization bugs; test vectors |
| Self-attested dormancy seconds/tier | Ignored for v2; policy requires `minDormancySeconds=0`; block threshold is the gate | Governance misconfiguration; test rejects |
| Front-running a dormant wallet to attacker's recipient | Inherent bounty model; one claim per wallet, fixed reward, epoch caps | Owner-presale needs source-key proof (out of scope) |
| Doge Scrypt spoof | Not claimed; checkpoint is the anchor | Accepted; BTC PoW v2.1 |

## 12. Commands

```bash
# guest 32-bit build + program ID
cargo prove build --docker --tag v3.4.0
file target/elf-compilation/riscv32im-succinct-zkvm-elf/release/chrononode-zkvm-program
cargo prove vkey --elf target/elf-compilation/riscv32im-succinct-zkvm-elf/release/chrononode-zkvm-program

# v2 canary proof (non-mock)
CHRONONODE_DATA_DIR=/var/lib/chrononode-zk \
CHRONONODE_SP1_ELF=/var/lib/chrononode-zk/chrononode-zkvm-program \
  chrononode-cli prove --chain bitcoin --address 1Enjoy1C4bYBr3tN4sMKxvvJDqG8NkdR4Z \
  --recipient 0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E --zkvm sp1v2 --out /tmp/zk-v2.json

node scripts/auditLiveAuthority.js
npx hardhat run scripts/checkUpgrades.js
```

## 13. Definition of done

zk may be re-enabled iff: v2 32-bit ELF reproducible; program ID from `vkey` on the timelock-owned
V2 verifier; all §9 vectors green; Sepolia V2 `ClaimMinted` verified with BaaLS; `auditLiveAuthority`
0 failures; `checkUpgrades` green; `zkProofEnabled=true` only for the 10-block canary; 262,800 and
DOGE production thresholds remain blocked on backfill + external audit.
