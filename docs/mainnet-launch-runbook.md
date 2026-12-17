# Mainnet launch runbook (blocked until gates pass)

> **Status: NOT READY.** This is the ordered launch procedure for when the gates in
> [`mainnet-readiness.md`](mainnet-readiness.md) are evidenced and the external audit is complete.
> Testnet-only scripts refuse mainnet; the hub/vesting/legacy L2/exit-desk deploy scripts
> require the explicit post-gate opt-in `ALLOW_MAINNET_DEPLOY=1` (vesting also requires explicit
> production addresses and a governance-controlled delegate), and
> `scripts/checkMainnetReadiness.js` exits non-zero until the automatic evidence gates pass.
> The readiness script checks a subset of the gates; claim-policy/relay-limit closure and gate 9's
> audit-authority/bytecode/upgrade/cargo/monitoring checks must also be run and recorded in
> [`mainnet-evidence-pack.md`](mainnet-evidence-pack.md). Nothing in this runbook authorizes
> a mainnet deployment today.
>
> **2026-12-17:** the zk dormancy bounty was removed, so the checkpoint Safe, SP1 verifier,
> ChronoNode backfill/indexer evidence and threshold steps that this runbook used to contain are
> gone. They are in git history if ever needed.

## 0. Preconditions (all required before any mainnet transaction)

- External audit report accepted (`AUDIT_REPORT`), findings fixed or accepted in writing, and
  `docs/audit-scope.md` updated with the audited commit + deployed evidence.
- Production parameters reviewed from `scripts/minting/params.mainnet.js`: native rate
  `0.25 RESURGE/s` bootstrap, `maxBoostBps=10000` (1x), explicit claim caps, and a scheduled
  rate-review/stop-rate proposal. Keep non-staking claim paths off at launch until their gates are
  evidenced.
- Dedi/chrononode/BaaLS binaries built and verified against the deployment host (glibc/target
  compatibility recorded).
- Custody ready: separate deployer/bootstrap key, governance timelock signers, and the BaaLS
  submitter key. Never reuse the exposed `0x2016…a447` key or a testnet key.

## 1. Deploy the hub and vesting

1. Deploy the hub with the production timelock floor (2 days) enforced by
   `scripts/lib/timelockDelay.js`; verify `getMinDelay() >= 172800`. Mainnet deployment requires
   the explicit post-gate opt-in (`ALLOW_MAINNET_DEPLOY=1`).
2. Deploy `ResurgeVesting` for the 990,000 premint, timelock-owned; transfer authority to the
   timelock/governance and revoke deployer roles. Mainnet requires `ALLOW_MAINNET_DEPLOY=1`,
   explicit `VESTING_TOKEN`/`VESTING_TIMELOCK`, and a deployed governance-controlled
   `VESTING_DELEGATE` distinct from the deployer signer (the script refuses mainnet otherwise).
3. Vote the governance vesting delegate (`ResurgeVesting.delegate(governanceDelegate)`) to a
   governance-controlled multisig/timelock — **not** the bootstrap signer. Record the proposal
   and tx; verify `ResurgeToken.delegates(vesting)`.

## 2. Wire BaaLS as a relayer

1. Keep the claim submitter (`BAALS_EVM_PRIVATE_KEY`) a distinct key/role. Supply its address as
   `SUBMITTER_ADDRESS` to the readiness check. Configure the ChronoNode operator pubkey allowlist
   (`BAALS_ORACLE_SIGNER_PUBKEYS` or `[oracle].oracle_signer_pubkeys`; comma-separated 32-byte hex
   keys) so `POST /api/v1/oracle/attest` rejects proofs with any other embedded `signer_pubkey`;
   keep the endpoint loopback-only, and on mainnet do not grant the attested submitter
   `DORMANCY_ORACLE_ROLE` (Option A below).
2. Do not grant `SP1_VERIFIER_ROLE` to anyone; it is deprecated and nothing checks it.

## 3. Keep the attested path closed

