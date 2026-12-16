# Mainnet readiness gates

> **Status: NOT READY for mainnet (5 external/production gates open with current canary
> evidence; 6 without it, 2026-12-16).** The Arbitrum Sepolia hub is a testnet canary. This
> checklist is enforced by `node scripts/checkMainnetReadiness.js`; the script fails closed while
> any gate is open. Mainnet deployment remains prohibited until every item is evidenced and
> audited. The canary now passes gates 2 and 5 with `deployments/indexer-evidence-421614.json`
> and `deployments/backfill-evidence-421614.json` (coverage `980044..980350`); production still
> requires genesis-0 full-history backfill and an independent full node/provider (or challenge
> window), audit, production custody/timelock, vesting delegate, and `ATTESTATION_SIGNOFF`.

## Decisions locked for mainnet

| Area | Decision | Why |
|---|---|---|
| Claim model | Dormancy bounty — first valid claim wins; fixed RESURGE reward; claimant never receives dormant assets | Matches the abandoned-wallet premise; owner-signed path remains type 4 |
| Proof model | Checkpoint-anchored SMT v2 (`SP1DormancyVerifierV2`), oracle-anchored not trustless | Sparse proof scales to five-year windows; signer trust is explicit |
| Freshness | `maxCheckpointAge` 600–900 s (10–15 min), hard cap 3600 s | Bounds old-root replay; publishes checkpoint at least every 5–10 min |
| Nonce window | `nonceLag=3` (at least age / checkpoint interval) | In-flight proofs survive the next checkpoint |
| Checkpoint signer | Timelock-owned EIP-1271 Safe, 2-of-3, distinct from BaaLS submitter | Multisig removes single-EOA checkpoint forgery |
| Claim submitter | Separate key/role from checkpoint signer; no shared key material | Rotating or compromising one does not compromise the other |
| Production gate above canary | 24–72 h challenge window with bond **or** two independent indexers producing matching tip/root checkpoints | Mitigates a compromised/mistaken indexer; required before threshold 262,800 |
| BTC threshold | `262,800` blocks (~5 years) only after the production gate, backfill, and audit | Standardized five-year window |
| DOGE threshold | `2,628,000` blocks (~5 years); legacy `2,103,840` / `26,280` are stale | Standardized five-year window; Scrypt is not proven in-guest |
| CCIP / spokes | Off on mainnet until a separate spoke deployment, audit, and relay limits proposal; the fresh testnet hub now has a bounded Base Sepolia relay/CCIP rehearsal only | Pre-audit cross-chain contracts stay testnet-only |
| Vesting delegate | Governance-controlled multisig, not the bootstrap signer | Testnet signer casts 98.7% of votes; mainnet must not inherit that |
| Launch boost | `maxBoostBps=10000` (1x) until a budget explicitly reserves the 3x case (testnet executed 2026-12-14) | Avoids unbudgeted 94.6M/yr native worst case |
| Native bootstrap rate | `0.25 RESURGE/s` (7.884M/yr at 1x) with a scheduled review/rate proposal (testnet executed 2026-12-14) | Do not ship the 1/s deploy default |
| Attested oracle path | Option A selected 2026-12-14: keep type-5 attested/oracle claims disabled on mainnet; zk v2 is the only public path; BaaLS submitter is relayer-only. Governance adoption + `ATTESTATION_SIGNOFF` remain pending | Type-5 oracle EOA is a privileged mint path |

## Hard gates (all must pass)

1. **External security audit complete.** Solidity v2, SMT/guest, BaaLS checkpoint/submitter, and
   ChronoNode indexing reviewed; findings fixed or accepted in writing. Provide `AUDIT_REPORT` path
   and update `docs/audit-scope.md`.
