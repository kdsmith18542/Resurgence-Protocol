# Mainnet readiness gates

> **Status: NOT READY for mainnet.** The Arbitrum Sepolia hub is a testnet rehearsal. This
> checklist is enforced in two layers: `node scripts/checkMainnetReadiness.js` fails closed on the
> on-chain/evidence subset it can check automatically, and the separate operational checks listed
> in gate 9 (and claim-policy/relay-limit closure) must be run and recorded by the operator in
> [`mainnet-evidence-pack.md`](mainnet-evidence-pack.md). The script is not a substitute for those
> manual checks. Mainnet deployment remains prohibited until every item is evidenced and audited.
>
> **2026-12-17: the zk dormancy bounty was removed.** Claim type 8 and its SP1 verifiers,
> checkpoint signer, indexer evidence and guest are no longer part of Resurgence, so the old
> gates 2–5 for that path are retired. In their place, gate 2 checks that the live registry and
> distributor implementations no longer expose any bounty entry point. The testnet hub was
> upgraded on 2026-12-18 00:27 UTC and passes that gate (see [`testnet.md`](testnet.md)). Open gates
> on the testnet: audit, `SUBMITTER_ADDRESS`, timelock delay, vesting delegate, the attested/relay
> role holders, and `ATTESTATION_SIGNOFF`.

## Decisions locked for mainnet

| Area | Decision | Why |
|---|---|---|
| Claim model | RESURGE is paid for legacy coins only to someone who controls them: owner-signed (type 4), transfer-to-vault and burn claims, under LACE policy. The zk dormancy bounty (type 8, first valid claim wins) was removed 2026-12-17 | Paying people who cannot show they own the coins is not the product; the registry now refuses type 8 |
| Claim submitter | BaaLS relayer key, separate from the bootstrap signer and never the exposed retired key | A relayer key that only forwards claims cannot mint by itself |
| CCIP / spokes | Off on mainnet until a separate spoke deployment, audit, and relay limits proposal; the fresh testnet hub now has a bounded Base Sepolia relay/CCIP rehearsal only | Pre-audit cross-chain contracts stay testnet-only |
| Vesting delegate | Governance-controlled multisig, not the bootstrap signer | Testnet signer casts 98.7% of votes; mainnet must not inherit that |
| Launch boost | `maxBoostBps=10000` (1x) until a budget explicitly reserves the 3x case (testnet executed 2026-12-14) | Avoids unbudgeted 94.6M/yr native worst case |
| Native bootstrap rate | `0.25 RESURGE/s` (7.884M/yr at 1x) with a scheduled review/rate proposal (testnet executed 2026-12-14) | Do not ship the 1/s deploy default |
| Attested oracle path | Option A selected 2026-12-14: keep type-5 attested/oracle claims disabled on mainnet; BaaLS submitter is relayer-only. With the bounty removed, every remaining legacy-coin claim needs `DORMANCY_ORACLE_ROLE` (type 4 through `submitLegacyClaim`, transfer/burn through an attestation signed by a role holder), so under Option A mainnet launches with no legacy-coin claim path until the claim route is decided. Governance adoption + `ATTESTATION_SIGNOFF` remain pending | Type-5 oracle EOA is a privileged mint path |

## Hard gates (all must pass)

1. **External security audit complete.** Solidity contracts and the BaaLS attestation/submitter
   path reviewed; findings fixed or accepted in writing. Provide `AUDIT_REPORT` path and update
   `docs/audit-scope.md`.
2. **Bounty removed on the live hub** (replaces the two-indexer gate, 2026-12-17). The script
   reads the `LegacyClaimRegistry` and `RewardDistributor` implementations from their EIP-1967
   slots and fails if either still exposes a zk dormancy bounty entry point (the selector list is
   `RETIRED_BOUNTY_SELECTORS` in `scripts/lib/readinessChecks.js`). Gate 8's role scan also fails
   if anyone besides the timelock holds the deprecated `SP1_VERIFIER_ROLE`. The
   `DormancyRewardController` is upgraded in the same proposal; its zk functions were only
   callable by the registry.
3. **Separate submitter key.** `SUBMITTER_ADDRESS` must be supplied and must be a distinct
   relayer key: not the zero address, not the bootstrap signer, and never the exposed retired key
   `0x2016…a447`. (The EIP-1271 checkpoint Safe this gate also covered was retired with the
   bounty.)
4. **Retired 2026-12-17** (checkpoint freshness for the removed bounty).
5. **Retired 2026-12-17** (indexer backfill and guest ELF for the removed bounty).
6. **Tokenomics governance.** `maxBoostBps=10000`, native rate `0.25/s` bootstrap (or an explicit
   published budget vote), claim caps set explicitly, and a stop-rate/rate-review proposal
   scheduled. `checkMainnetReadiness.js` reads the native pool's `maxBoostBps` and
   `rewardRatePerSecond` (overridable for a published vote via `EXPECTED_MAX_BOOST_BPS` /
   `EXPECTED_NATIVE_RATE_WEI`), checks the dormancy controller's epoch duration is in
   `1h..365d` and its wallet/chain/global caps are monotone. The script does not verify the
   vote/proposal schedule or non-zero caps; those and `docs/economics.md` /
   `docs/tokenomics-review.md` consistency are recorded operational checks in
   [`mainnet-evidence-pack.md`](mainnet-evidence-pack.md) §5.
