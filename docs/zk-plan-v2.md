# ZK dormancy claims v2 — buildable plan (checkpoint-anchored sparse proofs)

> **RETIRED 2026-12-17.** The zk dormancy bounty this plan built is removed from the Resurgence
> code and from the launch plan; see [`testnet.md`](testnet.md) for the testnet upgrade that stops the
> live canary. This file is kept as history and is not a plan of record.

> **Status (2026-12-14): testnet v2 canary live and exercised end-to-end.** The Solidity v2
> contracts, v2 guest/SMT, ChronoNode `index-activity`/`prove --zkvm sp1v2`, and BaaLS checkpoint
> feed/submitter are deployed on Arbitrum Sepolia. The live testnet canary is BTC 10 blocks /
> 500 RESURGE, `zkProofVersion(bitcoin)=2`, `zkProofEnabled=true`, timelock-owned V2 verifier,
> 2-of-3 EIP-1271 Safe checkpoint signer (`0x8F62…192F`, rotated from a separate EOA on
> 2026-12-14), 600 s freshness (tightened from 1h by governance on 2026-12-14), nonceLag 3. A real
> SP1 Groth16 proof verified
> and emitted `ClaimMinted` 500 RESURGE to the test wallet on 2026-12-14 (tx
> `0x21fdcd40…fbc19f`); the V2 verifier's inherited no-code SP1 verifier address was repaired
> by governance first.
> **DOGE and production thresholds (`262,800` BTC / `2,628,000` DOGE) remain off** until the
> audit and challenge/two-indexer gates in [`mainnet-readiness.md`](mainnet-readiness.md) pass.
> See `docs/testnet.md` for deployment, fix, proof, and claim transaction evidence.
>
> - Background: [`zk-anchoring.md`](zk-anchoring.md).
> - This file is the source of truth: exact structs, hashes, SMT rules, guest checks,
>   host/contract/BaaLS diffs, must-fail vectors, canary gates, rollout.
> - Testnet only. Fresh hub is Arbitrum Sepolia (`docs/testnet.md` §Contracts).

## 0. Current state and review findings (2026-12-14)

- Hub: registry `0x6fa40E3c126cF2D4d10a4ce46c9093378539303E` (impl
  `0xd7cfc0269266D1F02DE6361f986946a2186b203B`),
  controller `0x381866a63B43918B968ddF2F659abbe9c72919aB` (impl
  `0xEAb2eFEdF0496Cab21B6875975BE704569cF9439`),
  V1 verifier `0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F` (retired from active path),
  V2 verifier `0x22C9ba523096F232ed5bC7130B240f461F90FD6E` (owner = timelock,
  `sp1Verifier = 0xE780809121774D06aD9B0EEeC620fF4B3913Ced1` canonical SP1 v3.0.0 Groth16;
  repaired by governance tx `0x1ec6cf05…9472`),
  distributor `0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8`,
  governance `0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3` (2/50 L1 blocks),
  timelock `0xe404D4A415b956804383b0252C56C4aC8Fd7792B`.
- Checkpoint signer: 2-of-3 EIP-1271 Safe
  `0x8F62d657bcE256aC5d383e226118F77cA9E4192F` (testnet rehearsal; rotated by governance on
  2026-12-14 from the deploy-time separate EOA `0x953d9Bbb499b1c63e8582c54fdF43286fB96D216`);
  authorized caller = controller. Program ID:
  `0x003a5fbe608a3e35ca84ac4fe9a96043e3bc7e85e98d172ac9e86bc237f986d6` (v2 ELF).
- Live zk policy (BTC canary): `minThresholdBlocks(bitcoin)=10`, `zkRewardPerClaim(bitcoin)=500`,
  `zkProofVersion(bitcoin)=2`, `zkProofEnabled=true`, `minDormancySeconds=0`,
  `maxCheckpointAge=600`, `nonceLag=3`; DOGE remains off. Production intent is `262,800` BTC
  blocks (~5y) and `2,628,000` DOGE blocks (~5y); do not set those until the mainnet gates pass.
- Guest v1 (`0x003d5af2…1532`, `0x000820d4…63d3`) is historical and **must not go on chain**;
  the 32-bit v2 ELF is `sha256=88255a49…3bfb7e` and commits the v2 public-values blob
  (384 bytes for a 1–32-byte wallet, 416 for 33–64 bytes, up to 480 at the 128-byte limit; the canary wallet is 416 bytes) in 4,908,121 cycles.
- ChronoNode v2 supersedes the full-window v1 fetch: the persistent SMT index covers the
  archive and `prove --zkvm sp1v2` fetches only the tip block hash + checkpoint, emitting the
  256-sibling proof. BaaLS dispatches `submitZkDormancyClaimV2` when `zk_proof_version == 2`.

