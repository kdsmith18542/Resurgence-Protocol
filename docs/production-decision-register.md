# Production decision register (mainnet blockers outside code)

> **Status: mainnet blocked; all rows below require a real decision/evidence before launch.**
> This register complements [`mainnet-readiness.md`](mainnet-readiness.md) and
> [`mainnet-launch-runbook.md`](mainnet-launch-runbook.md). It does not authorize any mainnet
> transaction. Never reuse the exposed retired key `0x2016…a447` or any testnet Safe owner/key.

| # | Decision / gate | Inputs needed | Recommended default / path | Evidence / tooling |
|---|---|---|---|---|
| 1 | External audit firm + budget | Choose Solidity firm/team and optional SP1/Rust/off-chain reviewer; confirm NDA/secure channel and fixed-fee quote | Single engagement covering core Solidity + v2 proof/off-chain path, plus remediation review; planned range ~$15k–$80k | [`audit-rfp.md`](audit-rfp.md), [`audit-scope.md`](audit-scope.md), `AUDIT_REPORT` |
| 2 | Production gate above canary | Choose 24–72 h challenge window + bond **or** two independent indexer operators; confirm budget/host for second unpruned node | Self-hosted primary + separate independent unpruned Bitcoin Core/ChronoNode host with own signer (~1.5–2 TB NVMe headroom, not the 75 GB `prlt-vps`); optional cheap RPC only for monitoring/fallback | [`mainnet-readiness.md`](mainnet-readiness.md) gate 2, `scripts/collectIndexerEvidence.js`, `INDEXER_EVIDENCE` |
| 3 | Production custody / Safe owners | Choose production deployer/bootstrap key, governance multisig/timelock signers, 2-of-3 Safe owners (independent keys, not on BaaLS host), and BaaLS relayer key | Fresh production keys; checkpoint Safe 2-of-3 distinct from submitter; submitter holds no oracle/relay authority (Option A); never reuse testnet Safe `0x8F62…192F` or retired exposed key | `scripts/deployCheckpointSafe.js`/Safe ops runbook, `SUBMITTER_ADDRESS`, on-chain role checks |
| 4 | Production infrastructure | Decide primary host (Dedi HDD RAID1 vs NVMe host), second indexer host/provider, backup/restore plan, alert channel | NVMe primary/second indexer for production full-history throughput; Dedi remains canary/ops unless benchmarked; wire `ALERT_WEBHOOK_URL` to a monitored channel | [`chrononode-local-rpc-cutover.md`](chrononode-local-rpc-cutover.md), [`monitoring/operations-monitor.md`](../monitoring/operations-monitor.md), `resurgence-monitor.timer` |
| 5 | Production full-history backfill | Budget time/disk for archive ingest from height `0` (not canary `980044`), activity SMT index, and 6 h clean cycle; verify guest ELF/program ID | Run after production deployment against the synced local Bitcoin Core; use `--expected-from 0 --confirm-complete`; keep canary evidence marked as canary only | `chrononode-cli ingest`/`index-activity`/`checkpoint-publish`, `scripts/createBackfillEvidence.js`, `BACKFILL_EVIDENCE` |
| 6 | Governance / timelock / vesting delegate | Decide production governance multisig/timelock signers and governance-controlled vesting delegate; adopt timelock delay >= 2 days | Use timelock `minDelay >= 172800s`; delegate `ResurgeVesting` to governance multisig/timelock (not bootstrap signer); carry forward testnet rehearsed roles cleanly | `scripts/proposeVestingDelegate.js`, `test/VestingDelegate.test.js`, `GOVERNANCE_DELEGATE` |
| 7 | Attested path signoff (Option A) | Governance adoption of `RES-MAINNET-ATTESTATION-001` after production deployment; choose secure evidence location for `ATTESTATION_SIGNOFF` | Keep type-5 attested/oracle claims disabled; zk v2 only; submitter relayer-only; verify no submitter oracle/relay roles on chain | [`attestation-signoff-resolution.md`](attestation-signoff-resolution.md), `scripts/proposeAttestationResolution.js`, `test/AttestationResolution.test.js`, `ATTESTATION_SIGNOFF` |
| 8 | Legal review + exit desk / buyback | Legal counsel review (including exit-desk fees/buyback/securities questions), sanctions oracle/allow-list policy, and whether to enable buyback at launch | Do not promise buyback or price source before a time-weighted (>=30 min) audited liquidity/price source exists; keep BuybackBurner capped and governance-configured; document sanctions policy | [`exit-desk-launch-values.md`](exit-desk-launch-values.md), [`exit-desk.md`](exit-desk.md), [`exit-desk-review.md`](exit-desk-review.md), legal signoff |
| 9 | Production tokenomics / DOGE | Confirm launch `maxBoostBps=10000`, native `0.25 RESURGE/s` bootstrap, claim caps, and whether/when DOGE is enabled | Keep BTC threshold at canary `10` and DOGE off (`dogeMin=0`) until audit, backfill, independent-indexer/challenge, and legal gates pass; then propose `262800` BTC / `2628000` DOGE separately | [`mainnet-readiness.md`](mainnet-readiness.md) gates 6/9, `scripts/minting/params.mainnet.js`, `checkMainnetReadiness.js` |
| 10 | Monitoring / incident response | Choose alert webhook/channel and on-call owner; confirm emergency pause/stop-rate governance runbook | Wire monitor webhook, alert on freshness/signer/nonce/mint-cap/supply invariant anomalies, and rehearse stop-rate/pause proposal | [`monitoring/operations-monitor.md`](../monitoring/operations-monitor.md), `scripts/monitorOperations.js`, `monitoring/` configs |

> **Production ChronoNode scaling note (2026-12-16):** the canary local-RPC checkpoint publisher
> recomputes the SMT root from ~1.3M leaves in ~2 min CPU and ~444 MiB RSS per publication
> (O(leaves × 256) hashing). That fits the 5-minute canary cadence, but full-history production
> indexing/proving must be benchmarked on the chosen host and may require an incremental/
> persistent SMT root cache or a larger CPU budget; include this in decision 4/5 and the audit
> scope before enabling production thresholds.

## Recommended next sequence (once decisions 1–4 are made)

1. Freeze audit commits and send [`audit-rfp.md`](audit-rfp.md); run legal review in parallel.
2. Acquire/provision production hosts; sync primary and independent unpruned Bitcoin Core nodes.
3. Deploy production hub + vesting with timelock >=2 days, transfer roles to governance, revoke
   deployer/bootstrap roles; deploy production Safe and wire BaaLS with fresh keys.
4. Full-history local-RPC archive/index from genesis; 6 h clean ingest/publisher/monitor cycle;
   produce production `BACKFILL_EVIDENCE`.
5. Produce signed two-indexer `INDEXER_EVIDENCE` (or challenge-window evidence), adopt Option A
   resolution (`ATTESTATION_SIGNOFF`), and delegate vesting votes.
6. Run `checkMainnetReadiness.js` with all evidence; only when it prints
   `mainnet-readiness: ALL GATES EVIDENCED` (exit 0), propose production thresholds and monitor.