7. **Vesting delegation.** `ResurgeToken.delegates(ResurgeVesting)` is the governance multisig or
   another governance-controlled delegate, **not** the bootstrap signer; vote concentration is
   documented. The readiness script requires the delegate to be a contract distinct from the
   bootstrap signer, and either the timelock itself or the explicit `GOVERNANCE_DELEGATE`
   address; it cannot prove independent ownership of a multisig.
8. **Attested path decision (Option A selected 2026-12-14).** Keep type-5 attested/oracle claims
   disabled on mainnet; the BaaLS submitter is relayer-only.
   Provide the governance-adopted resolution (`docs/attestation-signoff-resolution.md`) as
   `ATTESTATION_SIGNOFF`; the readiness check validates the resolution ID/clauses and completed
   adoption record (no template placeholders, at least one non-zero 32-byte tx/proposal hash,
   valid ISO adoption date) and also verifies the configured BaaLS submitter does not hold
   `DORMANCY_ORACLE_ROLE` on the registry/distributor or `RELAY_MINTER_ROLE` on the distributor.
   Since 2026-12-17 it also rebuilds **every** current holder of those roles, plus the deprecated
   `SP1_VERIFIER_ROLE` on the distributor, from
   `RoleGranted`/`RoleRevoked` logs since the contract's deployment block (`ROLE_SCAN_FROM_BLOCK`
   overrides) and fails on any holder but the timelock, and it requires at least one signoff hash
   to be a successful transaction sent to governance or the timelock on the hub chain. On the
   testnet canary this fails as intended: the BaaLS submitter `0x01DDa203…B6Bc` holds both roles
   because the attested path is on there. It does not inspect claim policies or prove relay
   limits are closed; those remain explicit operational checks to record in
   [`mainnet-evidence-pack.md`](mainnet-evidence-pack.md) §5/§7, and Option A tooling is a
   record-only proposal (it does not revoke roles). BaaLS `/api/v1/oracle/attest` now supports an
   operator-pubkey allowlist (`BAALS_ORACLE_SIGNER_PUBKEYS` / `[oracle].oracle_signer_pubkeys`);
   configure it (the testnet hosts are pinned) so only the expected ChronoNode key can submit.
9. **Operational checks.** Run and retain outputs of `auditLiveAuthority.js` (zero failures),
   `verifyDeployedBytecode.js` (matches the audited commit), `checkUpgrades.js` green, `cargo
   audit` for BaaLS (0 unignored vulnerabilities under the configured ignores), monitoring/alerts on
   minted amounts (`scripts/monitorOperations.js` + the host `resurgence-monitor.timer`, with
   `ALERT_WEBHOOK_URL` wired in production; see `monitoring/operations-monitor.md`), Dedi
   binary/glibc compatibility, and timelock `getMinDelay() >= 2 days`. `checkMainnetReadiness.js`
   checks only the timelock delay from this list. It does not run the other tools or check
   monitoring/glibc; those outputs are required evidence, collected in
   [`mainnet-evidence-pack.md`](mainnet-evidence-pack.md). (The script fails closed on a short
   timelock delay or a shared/exposed/zero submitter key.)
10. **No mainnet deployment before all gates.** Testnet-only scripts refuse mainnet; the
    hub/vesting/legacy L2/exit-desk deploy scripts require the explicit post-gate
    `ALLOW_MAINNET_DEPLOY=1` opt-in (vesting also requires explicit production addresses and a
    governance-controlled delegate), and the readiness script exits non-zero until evidence is
    supplied. Query `CHAIN=arbitrum`/`RPC_URL` explicitly for mainnet tools such as
    `auditLiveAuthority.js`.

See [`mainnet-launch-runbook.md`](mainnet-launch-runbook.md) for the ordered post-gate launch
procedure, [`mainnet-evidence-pack.md`](mainnet-evidence-pack.md) for the manual evidence
template, and [`production-decision-register.md`](production-decision-register.md) for the
external/custody/infrastructure decisions that must be resolved before launch.

## Evidence inputs and address overrides

`node scripts/checkMainnetReadiness.js` is read-only and requires `RPC_URL`. Evidence files:
`AUDIT_REPORT` and `ATTESTATION_SIGNOFF`; plus `SUBMITTER_ADDRESS`. Addresses default to the
current Arbitrum Sepolia hub and can be overridden with `TOKEN_ADDRESS`, `VESTING_ADDRESS`,
`REGISTRY_ADDRESS`, `DISTRIBUTOR_ADDRESS`, `NATIVE_POOL_ADDRESS`, `DORMANCY_CONTROLLER_ADDRESS`,
`TIMELOCK_ADDRESS`, `GOVERNANCE_ADDRESS` and `GOVERNANCE_DELEGATE`; `ROLE_SCAN_FROM_BLOCK`
overrides the first block of the role-holder scan.