### 0.1 Blocking cross-implementation mismatches found in the current code

> **Status 2026-12-14:** items 1–4 are fixed and live-path wired in BaaLS (`src/evm_submitter.rs`
> uses keccak `sourceAddressHash`, a threshold-inclusive packed v1 hash, canonical v2
> `proofHashV2`, reads `zkRewardPerClaim` via `eth_call`, builds `submitZkDormancyClaimV2` calldata
> and dispatches by `zk_proof_version`; `src/checkpoint.rs` signs/recover-checks the EIP-712
> checkpoint with a separate secp256k1 key; the HTTP checkpoint feed is implemented and configured).
> Vectors match ethers byte-for-byte. Item 5 is handled by the v2 guest/registry
> (`dormancySeconds=0`, `minDormancySeconds=0`); items 6–7 by the verifier and canonicalization
> helper.

These guarantee failure even with a valid proof and must be fixed in the same change:

1. **`sourceAddressHash` hash mismatch.** BaaLS `encode_submit_zk_dormancy` uses
   `SHA256(address)` (`src/evm_submitter.rs`); `DormancyRewardController.verifyZkProof` checks
   `keccak256(abi.encodePacked(walletAddress))`.
2. **`proofHash` hash mismatch.** BaaLS uses
   `SHA256("proof:", chain_id, address, dormant_since, current)` and omits `threshold_blocks`
   (`src/oracle.rs`); the controller checks
   `keccak256(abi.encodePacked(chain, address, dormant_since, current, threshold))`.
3. **Reward mismatch risk.** BaaLS computes `rewardAmount` from a local multiplier table
   (`src/evm_submitter.rs`); the registry requires exact `zkRewardPerClaim(chain)`. For a 5-year
   BTC window the local table yields 2000, not the governance value.
4. **Signer mismatch risk.** `OracleAttestation.baals_signature` is ed25519
   (`src/oracle.rs`); the checkpoint must be ECDSA/EIP-1271 from a **separate checkpoint signer**,
   not the claim submitter key.
5. **Self-attested fields.** `dormancySeconds` and `confidenceTier` are supplied by the claimant;
   BaaLS derives seconds from a block-time heuristic. v2 must not rely on them for security.
6. **Index freshness/replay.** A checkpoint can be replayed after a wallet becomes active again
   unless the contract enforces freshness and a bounded nonce window, and the root covers the
   claimed window start and end (`indexedFromHeight`, `indexedHeight`).
7. **Address canonicalization.** The SMT key and one-claim-per-wallet marker use the wallet
   string; alternate encodings of the same address would be separate keys. Canonicalize per
   chain before hashing.

### 0.2 Decisions taken 2026-12-14

- **Claim model: dormancy bounty.** First valid claim wins; no source-key ownership proof; the
  claimant receives the fixed RESURGE bounty, never the dormant assets. See §1.1.
- **Checkpoint signer is separate from the claim submitter.** The verifier accepts an EOA or an
  EIP-1271 contract (Safe); testnet may run 1-of-1, production uses 2-of-3. The submitter key
  never signs checkpoints.
- **Freshness:** production `maxCheckpointAge=10–15 min`, hard contract cap 1 hour; the testnet
  canary was tightened to 600 s by governance on 2026-12-14 (originally 1 hour). `nonceLag=3`
  so an in-flight proof is not invalidated by the next checkpoint.
- **Production gate:** above the canary, zk claims require a challenge/delay or two independent
  indexers. The 500 RESURGE canary may skip the challenge; 262,800 may not.

## 1. Architecture

**BaaLS-signed checkpoint + sparse last-activity proof.** The guest proves dormancy logic
*given* a signed checkpoint; it does not re-derive chain history.

- BaaLS/ChronoNode publish a per-chain checkpoint:
  `(sourceChainId, tipHeight, tipHash, indexedFromHeight, indexedHeight, activityRoot,
  checkpointTime, nonce)`, EIP-712 signed by a timelock-authorized EOA or EIP-1271 Safe.
- ChronoNode maintains a per-chain SMT `canonicalAddress → (lastActivity, firstSeen)`. The guest
  verifies one inclusion proof against `activityRoot`.
- Contract verifies: signature → coverage/freshness/nonce → SP1 Groth16 proof over v2 public
  values → policy/epoch/replay checks → mint.
- Trust: the signer is trusted for **data availability and index completeness** (same class as
  the attested path); zk proves the dormancy computation and binds the claimant's address to the
  signed root. This is strictly stronger than type-5 attested claims and proves in seconds to
  minutes (CPU/GPU dependent) for both 10 and 262,800 blocks.

