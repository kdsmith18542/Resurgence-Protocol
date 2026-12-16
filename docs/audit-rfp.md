# Request for Proposals — Resurgence Protocol security audit

> **Status: RFP ready; no firm engaged and no audit performed yet.** This is the engagement
> request package for an external single-chain mainnet-readiness audit. It accompanies
> [`audit-scope.md`](audit-scope.md), which is the technical scope of record. Mainnet deployment
> remains blocked by the gates in [`mainnet-readiness.md`](mainnet-readiness.md).

## 1. Engagement summary

Resurgence Protocol is a Proof-of-Dormancy staking and dormancy-bounty protocol on Arbitrum,
written in Solidity with a UUPS upgradeable hub, an OZ Governor/Timelock governance stack, an
exit desk, and a checkpoint-anchored zk v2 claim path using an SP1 Groth16 verifier plus a
separate ChronoNode indexer and BaaLS checkpoint/submitter service. A bounded testnet canary is
live on Arbitrum Sepolia; **no mainnet contracts have been deployed**.

We are requesting fixed-fee proposals for:

1. **Core Solidity audit** (primary): all in-scope contracts in [`audit-scope.md`](audit-scope.md)
   §2, including upgrade/storage-layout safety, all mint/burn paths, governance/timelock authority,
   the exit desk, and the v2 claim verifier/controller/registry wiring.
2. **v2 off-chain / proof-path review** (required companion): the checkpoint-anchored sparse-proof
   flow across the Solidity verifier, the SP1 v2 guest/SMT (ChronoNode), the BaaLS checkpoint
   EIP-712/EIP-1271 signer and v2 submitter, and the ChronoNode activity index/checkpoint
   publisher. The mainnet decision is Option A: type-5 attested/oracle claims stay disabled and
   the BaaLS submitter is a relayer only.
3. **Optional remediation review** (quoted separately): re-review of fixes and a short retest
   after all accepted findings are addressed.

We are open to a single combined firm/team or a Solidity firm with a qualified zk/off-chain
subcontractor; please state clearly which party owns each workstream.

## 2. Scope and assets

Technical scope, line-counted contract inventory, mint/burn tables, invariants, acknowledged
risks, test coverage, and deployment verification are in [`audit-scope.md`](audit-scope.md).
Key scope notes:

- **Solidity:** `ResurgeToken`, `ResurgeVesting`, `RewardDistributor`, both staking pools,
  `DormancyRewardController`, `LegacyClaimRegistry`, `SP1DormancyVerifier` (v1),
  `SP1DormancyVerifierV2`, governance/timelock, staking pool manager, and the exit-desk contracts.
  Contracts in `audit-scope.md` §2 marked `Critical`/`High` are primary; mocks are listed only so
  no mock can reach production.
- **zk v2 / off-chain:** `SP1DormancyVerifierV2` (EIP-712 checkpoint signature, EIP-1271 branch,
  freshness/nonceLag, public-values binding), `LegacyClaimRegistry.submitZkDormancyClaimV2`,
  `DormancyRewardController.verifyZkProofV2`, the Rust SP1 guest/SMT code, ChronoNode activity
  index/checkpoint publisher, and BaaLS Safe-mode checkpoint feed + v2 submitter. See
  [`zk-plan-v2.md`](zk-plan-v2.md) and [`testnet.md`](testnet.md).
- **Option A boundary:** verify that the production policy keeps `DORMANCY_ORACLE_ROLE` and
  `RELAY_MINTER_ROLE` ungranted, type-5 claims disabled, and the BaaLS submitter non-authoritative
  (relayer only). Resolution draft: [`attestation-signoff-resolution.md`](attestation-signoff-resolution.md).
- **Out of scope unless quoted separately:** frontend, subgraph indexing logic, superseded
  LayerZero contracts, general operational hardening outside the trust boundary, and the
  third-party Safe v1.4.1 contracts themselves (their integration/EIP-1271 usage is in scope).

Available evidence for the engagement:

- Repository: <https://github.com/kdsmith18542/Resurgence-Protocol> (plus sibling ChronoNode and
  BaaLS repositories for the v2 path). Exact audited commit(s) will be frozen and recorded before
  kickoff.
- Local verification already run: Hardhat suite (682 passing, 2 pending), Foundry suite (69
  passing), `checkUpgrades`, `checkAuditRefs`, `verifyDeployedBytecode`, `auditLiveAuthority`,
  and `checkMainnetReadiness.js` (5 open failure lines with the final canary evidence; 7 without the evidence files; the script checks the automated subset — gate 9 tool outputs and raw ELF/cycle evidence are recorded separately). Evidence is in
  [`audit-scope.md`](audit-scope.md) §9 and [`testnet.md`](testnet.md).
