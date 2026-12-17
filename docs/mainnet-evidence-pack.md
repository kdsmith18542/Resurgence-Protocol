# Mainnet evidence pack (template)

> **Status: template — no mainnet deployment exists.** Fill this in for the production
> deployment before enabling any claim policy. `scripts/checkMainnetReadiness.js` covers the
> automated subset of the gates in [`mainnet-readiness.md`](mainnet-readiness.md); this pack holds
> the **operational checks that stay manual**, each with the command/output or artifact that proves
> it. Keep raw evidence in a private, access-controlled location and record only paths, hashes and
> summaries in the shared copy. Never paste private keys or RPC credentials here.

Recommended location for the completed copy: `docs/mainnet-evidence-pack.md` on the frozen
production commit (or a private evidence bundle referenced from the audit package). Every row
needs a result, a dated output, and the operator/reviewer who checked it.

## 0. Automated gate output (baseline)

| Check | Command / input | Result | Artifact (path + sha256) | Date / operator |
|---|---|---|---|---|
| Readiness script exits 0 | `RPC_URL=<arbitrum-one-rpc> AUDIT_REPORT=... ATTESTATION_SIGNOFF=... SUBMITTER_ADDRESS=... TOKEN_ADDRESS=... VESTING_ADDRESS=... REGISTRY_ADDRESS=... DISTRIBUTOR_ADDRESS=... NATIVE_POOL_ADDRESS=... DORMANCY_CONTROLLER_ADDRESS=... TIMELOCK_ADDRESS=... GOVERNANCE_DELEGATE=... node scripts/checkMainnetReadiness.js` | `mainnet-readiness: ALL GATES EVIDENCED` (exit 0) |  |  |

## 1. External audit and scope freeze (gates 1, 10)

- [ ] `AUDIT_REPORT`: path, sha256, firm/engagement date, final report covers the Solidity
      contracts and the BaaLS attestation/submitter path.
- [ ] Findings fixed or accepted in writing; remediation re-check recorded.
- [ ] Frozen commits/trees for the protocol and BaaLS match
      [`audit-scope.md`](audit-scope.md) §10; mainnet bytecode was built from that commit.
- [ ] `ALLOW_MAINNET_DEPLOY=1` was used only after this pack was complete; deploy tx hashes and
      deployment manifest are recorded in `deployments/`.

## 2. Bounty removed on the live hub (gate 2)

The readiness script reads the `LegacyClaimRegistry` and `RewardDistributor` implementations from
their EIP-1967 slots and fails if either exposes a retired bounty selector.

- [ ] Record both implementation addresses, the script's PASS lines, and the
      `verifyDeployedBytecode.js` match for the same implementations.
- [ ] Record the role-log scan showing no holder of the deprecated `SP1_VERIFIER_ROLE` besides the
      timelock.

## 3. Submitter custody and BaaLS configuration (gates 3 and 8)

- [ ] **Submitter separation.** Confirm `SUBMITTER_ADDRESS` is a fresh relayer-only key, not the
      bootstrap signer or the retired exposed key, and holds no
      `DORMANCY_ORACLE_ROLE`/`RELAY_MINTER_ROLE`/other privileged role. Record the readiness
      script output and the role-scan block range used.
- [ ] **BaaLS configuration evidence.** Operator-pubkey allowlist is set
      (`BAALS_ORACLE_SIGNER_PUBKEYS` / `[oracle].oracle_signer_pubkeys`), BaaLS listeners are
      loopback-only, and a non-allowlisted proof is rejected (HTTP 400). Record the sanitized
      config and test result.

## 4. Monitoring (gate 9)

- [ ] Operations monitor is running on the production host (`scripts/monitorOperations.js`,
      timer/service), `ALERT_WEBHOOK_URL` is wired to a monitored channel, and a test alert was
      delivered. Record sanitized timer status and alert receipt.
- [ ] Monitoring covers minted-supply invariants, per-path minted amounts and the scheduled
      rate-review/stop-rate proposal.

## 5. Tokenomics and claim-policy closure (gates 6 and 8)