Non-goals v2.0: trustless header relay, Scrypt in-guest, cross-chain spoke proofs, mainnet
thresholds. Bitcoin PoW is v2.1 defense-in-depth only; Dogecoin stays checkpoint-anchored.

### 1.1 Claim model: dormancy bounty

**Decision: bounty, not owner-only.** The first valid claim for a source wallet receives the
fixed RESURGE reward. The claimant does **not** receive the dormant wallet, its assets, custody,
or ownership; the bounty is for finding and proving dormancy.

Why:

- The protocol's premise is abandoned or lost-key wallets. Requiring a source-key signature
  would exclude the core case and duplicate the existing `SignatureDormancyProof` (type 4)
  owner-signed path.
- The reward is fixed and epoch-capped; the proof is of dormancy, not ownership.
- One claim per source wallet prevents double payment. The first valid claimant wins by design;
  front-running is the bounty mechanism, not a bug.

Required labeling:

- UI: **“Dormancy bounty — first valid claim wins”**; show the fixed RESURGE reward, never the
  dormant wallet's balance; state that claiming does not transfer the dormant coins.
- Docs/terms: no ownership or assignment of the dormant assets; the reward is protocol tokens;
  sanctions/legal review for the recipient; the owner-signed type 4 remains available.
- If an owner-only mode is ever required, add a **separate claim type/allowlist**, not a change
  to the bounty path.
- The `ZkDormancyProof` enum comment and any UI copy must say **oracle-anchored**, not
  “trustless”; the proof is trustless only for the dormancy computation, not for the checkpoint.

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

Signer:

- `address public checkpointSigner;` set by the timelock. It may be an EOA (testnet 1-of-1) or an
  EIP-1271 contract (Safe, production 2-of-3).
- `_isValidCheckpointSignature(digest, signature)`: if `checkpointSigner.code.length > 0`, call
  `IERC1271.isValidSignature(digest, signature)` and require `0x1626ba7e`; otherwise
  `ECDSA.tryRecover(digest, signature) == checkpointSigner`.
- The claim-submitter key (`DORMANCY_ORACLE_ROLE`) is a different key and never signs checkpoints.
- `CheckpointSignerUpdated(address)` event; zero address rejected.

Contract checks, all mandatory:

```text
_isValidCheckpointSignature(checkpointDigest(checkpoint), signature)
checkpoint.sourceChainId == claim.sourceChainId
checkpoint.tipHeight == checkpoint.indexedHeight          // v2.0, no lagged root
checkpoint.indexedHeight >= claim.currentBlock            // root covers the claimed end
checkpoint.indexedFromHeight <= claim.dormantSinceBlock   // root covers the claimed start
checkpoint.tipHash != 0 && checkpoint.activityRoot != 0
checkpoint.checkpointTime <= block.timestamp
block.timestamp - checkpoint.checkpointTime <= maxCheckpointAge
checkpoint.nonce + nonceLag >= latestNonce[sourceChainId] // bounded window, not strict latest
latestNonce[sourceChainId] = max(latestNonce[sourceChainId], checkpoint.nonce)
```

- `maxCheckpointAge`: settable 5 minutes–1 hour. Production 10–15 minutes; testnet canary 600 s
  (tightened from 1 hour by governance on 2026-12-14). Publish at least every 5–10 minutes in
  production. If proving takes longer than the age, the proof is stale; optimize or accept a
  documented trade-off, do not silently extend the cap.
- `nonceLag`: settable 0–10, default 3. This prevents the next checkpoint from invalidating an
  in-flight proof while still rejecting old checkpoints. `nonceLag=0` is strict latest. Set it
  to at least `ceil(maxCheckpointAge / checkpointInterval)` so a proof that is still fresh by age
  cannot be rejected by the lag alone.

## 3. Activity SMT

Per chain, one tree:

- Key: `keccak256(abi.encode(bytes32 sourceChainId, string canonicalWallet))`.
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
- **Bit order (implementation note, 2026-12-14).** `siblings[0]` is the leaf-level sibling and
  consumes the least-significant key bit (bit 255); step `i` consumes bit `255-i`. Level 0 of the
  tree still splits on bit 0 (MSB). This is the only order consistent with a leaf-to-root proof and
  an MSB-first key; the Rust reference implementation uses it and BaaLS must match. An earlier
  draft's "bit i at step i" wording would verify the root-level split first and is wrong.
- Empty subtree at depth `d` (d bits consumed) has hash `E[256-d]`; the proof carries that value
  (not zero) for an absent sibling. The leaf-level absent sibling is `E[0] = 0`.