2. **Challenge window or two independent indexers.** Either an audited on-chain challenge/delay
   path with a 24–72 h window + bond, or two independent operators producing signed checkpoints
   with identical chain/tip/coverage/root for the production index. Build the evidence with
   `scripts/collectIndexerEvidence.js` (reads two BaaLS checkpoint responses, verifies EOA EIP-712
   signatures offline and contract EIP-1271 signatures through RPC, requires distinct operators
   and signers, matching `source_chain_id`/`tip_height`/`tip_hash`/`indexed_from_height`/
   `indexed_height`/`activity_root`, and timestamp skew <= 900 s) and pass the output as
   `INDEXER_EVIDENCE`. `checkMainnetReadiness.js` re-verifies every signature under the live
   `SP1DormancyVerifierV2` address and hub chain id instead of trusting the file's fields. Once
   production thresholds are configured, the two-indexer evidence must start at genesis height
   `0` and be consistent with `BACKFILL_EVIDENCE` (coverage start, and tip hash/root when the
   checkpoints cover the same height).
   Public Blockstream/mempool.space Esplora endpoints are free and unauthenticated — there is no
   Blockstream API-key tier — but they are rate-limited and only suitable for the testnet canary
   range; a production second indexer needs its own unpruned Bitcoin Core node / local RPC (or an
   equivalent independent paid/self-hosted provider with sufficient quota).
3. **EIP-1271 Safe checkpoint signer.** `SP1DormancyVerifierV2.checkpointSigner` must be a
   contract with `getThreshold() >= 2` and `getOwners().length >= 3`, owned/configured by the
   governance multisig, not an EOA. `SUBMITTER_ADDRESS` must be supplied and must be a distinct
   key/role (not the checkpoint Safe contract, not one of its owner keys, not the bootstrap
   signer, and never the exposed retired key `0x2016…a447`). Safe owners still need to sign
   the EIP-712 `SafeMessage` wrapping the checkpoint digest and their signatures must be
   assembled into the Safe EIP-1271 format; the verifier already accepts arbitrary-length
   EIP-1271 blobs, and BaaLS now supports a Safe signing mode (`BAALS_CHECKPOINT_SAFE_ADDRESS`
   plus at least two `BAALS_CHECKPOINT_SAFE_OWNER_KEYS`, emitting the sorted Safe signature
   blob; `docs/ZK_CHECKPOINT_FEED.md` in the BaaLS repo). The testnet canary now rehearses this
   with a real 2-of-3 Safe (`0x8F62d657bcE256aC5d383e226118F77cA9E4192F`) wired through
   governance on 2026-12-14, so the mechanical check passes; production still requires
   independently held owners, governance configuration, and the remaining gates.
4. **Freshness tightened.** Production `maxCheckpointAge <= 900` seconds and `nonceLag >= 3`;
   checkpoint publisher runs at least every 5–10 minutes. **Testnet canary rehearsal closed
   2026-12-14:** ChronoNode `checkpoint-publish` timer publishes Safe-signed checkpoints every
   5 min and governance tightened `maxCheckpointAge` from 3600 s to 600 s (proposal
   `46282233…016786`, execute tx `0x7238ebb2…bd94e`); readiness check now prints
   `maxCheckpointAge=600s` PASS and `NOT READY (6 gate(s) open)`.
5. **Backfill + complete index coverage.** ChronoNode activity index covers every address with
   activity from `indexedFromHeight` through the tip; provider backfill evidence for old history
   is recorded; bytecode/hash of the deployed guest matches `sp1-elf/VKEY-v2`. Provide JSON via
   `BACKFILL_EVIDENCE` with `guest_program_id`, `guest_elf_sha256` (must match the manifest's
   `guestElfSha256`, pinned to `88255a49…3bfb7e`), and `chains[]` entries containing
   `source_chain_id`, `indexed_from_height`, `indexed_height`, `tip_hash`, `activity_root`, and
   `complete: true` (at least `bitcoin`, plus `dogecoin` once its threshold is enabled). Once
   production thresholds are configured, the readiness check requires every enabled chain's
   backfill evidence to start at genesis height `0` and include a valid
   `six_hour_cycle_completed_at` timestamp after a clean 6 h ingest cycle; canary-level
   `indexed_from_height` evidence or evidence without the cycle timestamp is rejected in that
   state.
