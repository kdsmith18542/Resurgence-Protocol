# Production decision register (mainnet blockers outside code)

> **Status: mainnet blocked; all rows below require a real decision/evidence before launch.**
> This register complements [`mainnet-readiness.md`](mainnet-readiness.md) and
> [`mainnet-launch-runbook.md`](mainnet-launch-runbook.md). It does not authorize any mainnet
> transaction. Never reuse the exposed retired key `0x2016…a447` or any testnet Safe owner/key.
>
> **Update 2026-12-17:** the zk dormancy bounty was removed from the protocol. The rows that only
> existed for it (the independent-indexer/challenge gate, the full-history checkpoint backfill and
> the zk thresholds) are marked retired; the checkpoint Safe and SMT publisher are no longer needed.
> A new decision is open: which legacy-coin claim path mainnet opens, since every remaining one
> needs a `DORMANCY_ORACLE_ROLE` holder (see [`mainnet-readiness.md`](mainnet-readiness.md)).

| # | Decision / gate | Inputs needed | Recommended default / path | Evidence / tooling |
|---|---|---|---|---|
| 1 | External audit firm + budget | Choose Solidity firm/team; confirm NDA/secure channel and fixed-fee quote | Single engagement covering the core Solidity scope plus remediation review; planned range ~$15k–$80k | [`audit-rfp.md`](audit-rfp.md), [`audit-scope.md`](audit-scope.md), `AUDIT_REPORT` |
| 2 | ~~Production gate above canary~~ | Retired 2026-12-17 with the zk dormancy bounty | — | — |
| 3 | Production custody | Choose production deployer/bootstrap key, governance multisig/timelock signers and BaaLS relayer key | Fresh production keys; submitter holds no oracle/relay authority (Option A); never reuse testnet keys or the retired exposed key | `SUBMITTER_ADDRESS`, on-chain role checks |
| 4 | Production infrastructure | Decide hosts, backup/restore plan, alert channel | Wire `ALERT_WEBHOOK_URL` to a monitored channel | [`monitoring/operations-monitor.md`](../monitoring/operations-monitor.md), `resurgence-monitor.timer` |
| 5 | ~~Production full-history backfill~~ | Retired 2026-12-17 with the zk dormancy bounty | — | — |
| 6 | Governance / timelock / vesting delegate | Decide production governance multisig/timelock signers and governance-controlled vesting delegate; adopt timelock delay >= 2 days | Use timelock `minDelay >= 172800s`; delegate `ResurgeVesting` to governance multisig/timelock (not bootstrap signer); carry forward testnet rehearsed roles cleanly | `scripts/proposeVestingDelegate.js`, `test/VestingDelegate.test.js`, `GOVERNANCE_DELEGATE` |
| 7 | Attested path signoff (Option A) | Governance adoption of `RES-MAINNET-ATTESTATION-001` after production deployment; choose secure evidence location for `ATTESTATION_SIGNOFF` | Keep type-5 attested/oracle claims disabled; no dormancy bounty; submitter relayer-only; decide which legacy-coin claim path (if any) mainnet opens; verify no submitter oracle/relay roles on chain | [`attestation-signoff-resolution.md`](attestation-signoff-resolution.md), `scripts/proposeAttestationResolution.js`, `test/AttestationResolution.test.js`, `ATTESTATION_SIGNOFF` |
| 8 | Legal review + exit desk / buyback | Legal counsel review (including exit-desk fees/buyback/securities questions), sanctions oracle/allow-list policy, and whether to enable buyback at launch | Do not promise buyback or price source before a time-weighted (>=30 min) audited liquidity/price source exists; keep BuybackBurner capped and governance-configured; document sanctions policy | [`exit-desk-launch-values.md`](exit-desk-launch-values.md), [`exit-desk.md`](exit-desk.md), [`exit-desk-review.md`](exit-desk-review.md), legal signoff |
| 9 | Production tokenomics | Confirm launch `maxBoostBps=10000`, native `0.25 RESURGE/s` bootstrap and claim caps | Use `scripts/minting/params.mainnet.js` (non-staking paths closed at launch) | [`mainnet-readiness.md`](mainnet-readiness.md), `scripts/minting/params.mainnet.js`, `checkMainnetReadiness.js` |
| 10 | Monitoring / incident response | Choose alert webhook/channel and on-call owner; confirm emergency pause/stop-rate governance runbook | Wire monitor webhook, alert on mint-cap/supply invariant anomalies, and rehearse stop-rate/pause proposal | [`monitoring/operations-monitor.md`](../monitoring/operations-monitor.md), `scripts/monitorOperations.js`, `monitoring/` configs |

## Recommended next sequence (once decisions 1–4 are made)

1. Freeze audit commits and send [`audit-rfp.md`](audit-rfp.md); run legal review in parallel.
2. Deploy production hub + vesting with timelock >=2 days, transfer roles to governance, revoke
   deployer/bootstrap roles; wire BaaLS as a relayer with fresh keys.
3. Adopt the Option A resolution (`ATTESTATION_SIGNOFF`) and delegate vesting votes.
4. Run `checkMainnetReadiness.js` with all evidence; only when every gate passes (exit 0), enable the
   claim policies governance has decided on, and monitor.