- Sibling encoding: 32-byte values, 0x-prefixed lowercase hex in JSON, raw bytes in the guest.
- Wallet string length: 1–128 bytes, validated in the guest, verifier, and registry. Reject
  empty/oversized input to avoid griefing and ambiguous encodings.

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

Operationally the SMT contains every address seen in the retained archive. For Bitcoin that can be
tens to hundreds of millions of non-empty leaves and tens to hundreds of GB of hashes; proofs are
8 KB. It is a derived store, rebuilt incrementally; addresses older than the archive are backfilled
from providers before signing. If the full-history tree is too heavy, the fallback is a per-claim
accumulator: ChronoNode builds a fresh tree for the claimant's history and the signer attests that
root; this trades global completeness for per-claim work. v2.0 assumes the global tree; measure
before production.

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
- EIP-712 checkpoint digest + signature recovery for a fixed EOA and an EIP-1271 mock.

## 5. Guest v2

```rust
struct GuestInputV2 {
  source_chain_id: String, address: String, // 1..=128 bytes
  dormant_since_block: u64, current_block: u64, threshold_blocks: u64,
  recipient: String,
  tip_hash: String, activity_root: String,
  last_activity: u64, first_seen: u64,
  address_proof: Vec<[u8; 32]>, // exactly 256 siblings
}
```

The Rust/JSON transport in `chrononode-core/src/dormancy_v2.rs` encodes the siblings as `0x`-hex
strings and decodes them to 32-byte values; the guest and host share that module, so the wire
format cannot drift from the validation logic.

```rust

```

No `blocks`, no `start_hash`, no `is_left`. Checks in order:

1. `current >= dormant_since`, `current - dormant_since >= threshold`.
2. `source_chain_id` valid for hub encoding; `recipient` parses as non-zero EVM.
3. `address.len()` in 1..=128; canonical form is the caller's responsibility, and the host/guest
   key derivation uses the exact bytes supplied.
4. Recompute key/leaf/root from `(last_activity, first_seen)` + 256 siblings; require root equals
   `activity_root`. Require `address_proof.len() == 256`.
5. Require `first_seen != 0`, `first_seen <= dormant_since`,
   `last_activity <= dormant_since`.
6. Require `tip_hash`/`activity_root` are 32-byte hex.
7. Commit exactly the §4.1 blob.

Must-fail vectors: empty proof, 255/257 siblings, wrong sibling order, empty leaf,
`first_seen=0`, `last_activity > dormant_since`, wrong tip/root, wrong recipient, threshold not
met, non-canonical address, oversized wallet.

`dormancySeconds` and `confidenceTier` are not security inputs in v2. The claim builder sets
`dormancySeconds=0`, `confidenceTier=1`, and `lastSeenTimestamp=checkpointTime` (informational);
zk-enabled policies must set `minDormancySeconds=0` and may set `minConfidenceTier<=1`. The
contract enforces `thresholdBlocks` via the verifier.

## 6. Contracts

### 6.1 `SP1DormancyVerifierV2` (new, non-upgradeable, `Ownable2Step`)

State: `sp1Verifier`, `dormancyProgramIdV2`, `authorizedCallers`, `minThresholdBlocks`,
`checkpointSigner`, `maxCheckpointAge`, `nonceLag`, `latestNonce`, `verifiedProofsV2`. Setters are
`onlyOwner`; `maxCheckpointAge` is bounded to 5 minutes–1 hour; `nonceLag` to 0–10.

```solidity
function verifyDormancyProofV2(
    bytes calldata proof, bytes calldata publicInputs,
    ZkClaimV2 calldata claim, ZkCheckpoint calldata checkpoint,
    bytes calldata checkpointSignature
) external returns (bytes32 proofHash);
```

`ZkClaimV2` is the eight-field claim tuple (`sourceChainId`, `walletAddress`, `dormantSince`,
`current`, `threshold`, `recipient`, `lastActivity`, `firstSeen`). The struct ABI keeps the
Solidity stack within limits without `viaIR`; BaaLS must encode the tuple in this order.

Checks: §2, §4; plus `recipient != 0`, `walletAddress` length 1–128,
`threshold >= minThresholdBlocks[sourceChainId]`, `lastActivity <= dormantSince`,
`firstSeen != 0 && firstSeen <= dormantSince`,
`keccak(publicInputs) == keccak(expectedPublicValuesV2(...))`, SP1 verify, proofHash replay guard.
`checkpointDigest` is public for tests/BaaLS. `IERC1271` support is required for a Safe signer.

### 6.2 Registry and controller (UUPS upgrade, append-only)