- Off-chain/runtime verification (2026-12-16): ChronoNode `af3c704` (building on `77bcb1f`,
  through cutover fixes `221bd85`/`2b27f39`/`c34d9ba`/`db708fb`) workspace tests pass with both
  default features (290 tests) and `--features zkvm` (299 tests, including the SP1 integration
  suite), with fmt, clippy `-D warnings`, and the release `--features zkvm` build green; `cargo
  audit` exits 0 under 2 configured ignores with 20 warnings. The audit cleanup cleared 12 of 14
  ignored advisories; the last two are confined to the optional pinned SP1 3.4 proving stack,
  excluded from the default build but included in the production `--features zkvm` proving binary.
  BaaLS `33e29f4` (tests 176, fmt/clippy green, `cargo audit` 0 vulnerabilities/5 warnings) adds
  the `BAALS_ORACLE_SIGNER_PUBKEYS`/`oracle.oracle_signer_pubkeys` operator allowlist, configured
  on Dedi and prlt. Claim hardening (`f302d7b`) added timelock pause entrypoints and enforced
  `maxRewardPerClaim` on zk claims; the testnet upgrade executed `0xf57d7438…83f4` on 2026-12-16
  with `verifyDeployedBytecode` 10/10 and `auditLiveAuthority` 0 failures/3 warnings. Deployed ChronoNode/BaaLS release
  binaries require at most `GLIBC_2.39` and run on the Ubuntu 26.04 / glibc 2.43 Dedi and prlt
  hosts (ChronoNode `914972fb…d535`, BaaLS `bcb3d09a…b920` after the 2026-12-16 deploys). The
  local-Bitcoin-Core RPC cutover passed an isolated dry run (`index-activity` block 500000 =
  7,879 leaves), a mock v2 proof smoke test (tip 980310/root `0x3ce7aaee…16c10c`), and a clean
  6-hour follow cycle (`2026-12-15T19:47:51Z..2026-12-16T01:49:53Z`), closing the canary
  `980044..980350` two-indexer and backfill/ELF evidence (1,324,195 leaves, root
  `0x77e4039c…7b875`).
- Live testnet canary evidence: real non-mock Groth16 v2 claim, Safe-signed checkpoints
  (EIP-1271), freshness governance change, operations monitor, and signed two-indexer canary
  rehearsal. Testnet only; never treat testnet keys/funds as production.

## 3. Required proposal contents

Please include:

1. **Firm/team overview:** relevant Solidity and Rust/zk engagements, auditor CVs/roles, and any
   planned subcontractors. List conflicts of interest, if any.
2. **Technical approach:** how you will review the UUPS/governance authority surface, mint caps,
   exit-desk custody, EIP-1271/Safe signature handling, checkpoint freshness/replay rules,
   SP1 guest/SMT binding, and the Option A boundary. Identify any additional scope you believe is
   required.
3. **Deliverables:** written report with severity ratings and exploitability reasoning, code
   locations and concrete reproduction steps/PoCs, recommended fixes, an executive summary, and a
   remediation re-review/retest confirmation. Specify whether a private draft review is included
   before publication.
4. **Timeline and availability:** estimated calendar time from kickoff to draft and final report,
   availability for remediation review, and key milestones. State assumptions on team size and
   responsiveness.
5. **Fixed-fee quote:** itemized across (a) core Solidity, (b) v2 proof/off-chain path, and
   (c) remediation/retest. State valid-until date, payment schedule, and expense assumptions.
   Our planned budget range is approximately **$15k–$80k** depending on final scope and team;
   we welcome a phased quote if that improves coverage per dollar.
6. **Confidentiality and communications:** secure channel, vulnerability disclosure process,
   whether you require an NDA, and how you handle findings during the engagement. No production
   secrets will be shared; testnet-only keys and public source are available.
7. **Public credit:** whether we may publish that the audit was performed and link the final
   report; we will not publish unremediated findings before fixes land.

## 4. Evaluation criteria

Proposals will be evaluated on: demonstrable Solidity + governance/UUPS audit depth; real
Rust/SP1/zk-verification and off-chain checkpoint/EIP-1271 experience; quality of proposed
invariants and threat-model coverage; clear PoC and remediation deliverables; schedule; and
total fixed-fee value. Lowest price alone is not the deciding factor. We expect to select after
reviewing scope clarifications and a short call.

## 5. Logistics and contact

- Repository/package: [`audit-scope.md`](audit-scope.md), [`contract-reviews.md`](contract-reviews.md),
  [`mainnet-readiness.md`](mainnet-readiness.md), [`zk-plan-v2.md`](zk-plan-v2.md),
  [`testnet.md`](testnet.md).
- Contact: `grywrm1337@gmail.com` (subject prefix `Resurgence audit RFP`).
- Security disclosures before engagement: use the same contact privately; do not open a public
  issue for a suspected vulnerability.
- Scope freeze: the audited commit(s) will be tagged and recorded in the evidence package before
  kickoff; any in-scope code changes after kickoff require written scope agreement.
- Mainnet status: **not launched**. Testnet Arbitrum Sepolia canary only; production readiness
  still requires this audit plus the remaining gates in [`mainnet-readiness.md`](mainnet-readiness.md).

## 6. Pre-audit readiness checklist (project side)

Before sending invitations/freezing:

- [ ] Select audit firm/team and budget; confirm NDA/secure channel.
- [x] Freeze protocol commit and sibling ChronoNode/BaaLS commits; write them into the evidence
      package and update `audit-scope.md` if any code moved (candidate freeze record with exact
      commits, binaries, manifests, and evidence hashes is in `audit-scope.md` §10; tag/re-confirm
      at kickoff).
- [x] Confirm the `verifyDeployedBytecode`/`auditLiveAuthority` results against the frozen commit
      and include the deployment/address manifest for the testnet canary (10/10 active contracts,
      0 failures/3 expected warnings; manifests hashed in §10).
- [x] Keep all production thresholds off; do not deploy to mainnet until the report is accepted
      and every gate in `mainnet-readiness.md` is evidenced (current canary `btcMin=10`, `dogeMin=0`; readiness 5 external/production gates open).
