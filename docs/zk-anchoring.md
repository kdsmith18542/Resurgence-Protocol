# ZK dormancy — background and threat model

> **The buildable spec is [`zk-plan-v2.md`](zk-plan-v2.md).** This file explains why the v1
> design is unsafe and why v2 uses one signed checkpoint plus a sparse address proof. It is not
> an implementation guide; follow the plan for structs, hashes, and rollout.

## 1. Why v1 cannot go on chain

`crates/chrononode-zkvm-program/src/main.rs` checks block heights and `prev_hash` linkage only
when `input.blocks` is non-empty. An empty list skips every chain check, so the guest proves
50,000 blocks of dormancy with no blocks at all. It also never checks proof-of-work and never ties
a block hash to anything the verifier trusts.

`LegacyClaimRegistry.submitZkDormancyClaim` is permissionless. If the verifier carried the current
program ID (`0x000820d4…63d3` or the older `0x003d5af2…1532`), anyone could generate a proof for a
made-up address and mint `zkRewardPerClaim` (bounded only by epoch caps). The stale program ID on
the live verifier is a safety feature.

Separately, the current host fetches every block in `dormant_since..=current`. For `1Enjoy` that
is ~472k blocks; a five-year Bitcoin window is ~262,800 headers plus every transaction. That is
hours of proving and gigabytes of fetch, and Dogecoin's Scrypt PoW is not practical in SP1.

## 2. Why not a full light client for v1

A trustless Bitcoin light client would need in-guest double-SHA256 header checks, retarget
validation, and a chain-work rule; Dogecoin would need Scrypt. That is a multi-month project and
still leaves the address-activity scan. The protocol already trusts BaaLS for the attested claim
path, so v2 anchors to a signed checkpoint and uses zk for the dormancy computation instead of
re-deriving chain history.

## 3. v2 model (summary)

- One BaaLS ECDSA-signed checkpoint per source chain:
  `(sourceChainId, tipHeight, tipHash, indexedFromHeight, indexedHeight, activityRoot,
  checkpointTime, nonce)`, with `tipHeight == indexedHeight`, coverage checks, a 1-hour maximum
  age, and a monotonic nonce.
- ChronoNode maintains a per-chain sparse Merkle tree of
  `canonicalAddress → (lastActivity, firstSeen)`.
- The guest proves one 256-level inclusion proof against `activityRoot` and checks
  `firstSeen != 0`, `firstSeen <= dormantSince`, `lastActivity <= dormantSince`.
- The contract verifies the checkpoint signature, coverage, freshness, nonce, the SP1 proof, and
  the v2 public values; the registry/controller enforce the fixed reward and epoch caps.

Trust boundary: the signer is trusted for data availability and index completeness, the same
class of trust as the attested path. zk proves the dormancy computation and binds the claimant to
the signed root. A single signer is an explicit interim risk; a multisig and independent index
verification are mainnet gates.

## 4. What is still deferred

- Bitcoin PoW verification in-guest (v2.1 defense-in-depth).
- Dogecoin Scrypt verification (checkpoint-anchored by design).
- Trustless header relay / light-client tips.
- Cross-chain spoke proofs and mainnet thresholds (262,800 BTC / 2,103,840 DOGE).

See `zk-plan-v2.md` §9 for the must-pass vectors and §10 for the testnet rollout.