- Registry: append `mapping(bytes32 => uint8) public zkProofVersion`; `setZkProofVersion(chainId, 1|2)`
  only TIMELOCK. `submitZkDormancyClaim` (v1) requires `== 1`; new
  `submitZkDormancyClaimV2` requires `== 2` and takes `lastActivity`, `firstSeen`, `checkpoint`,
  `checkpointSignature`. Both keep the policy, fixed reward, claim-ID, consumed proof/tx, and
  epoch checks. The V2 claim's `proofHash` must equal `proofHashV2`.
- v2.0 sets `zkProofVersion=2` and never sets 1. The V1 entrypoint stays in the ABI but reverts
  `ZkProofVersionMismatch`; the V1 verifier is not wired to the distributor.
- Controller: add `verifyZkProofV2` mirroring `verifyZkProof`, calling the V2 verifier and
  enforcing the canonical `sourceAddressHash`, the extended proof hash, and `claimedWallets`.
  The V1 function remains but is unreachable under version 2.
- Distributor: the direct `verifyAndMint` path remains V1 and is **role-unheld/deprecated** when
  V2 is active. The V2 verifier authorizes the controller only; the distributor's
  `sp1DormancyVerifier` points at V2 so the old path fails closed. There is no V2 direct-mint
  path in v2.0.
- Add `ISP1DormancyVerifierV2.sol`; do not overload the V1 interface.
- Storage: registry appends one mapping; controller adds no state. `scripts/checkUpgrades.js`
  must pass for both proxies.

### 6.3 Policy precedence

Both gates must be true for a V2 claim: `zkProofVersion[chain] == 2` selects the implementation,
and `policy.zkProofEnabled == true` is the policy kill switch. Governance sets both in one
proposal; either false reverts. For `zkProofVersion==2`, the registry requires
`policy.minDormancySeconds == 0` (rely on the proven block threshold) and
`claim.rewardAmount == zkRewardPerClaim[chain]`. `confidenceTier` is informational only.

### 6.4 Production challenge/delay (mainnet gate)

Above the 500 RESURGE canary, zk claims must not mint immediately on a signer's root. Add one of:

- **Challenge window:** a `ZkClaimChallenge` (or controller pending state) with a 24–72 hour
  `challengePeriod` and a bond. Anyone can submit a newer checkpoint + SMT proof showing
  `lastActivity > dormantSince`; the claim is cancelled and the bond goes to the challenger.
  Release and mint only after the period.
- **Two independent indexers:** require two independent operators to sign the same checkpoint
  root via the EIP-1271 Safe, with different infrastructure.

Recommendation: challenge window for production; the canary may skip it. This is the mitigation
for a compromised or mistaken indexer; a multisig alone does not prove completeness.

## 7. ChronoNode changes

**Landed 2026-12-14 (commit `4c8ace9` + `10109f6`):**

- `crates/chrononode-core/src/activity_index.rs` (new): incremental SMT; `root(chain)`,
  `prove(chain, canonicalWallet)`, `coverage(chain) -> (indexedFrom, indexedHeight)`.
  The CLI persists leaves/coverage at `<data_dir>/<chain>/activity_index.json` with atomic writes
  (`activity_index_store.rs`); `index-activity` resumes from `indexed_height + 1` and supports
  `--refresh --reset --from` to rebuild from provider blocks (capturing `vin.prevout` owners).
- `canonicalize_address(chain, s)` shared by host/BaaLS/claims.
- `crates/chrononode-cli`: `index-activity --chain [--from --to --refresh --reset]`, and
  `prove --zkvm sp1v2 --chain --address --recipient` fetches only the tip block hash, requests the
  EIP-712 signed checkpoint from BaaLS, checks the returned shape/fields match and embeds it
  (signature verification happens on chain; the client does not recover the signer locally), writes
  canonical hashes + 256 siblings into the proof JSON, and supports `--submit` to POST
  `/api/v1/oracle/attest`.
- `crates/chrononode-core/src/zkvm.rs`: `GuestInputV2`,
  `generate_sp1_proof_onchain_v2`, `verify_sp1_proof_v2`; `CHRONONODE_SP1_ELF` points at v2.
- 32-bit build: use the v3.4.0 image's own `cargo prove` (the host binary is newer and passes a
  riscv64 target that v3.4.0 does not have); program ID from `cargo prove vkey --elf …`; record in
  `sp1-elf/VKEY-v2`. The 2026-12-14 build is
  `program_id=0x003a5fbe608a3e35ca84ac4fe9a96043e3bc7e85e98d172ac9e86bc237f986d6`,
  `elf_sha256=88255a49…3bfb7e`, `riscv32im`. The v1 `0x000820d4…63d3` must never be used on chain.
- Proof JSON includes `sourceAddressHash`, `proofHashV2`, canonical wallet, checkpoint fields,
  and the 256 siblings; the host refuses a full-window fetch for v2.

