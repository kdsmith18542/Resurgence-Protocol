# ZK dormancy anchoring and sparse proofs

> **Background note (2026-12-14): this doc is the threat sketch. The buildable spec is
> [`zk-plan-v2.md`](zk-plan-v2.md), referenced from `TODO.md` work-plan 6.**
>
> The 32-bit guest at program ID `0x000820d4…63d3` is reproducible and commits the right
> ABI-encoded public values, but it proves only arithmetic over prover-supplied data. This
> document is the missing trust model and the migration steps.

## 1. Why the current guest is unsafe on chain

`crates/chrononode-zkvm-program/src/main.rs` verifies block heights and `prev_hash` linkage
**only when `input.blocks` is non-empty**. An empty list skips every chain check, so the guest
will happily prove 50,000 blocks of dormancy with no blocks at all. It also never checks
proof-of-work and never ties a block hash to anything the verifier trusts.

`LegacyClaimRegistry.submitZkDormancyClaim` is permissionless. If the verifier carried the current
program ID, anyone could generate a proof for a made-up address and mint `zkRewardPerClaim`
(limited only by the controller's epoch caps). The stale program ID on the live verifier is
therefore a safety feature, not a bug.

## 2. Trust anchors

Two BaaLS-attested checkpoints bound the window:

| Checkpoint | Value | Why |
|---|---|---|
| Start | `(chain_id, dormant_since_block, start_hash, activity_root)` | Ties the window's first block and the address-activity root to the oracle |
| Tip | `(chain_id, current_block, tip_hash)` | Ties the proven tip to the oracle |

BaaLS already signs claim attestations. The checkpoint uses the same submitter key and EIP-712
domain, with `chain_id`, height, block hash and root in the signed struct. The verifier stores the
latest checkpoint per chain (or accepts a signature with a monotonic height) and rejects a proof
whose start/tip hash or activity root does not match.

**Why a signature and not just PoW?** Bitcoin headers can be checked in-guest (double SHA-256 and
the nBits target). Dogecoin uses Scrypt, which is not practical in the SP1 zkVM today. The oracle
checkpoint covers both chains uniformly; the in-guest PoW check is added for Bitcoin as defence in
depth, not as the only anchor.

## 3. Guest input v2

```text
GuestInput {
  chain_id, address, dormant_since_block, current_block, threshold_blocks, recipient,
  start_hash, tip_hash, activity_root,
  blocks: Vec<BlockSummary>,          // must be non-empty
  address_leaf: AddressActivity,      // (address_hash, last_activity_height)
  address_proof: Vec<[u8; 32]>,       // sparse Merkle inclusion proof
}
```

Guest checks, in order:

1. `blocks.len() > 0`, `blocks[0].height == dormant_since_block`,
   `blocks[last].height == current_block`.
2. Heights are contiguous and `blocks[i].prev_hash == blocks[i-1].block_hash`.
3. `blocks[0].block_hash == start_hash` and `blocks[last].block_hash == tip_hash`.
4. For Bitcoin, each `header_hex` hashes to `block_hash` and satisfies its `target_hex`.
5. The address leaf is in the tree with root `activity_root`, and
   `address_leaf.last_activity_height <= dormant_since_block`.
6. Commit the same 288-byte `abi.encode(chain_id, address, dormant_since_block, current_block,
   threshold_blocks, recipient)` blob as today, plus `start_hash`, `tip_hash` and
   `activity_root` as separate public values.

The contract must bind the extra public values to the attested checkpoints. Keeping the existing
six-field blob unchanged lets the current verifier golden vector keep working while the new fields
are added.

## 4. Sparse address index

Scanning every block and every transaction for five years is too large to prove directly. Instead,
ChronoNode maintains an **address → last-activity height** sparse Merkle tree:

- Key: `keccak256(chain_id || address)`.
- Leaf: `(last_activity_height, first_seen_height)`; an address with no activity has an empty leaf.
- Root: recomputed at each checkpoint and signed by BaaLS.
- Proof: a standard sparse-Merkle inclusion proof for the claimant's key; a non-inclusion proof is
  just a proof against an empty leaf.

ChronoNode already scans blocks and stores transactions. The index is a derived store; it can be
rebuilt from the archive. The guest verifies one proof, not the whole window, so the five-year
threshold no longer scales with block count.

## 5. Migration

1. Add checkpoint storage and the signed-checkpoint verifier to the hub (new verifier deployment,
   timelock-owned).
2. Add the v2 guest and a golden vector with: valid 3-block chain, empty list (must fail), broken
   linkage (must fail), wrong tip (must fail), wrong activity leaf (must fail).
3. Rebuild the 32-bit ELF, derive the new program ID with `cargo prove vkey`, update
   `SP1DormancyVerifier.dormancyProgramId` through governance.
4. Re-enable the 10-block canary (`zkProofEnabled=true`) and run a real proof end to end.
5. Only then raise `minThresholdBlocks(bitcoin)` from 10 to `262800` and document the mainnet
   parameters.

## 6. Open questions

- Whether the first mainnet version should require Bitcoin PoW in-guest or rely on the oracle
  checkpoint for both chains. The safe default is to require it for Bitcoin and document the Doge
  exception.
- Whether the activity tree should be per-chain or shared; per-chain keeps the root small and
  matches the existing `chain_id`-keyed policies.
- Checkpoint freshness: the verifier should reject a tip older than a governance-set maximum age
  so an old proof cannot be replayed after a wallet becomes active again.