- [ ] Governance readback matches the published parameters: native `maxBoostBps=10000`, native
      `rewardRatePerSecond=0.25 RESURGE/s` (or a published budget vote), dormancy
      `epochDuration` in `1h..365d`, wallet/chain/global caps monotone and non-zero. Record the
      proposal IDs/txs for these values and the scheduled rate-review/stop-rate proposal.
- [ ] `docs/economics.md`, `docs/tokenomics-review.md` and `docs/minting-parameters.md` agree with
      the live values; claim policies stay off until every gate passes.
- [ ] **Claim-policy closure.** For every chain key (`bitcoin`, `dogecoin`, etc. and the default
      policy), record `claimPolicyConfigured` and `claimPolicies(key)` (enabled, allowed claim
      types, thresholds/reward caps as applicable). Confirm type-5 attested/oracle claims are
      disabled and claim type 8 (the retired bounty) is refused. Note: the readiness script does
      not inspect claim policies.
- [ ] **Relay / bridge limit closure.** Record `RewardDistributor.maxRelayMintPerTx`,
      `maxRelayMintPerPeriod`, `relayPeriodDuration` (any zero value disables relay minting) and
      confirm `authorizedRelaySenders` / `authorizedBridges` have no production entries while the
      attested/oracle/relay paths are closed under Option A. Cross-check
      `LegacyClaimRegistry.DORMANCY_ORACLE_ROLE` and `RewardDistributor.RELAY_MINTER_ROLE` holders
      are timelock-only from the role-log scan.

## 6. Vesting delegate and governance (gate 7)

- [ ] `ResurgeToken.delegates(ResurgeVesting)` is the governance-controlled multisig/timelock (or
      explicit `GOVERNANCE_DELEGATE`), not the bootstrap signer; record the delegation proposal/tx
      and vote-concentration calculation.
- [ ] Timelock `getMinDelay() >= 172800`, governance/timelock role holders and `CANCELLER_ROLE`
      holder verified on chain.

## 7. Attestation signoff adoption (gate 8)

- [ ] `ATTESTATION_SIGNOFF` path + content matches
      [`attestation-signoff-resolution.md`](attestation-signoff-resolution.md)
      (`RES-MAINNET-ATTESTATION-001`, completed adoption record, valid ISO date).
- [ ] At least one signoff hash is a successful transaction sent to governance or the timelock on
      the hub chain; record the proposal/vote/queue/execute tx hashes and block numbers, plus the
      on-chain role-log scan showing only the timelock holds attested/relay roles.
- [ ] If Option A roles are revoked on chain rather than never granted, record those revocation
      txs separately from the record-only resolution view call.

## 8. Operational audit tools and production host (gate 9)

Run and retain the full outputs (command, commit, block, date, stdout/stderr):

- [ ] `node scripts/auditLiveAuthority.js` — zero failures (warnings documented).
- [ ] `node scripts/verifyDeployedBytecode.js` — active in-scope contracts match the audited
      commit.
- [ ] `npx hardhat run scripts/checkUpgrades.js` — green, including all deployed UUPS proxies
      (record storage-layout baselines for any proxy deployed outside the OZ plugin).
- [ ] `node scripts/checkAuditRefs.js` — green on the frozen commit.
- [ ] `cargo audit` for BaaLS (the protocol's sibling repo) — 0 unignored
      vulnerabilities under configured ignores; record sibling commits.
- [ ] Dedi/production binary + glibc compatibility check: `ldd --version` / max `GLIBC_*` symbol
      ceiling vs. built binary; binary sha256 matches deployment record.
- [ ] Host/network hardening: TLS/SSH negotiated groups and key rotation recorded per
      [`post-quantum.md`](post-quantum.md); no testnet keys or retired exposed key
      `0x2016…a447` reused.

## 9. Legal and remaining external decisions

- [ ] Legal review completed and recorded (including exit-desk fee buyback/burn securities
      question); sanctions oracle/allow-list decision documented.
- [ ] Audit engagement and bug bounty plan recorded; production tokenomics decision signed off
      in [`production-decision-register.md`](production-decision-register.md).
- [ ] Final reviewer sign-off table: each section above has a named reviewer and date; any open
      exception is written down and accepted before any claim policy is proposed.