## 8. BaaLS changes

**Landed and wired 2026-12-14 (across `8f361d0`, `48fb954`, `893eefe`, `1f4bebb`, `6eb177d`):** canonical hashes and reward read in
`src/evm_submitter.rs`; exact v2 calldata encoder (`encode_submit_zk_dormancy_v2`) verified against
`test/vectors/zk-v2-calldata.json`; EIP-712 checkpoint digest/signer/recover in `src/checkpoint.rs`
verified against the ethers vector (`digest 0xf8cc…b310`, signature `0x3ed9…1c1b`).
`POST /api/v1/oracle/checkpoint` is landed (loopback-only, monotonic nonce, persisted feed, separate
key, fails closed without the verifier/domain env). The EVMSubmitter loop now dispatches by
`zk_proof_version == 2` to `build_sp1_v2_calldata` + `submitZkDormancyClaimV2` (3M gas), validates
v2 attestations structurally at `/oracle/attest`, and preserves the checkpoint/signature fields.
Deployed on Dedi with the separate checkpoint key in `/etc/baals/evm.env`; timelock-owned V2
verifier and live testnet canary recorded in `docs/testnet.md`.

- New `POST /oracle/checkpoint` (loopback-only, no JWT, global 50/s per-client rate limit):
  accepts `{source_chain_id, tip_height, tip_hash, indexed_from_height, indexed_height,
  activity_root, checkpoint_time, nonce}` (the JSON struct requires the last two fields even
  though the server overwrites them), validates coverage (`indexed_from <= indexed_height`,
  `tip_height == indexed_height`), assigns
  `checkpointTime = now` and `nonce = last + 1`, signs the EIP-712 checkpoint with the
  **checkpoint signer** (EOA or Safe/EIP-1271; separate from the claim submitter key), and
  returns `{checkpoint, signature}`. Persist under `oracle:checkpoint:{chain}:{nonce}`; publish a
  feed for auditors.
- Keep the ed25519 `OracleAttestation` signature separate; do not reuse it as the checkpoint
  signature and do not reuse the submitter key for checkpoints.
- `evm_submitter`: V2 calldata builder uses the canonical hashes in §4.2, reads
  `zkRewardPerClaim(chain)` from the registry (no local reward formula for zk), sets
  `dormancySeconds=0`, `lastSeenTimestamp=checkpointTime` (informational), and passes
  `lastActivity`, `firstSeen`, checkpoint, and signature. Re-measure gas; 1.5M may need a bump.
- Read `zkRewardPerClaim(chain)` from the registry and abort if it is zero; otherwise the on-chain
  value is authoritative (there is no local reward formula on the zk path).

## 9. Tests and gates (all green before `zkProofEnabled=true`)

- Hash alignment: Rust/Solidity/BaaLS golden vectors for `sourceAddressHash`, `proofHashV2`,
  `expectedPublicValuesV2`, EIP-712 digest/signature (EOA and EIP-1271 mock). The JS/Solidity
  vectors live in [`test/vectors/zk-v2-vectors.json`](../test/vectors/zk-v2-vectors.json) and are
  asserted by `test/SP1DormancyVerifierV2.test.js`; Rust and BaaLS must reproduce them before
  the canary.
- SMT: 4-leaf depth-2 vector + 256-depth vector; canonicalization (uppercase bech32 vs lowercase;
  base58 case); empty leaf and wrong sibling failures; wallet length 0/129 rejected.
- Guest: valid proof passes; ten must-fail vectors above fail; `sp1_execute` through the real
  32-bit ELF.
- Contracts: wrong EOA/Safe signer, stale checkpoint, future `checkpointTime`, nonce outside the
  lag window, indexedFrom after dormantSince, indexedHeight before current, empty leaf, invented
  address, wrong tip/root, second block-range for the same wallet (controller and distributor),
  epoch caps, `zkProofVersion` gating, `minDormancySeconds>0` rejected for v2.
  `checkUpgrades` green.
- E2E Sepolia: **passed 2026-12-14** — non-mock Groth16 `prove v2` (4,908,121 cycles, tip
  980056, threshold 10, 256 siblings) → BaaLS attestation + checkpoint signature → first relay
  failed on inherited no-code SP1 verifier → governance fix `0x1ec6cf05…9472` → fresh checkpoint
  nonce 4 → `ClaimMinted` 500 via `0x21fdcd40…fbc19f` (gas 904,400); `isWalletClaimed=true`,
  supply 1,002,500 at claim time (1,002,916 after 2026-12-15 cross-chain E2E mints), test wallet
  12,500. Subgraph indexing of this tx is not yet checked.