Adopt and record a governance decision (`docs/attestation-submitter-design.md` Option A) keeping
oracle-signed type-5 claims disabled on mainnet. With the bounty removed, every remaining
legacy-coin claim (owner-signed type 4, transfer and burn) needs a `DORMANCY_ORACLE_ROLE` holder, so
under Option A mainnet has no legacy-coin claim path until the claim route is decided. Use
`scripts/proposeAttestationResolution.js` (resolution text:
`docs/attestation-signoff-resolution.md`; preflight requires `SUBMITTER_ADDRESS` and refuses
attested/relay role holders and the retired exposed key). The proposal is record-only (a view
call); revoke/never grant `DORMANCY_ORACLE_ROLE` and `RELAY_MINTER_ROLE` on chain in separate
transactions, verify role holders/policies have no EOA holders, and save the adopted resolution
with real proposal/vote/queue/execute tx hashes as the `ATTESTATION_SIGNOFF` evidence file. The
readiness check validates the signoff text/syntax, checks that at least one signoff hash is an
executed governance/timelock transaction, and rebuilds every holder of the attested, relay and
deprecated SP1 roles from the role logs. It does not inspect claim policies or prove relay limits
are closed; record those readbacks in [`mainnet-evidence-pack.md`](mainnet-evidence-pack.md).
Do not enable
`DORMANCY_ORACLE_ROLE` or `RELAY_MINTER_ROLE` for a single EOA on mainnet.

## 4. (Retired) Backfill, index, and independent checkpoints

This step existed only for the zk dormancy bounty, which was removed on 2026-12-17.

## 5. Readiness gate — must print ALL GATES EVIDENCED

Set all evidence env vars and run from the protocol repo:

```bash
RPC_URL=<arbitrum-one-rpc> \
AUDIT_REPORT=/secure/audit-report.txt \
ATTESTATION_SIGNOFF=/secure/attestation-signoff.txt \
SUBMITTER_ADDRESS=<distinct BaaLS submitter> \
TOKEN_ADDRESS=<mainnet token> \
VESTING_ADDRESS=<mainnet vesting> \
REGISTRY_ADDRESS=<mainnet LegacyClaimRegistry> \
DISTRIBUTOR_ADDRESS=<mainnet RewardDistributor> \
NATIVE_POOL_ADDRESS=<mainnet native pool> \
DORMANCY_CONTROLLER_ADDRESS=<mainnet dormancy controller> \
TIMELOCK_ADDRESS=<mainnet timelock> \
GOVERNANCE_ADDRESS=<mainnet governor> \
GOVERNANCE_DELEGATE=<governance multisig/timelock> \
node scripts/checkMainnetReadiness.js
```

It must report `mainnet-readiness: ALL GATES EVIDENCED` (exit 0) before enabling claim
policies. It checks the audit report, that the registry and distributor implementations expose
none of the removed bounty functions, submitter separation, native boost/rate, dormancy caps,
timelock delay, vesting delegate, every attested/relay/SP1 role holder and the signoff adoption
tx. It does not run the audit/bytecode/upgrade/cargo/monitoring tools. Also record fresh
`auditLiveAuthority.js`, `verifyDeployedBytecode.js`, `checkUpgrades.js`, `checkAuditRefs.js`
and `cargo audit` outputs in [`mainnet-evidence-pack.md`](mainnet-evidence-pack.md).

## 6. Enable claim policies and monitor

1. Only after the gate check is green, run the separate governance proposal to set the claim
   policies (transfer/burn, and the owner-signed route once decided) and the published claim
   caps. Keep `maxBoostBps=10000` and `0.25/s` unless a separate budget vote changes them.
2. Monitor minted amounts per claim path (`scripts/monitorOperations.js`), pool rates vs. budget,
   and the scheduled rate-review/stop-rate proposal. Publish the live values and update
   `docs/economics.md`, `docs/tokenomics-review.md`, and `docs/testnet.md` evidence.
