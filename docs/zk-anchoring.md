# ZK dormancy — background and threat model

> **RETIRED 2026-12-17.** The zk dormancy bounty is removed from the Resurgence code and launch
> plan. This file is kept as background history only.

> **The buildable spec is [`zk-plan-v2.md`](zk-plan-v2.md).** This file explains why v1 is unsafe
> and why v2 uses one signed checkpoint plus a sparse address proof. It is not an implementation
> guide; follow the plan for structs, hashes, and rollout.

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

## 2. v2 model (summary)

- One BaaLS ECDSA/EIP-1271-signed checkpoint per source chain:
  `(sourceChainId, tipHeight, tipHash, indexedFromHeight, indexedHeight, activityRoot,
  checkpointTime, nonce)`, with `tipHeight == indexedHeight`, coverage checks, a 10–15 minute
  production maximum age (1 hour hard cap), and a bounded nonce window (`nonceLag=3`).
- The checkpoint signer is **separate from the claim submitter**: an EOA or a 2-of-3 Safe
  (EIP-1271); the testnet canary now uses a 2-of-3 Safe (`0x8F62…192F`), and production requires
  independently held Safe owners + governance. The submitter key never signs checkpoints.
- ChronoNode maintains a per-chain sparse Merkle tree of
  `canonicalAddress → (lastActivity, firstSeen)`.
- The guest proves one 256-level inclusion proof against `activityRoot` and checks
  `firstSeen != 0`, `firstSeen <= dormantSince`, `lastActivity <= dormantSince`.
- The contract verifies the checkpoint signature, coverage, freshness, nonce window, the SP1
  proof, and the v2 public values; the registry/controller enforce the fixed reward and epoch caps.

## 3. Claim model: dormancy bounty

The first valid claim wins. The claimant receives the fixed RESURGE bounty, never the dormant
wallet or its assets. This is intentional: the protocol targets abandoned/lost-key wallets, so a
source-key ownership proof would exclude the core case. The owner-signed `SignatureDormancyProof`
(type 4) remains available for owners who can sign. The UI and terms must say “Dormancy bounty —
first valid claim wins” and that claiming does not transfer the dormant coins.

## 4. Trust boundary and deferred work

The signer is trusted for data availability and index completeness, the same class of trust as
the attested path; zk proves the dormancy computation and binds the claimant to the signed root.
A single signer is a testnet interim; production requires a Safe and a challenge window or two
independent indexers. Still deferred: Bitcoin PoW in-guest (v2.1), Dogecoin Scrypt, trustless
header relay, cross-chain spoke proofs, and the 262,800 BTC / 2,628,000 DOGE production
thresholds.

See `zk-plan-v2.md` §9 for the must-pass vectors and §10 for the testnet rollout.