- Live: `auditLiveAuthority.js` 0 failures; `verifyDeployedBytecode.js`; `cargo audit` clean.

## 10. Rollout order (testnet)

1. ChronoNode v2 (index + guest + host); 32-bit build; `cargo prove vkey`; update `VKEY`.
2. BaaLS checkpoint endpoint + V2 submitter; deploy `baalsd` from merged master; health 200.
   Test with an EOA checkpoint signer first, then a 2-of-3 Safe. **Done (testnet, 2026-12-14):**
   Safe `0x8F62…192F` deployed and wired; BaaLS Safe mode returns a 130-byte EIP-1271 blob
   verified through `Safe.isValidSignature`; live checkpoint nonce 5 is Safe-signed.
3. Deploy V2 verifier; transfer ownership to timelock and have the timelock accept; authorize the
   controller; set checkpoint signer/age/nonce lag/program ID.
4. UUPS-upgrade registry/controller (one governance batch); wire the distributor verifier to V2;
   set `zkProofVersion(bitcoin)=2`.
5. Governance: `minThresholdBlocks(bitcoin)=10`, `zkRewardPerClaim=500`,
   `zkProofEnabled=true`, `minDormancySeconds=0`.
6. UI/docs/terms: label “Dormancy bounty — first valid claim wins”; no dormant-asset custody.
7. **Done 2026-12-14:** real V2 proof + claim; all txs, verifier fix, `ClaimMinted`, and
   implementations are recorded in `docs/testnet.md`. (BaaLS automatic first relay reverted on
   the inherited no-code SP1 verifier; after governance repair, the same proof/checkpoint was
   relayed by the BaaLS submitter key with a fresh checkpoint.)