6. **Tokenomics governance.** `maxBoostBps=10000`, native rate `0.25/s` bootstrap (or an explicit
   published budget vote), claim caps set explicitly, and a stop-rate/rate-review proposal
   scheduled. `checkMainnetReadiness.js` reads the native pool's `maxBoostBps` and
   `rewardRatePerSecond` (overridable for a published vote via `EXPECTED_MAX_BOOST_BPS` /
   `EXPECTED_NATIVE_RATE_WEI`), checks the dormancy controller's epoch duration is in
   `1h..365d` and its wallet/chain/global caps are monotone. `docs/economics.md` and
   `docs/tokenomics-review.md` must quote the live/proposed values without drift.
7. **Vesting delegation.** `ResurgeToken.delegates(ResurgeVesting)` is the governance multisig or
   another governance-controlled delegate, **not** the bootstrap signer; vote concentration is
   documented.
8. **Attested path decision (Option A selected 2026-12-14).** Keep type-5 attested/oracle claims
   disabled on mainnet; zk v2 is the only public claim path; the BaaLS submitter is relayer-only.
   Provide the governance-adopted resolution (`docs/attestation-signoff-resolution.md`) as
   `ATTESTATION_SIGNOFF`; the readiness check validates the resolution ID/clauses and completed
   adoption record (no template placeholders, at least one real 32-byte tx/proposal hash, ISO
   adoption date) and also verifies the BaaLS submitter does not hold `DORMANCY_ORACLE_ROLE` on
   the registry/distributor or `RELAY_MINTER_ROLE` on the distributor.
9. **Operational checks.** `auditLiveAuthority.js` zero failures, `verifyDeployedBytecode.js`
   matches the audited commit, `checkUpgrades.js` green, `cargo audit` clean, monitoring/alerts
   on minted amounts and checkpoint freshness (`scripts/monitorOperations.js` + the host
   `resurgence-monitor.timer`, with `ALERT_WEBHOOK_URL` wired in production; see
   `monitoring/operations-monitor.md`), Dedi binary/glibc compatibility verified, timelock
   `getMinDelay() >= 2 days`, and the configured `sp1Verifier` address has deployed code with the
   on-chain v2 program ID matching the audited manifest. (`checkMainnetReadiness.js` fails closed
   on a no-code SP1 verifier, a short timelock delay, or a shared/exposed submitter key; the first
   testnet V2 deployment inherited a no-code SP1 address from the retired v1 deployment and was
   repaired through `scripts/fixZkV2Sp1Verifier.js`.)
10. **No mainnet deployment before all gates.** Testnet-only scripts refuse mainnet, hub/vesting
    deployment scripts require the explicit post-gate `ALLOW_MAINNET_DEPLOY=1` opt-in (vesting
    also requires explicit production addresses and a governance-controlled delegate), and the
    readiness script exits non-zero until evidence is supplied.

See [`mainnet-launch-runbook.md`](mainnet-launch-runbook.md) for the ordered post-gate launch
procedure and [`production-decision-register.md`](production-decision-register.md) for the
external/custody/infrastructure decisions that must be resolved before launch.

## Evidence inputs and address overrides

`node scripts/checkMainnetReadiness.js` is read-only and requires `RPC_URL`. Evidence files:
`AUDIT_REPORT`, `INDEXER_EVIDENCE` (generate with `scripts/collectIndexerEvidence.js`),
`BACKFILL_EVIDENCE`, `ATTESTATION_SIGNOFF`; plus `SUBMITTER_ADDRESS`. Addresses default to the
current Arbitrum Sepolia hub and can be overridden with `TOKEN_ADDRESS`, `VESTING_ADDRESS`,
`REGISTRY_ADDRESS`, `DISTRIBUTOR_ADDRESS`, `NATIVE_POOL_ADDRESS`, `DORMANCY_CONTROLLER_ADDRESS`,
and `TIMELOCK_ADDRESS`; the V2 verifier and guest hashes come from the newest
`deployments/zk-verifier-v2-*.json` manifest.