8. **In progress:** public Esplora rate limits block a complete archive on Dedi. Public
   Blockstream/mempool.space Esplora endpoints are free and unauthenticated (no API-key tier),
   rate-limited, and suitable only for the testnet canary range. An unpruned Bitcoin Core 32.1
   full node is syncing on Dedi (`prune=0`, `blocksonly=1`, RPC loopback) and ChronoNode
   supports local JSON-RPC `getblock` verbosity 3 prevouts; once IBD finishes, switch the
   ChronoNode BTC adapter to local RPC and run the backfill plus one full 6h ingest cycle. A
   production second indexer needs its own unpruned node / independent provider (or the
   challenge-window path), not a 75 GB host. Only then consider 262,800 (separate proposal,
   challenge window/independent indexers, audit/backfill gates). The two-indexer tooling is
   ready: `scripts/collectIndexerEvidence.js` produces signed evidence and
   `scripts/checkMainnetReadiness.js` re-verifies it (plus backfill/ELF, tokenomics, timelock,
   and submitter-separation checks). Testnet two-host rehearsal completed on `prlt-vps`
   (independent BaaLS signer `0x7887…a9F`; independent ChronoNode index matched Dedi root
   `0x00231e32…44d91`, 47,090 leaves; fresh checkpoints collected in
   `deployments/indexer-evidence-421614.json`; updated 2026-12-16 after the clean 6 h local-RPC
   cycle: `deployments/indexer-evidence-421614.json` and `deployments/backfill-evidence-421614.json`
   cover `980044..980350` (1,324,195 leaves, root `0x77e4039c…7b875`, tip `980350`; indexer
   evidence refreshed 2026-12-17 to tip `980572`, 2,173,296 leaves, root `0x066c20ae…7bb9`, while
   backfill remains the 980350 clean-cycle record), so readiness passes gates 2 and 5; **5 gates open** at the time, **7** after the 2026-12-17 readiness
   hardening added the Safe-code, guest-ELF and role-holder checks — the new failures are the
   testnet submitter's attested/relay roles, closed on mainnet by Option A). Production still
   needs full-history genesis-0 backfill and independent full-node/provider evidence (or
   challenge window).
   Freshness operations landed on Dedi 2026-12-14: ChronoNode `checkpoint-publish` timer every
   5 min (Safe-signed nonces 9+; nonce 25 at 23:48 UTC on the `898abce` binary, continuing; root cached in ~5 s/54 MB),
   `scripts/monitorOperations.js` timer every 5 min (checkpoint freshness/signer/nonce +
   minted-supply invariants), and the freshness governance proposal tightened the canary
   `maxCheckpointAge` from 3600 s to 600 s (proposal `46282233…016786`, execute tx
   `0x7238ebb2…bd94e`; readiness passed freshness at that point and reports 7 gates open after the
   2026-12-17 hardening).
   `scripts/createBackfillEvidence.js` requires explicit complete/range confirmation; the 6 h
   local-RPC canary cycle and `980044..980350` backfill evidence completed 2026-12-16, while
   production full-history genesis-0 backfill remains gated on the production deployment/node.

Rollback: `zkProofEnabled=false` (one proposal); rotate the V2 program ID/signer; no proxy
rollback needed because V1 remains but is version-gated.

## 11. Threat model (v2.0, explicit)

| Threat | Mitigation | Residual |
|---|---|---|
| Invented address, empty leaf | Guest + contract require `firstSeen!=0`; empty leaf fails | None if tested |
| Checkpoint forgery | Separate EOA/EIP-1271 Safe signer; EIP-712 bound to V2 verifier + hub chain | Single signer on testnet; Safe on production |
| Misconfigured SP1 verifier (no code) | Deployment script code-check + `checkMainnetReadiness` code-check; testnet repaired by governance | Initial testnet V2 inherited a no-code v1 address and failed closed until fixed |
| Old-checkpoint replay after re-activation | `nonceLag`, 10–15 min `maxCheckpointAge`, `tipHeight==indexedHeight`, epoch caps | Signer withholding a newer checkpoint; monitor feed |
| Partial/stale index | `indexedFromHeight <= dormantSince`, `indexedHeight >= current`, `tipHeight==indexedHeight`; production challenge/independent indexers | Signer lies about coverage; challenge/Safe + audit |
| Prover lies about activity given honest root | SMT proof is guest-verified; contract binds root/tip/leaf fields | None |
| Address-encoding double claim | Canonicalization + one-claim key on canonical string | Chain-specific canonicalization bugs; test vectors |
| Self-attested dormancy seconds/tier | Ignored for v2; policy requires `minDormancySeconds=0`; block threshold is the gate | Governance misconfiguration; test rejects |
| Bounty front-running | Intended model: first valid claim wins; one claim per wallet; fixed reward; caps | UI/legal must state it; no ownership transfer |
| Doge Scrypt spoof | Not claimed; checkpoint is the anchor | Accepted; BTC PoW v2.1 |

## 12. Commands

```bash
# guest 32-bit build + program ID
cargo prove build --docker --tag v3.4.0
file target/elf-compilation/riscv32im-succinct-zkvm-elf/release/chrononode-zkvm-program
cargo prove vkey --elf target/elf-compilation/riscv32im-succinct-zkvm-elf/release/chrononode-zkvm-program

# v2 activity index + canary proof (non-mock)
CHRONONODE_DATA_DIR=/var/lib/chrononode-zk chrononode-cli index-activity \
  --chain bitcoin --from 980044 --to 980056 --refresh --reset
CHRONONODE_DATA_DIR=/var/lib/chrononode-zk \
CHRONONODE_SP1_ELF_V2=/var/lib/chrononode-zk/chrononode-dormancy-v2 \
SP1_PROVER=local \
  chrononode-cli prove --chain bitcoin --address 112xYUtf1FjQPCdNds5BXVJjcuEMeU5CKW \
  --recipient 0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E --zkvm sp1v2 \
  --out /var/lib/chrononode-zk/zk-v2-proof.json --submit

# after deployment: repair SP1 verifier (testnet only), refresh checkpoint, relay proof
STEP=propose|vote|queue|execute npx hardhat run scripts/fixZkV2Sp1Verifier.js --network arbitrumSepolia
ZK_PROOF_PATH=/var/lib/chrononode-zk/zk-v2-proof.json \
ZK_CHECKPOINT_JSON=/path/to/fresh-checkpoint.json \
  npx hardhat run scripts/submitZkV2Claim.js --network arbitrumSepolia

# production gate: signed two-independent-indexer evidence (EOA or EIP-1271 signers)
node scripts/collectIndexerEvidence.js \
  --source dedi=/path/to/checkpoint-a.json \
  --source partner=/path/to/checkpoint-b.json \
  --rpc https://arbitrum-sepolia-rpc.publicnode.com \
  --out /tmp/indexer-evidence.json

node scripts/auditLiveAuthority.js
npx hardhat run scripts/checkUpgrades.js
node scripts/checkMainnetReadiness.js   # re-verifies signatures, backfill/ELF, tokenomics, timelock, submitter
```

## 13. Definition of done

zk may be re-enabled iff: v2 32-bit ELF reproducible; program ID from `vkey` on the timelock-owned
V2 verifier; all §9 vectors green; Sepolia V2 `ClaimMinted` verified with BaaLS; the UI/docs label
the bounty and no-custody terms; `auditLiveAuthority` 0 failures; `checkUpgrades` green;
`zkProofEnabled=true` only for the 10-block canary; 262,800 and DOGE production thresholds remain
blocked on challenge/independent indexers + backfill + external audit.
