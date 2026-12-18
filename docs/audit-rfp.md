# Request for Proposals — Resurgence Protocol security audit

> **Status: RFP ready; no firm engaged and no audit performed yet.** This is the engagement
> request package for an external single-chain mainnet-readiness audit. It accompanies
> [`audit-scope.md`](audit-scope.md), which is the technical scope of record. Mainnet deployment
> remains blocked by the gates in [`mainnet-readiness.md`](mainnet-readiness.md).
>
> **Revised 2026-12-17:** the zk dormancy bounty (checkpoint-anchored zk v2 claims, SP1 verifiers,
> ChronoNode prover and BaaLS checkpoint feed) is removed from the protocol, so the proof-path
> workstream is dropped from this request.

## 1. Engagement summary

Resurgence Protocol is a dead-token staking protocol on Arbitrum, written in Solidity with a UUPS
upgradeable hub, an OZ Governor/Timelock governance stack, an exit desk, and a Legacy Asset Claim
Engine for legacy-coin claims by people who control the coins (owner-signed, transfer-to-vault and
burn claims under on-chain policy and epoch caps). A bounded testnet canary is live on Arbitrum
Sepolia; **no mainnet contracts have been deployed**.

We are requesting fixed-fee proposals for:

1. **Core Solidity audit** (primary): all in-scope contracts in [`audit-scope.md`](audit-scope.md)
   §2, including upgrade/storage-layout safety, all mint/burn paths, governance/timelock authority,
   the exit desk, and the claim registry/controller wiring. The mainnet decision is Option A:
   type-5 attested/oracle claims stay disabled and the BaaLS submitter is a relayer only.
2. **Optional remediation review** (quoted separately): re-review of fixes and a short retest
   after all accepted findings are addressed.

If you propose a subcontractor for any part, state clearly which party owns each workstream.

## 2. Scope and assets

Technical scope, line-counted contract inventory, mint/burn tables, invariants, acknowledged
risks, test coverage, and deployment verification are in [`audit-scope.md`](audit-scope.md).
Key scope notes:

- **Solidity:** `ResurgeToken`, `ResurgeVesting`, `RewardDistributor`, both staking pools,
  `DormancyRewardController`, `LegacyClaimRegistry`, governance/timelock, staking pool manager, and the exit-desk contracts.
  Contracts in `audit-scope.md` §2 marked `Critical`/`High` are primary; mocks are listed only so
  no mock can reach production.
- **Removed before the audit:** the zk dormancy bounty (`submitZkDormancyClaimV2`,
  `verifyAndMint`, the SP1 verifiers). Their storage stays as deprecated slots; please confirm the
  upgrade keeps the storage layout safe and that claim type 8 is refused everywhere.
- **Option A boundary:** verify that the production policy keeps `DORMANCY_ORACLE_ROLE` and
  `RELAY_MINTER_ROLE` ungranted, type-5 claims disabled, and the BaaLS submitter non-authoritative
  (relayer only). Resolution draft: [`attestation-signoff-resolution.md`](attestation-signoff-resolution.md).
- **Out of scope unless quoted separately:** frontend, subgraph indexing logic, superseded
  LayerZero contracts, general operational hardening outside the trust boundary, and the
  third-party Safe v1.4.1 contracts themselves (their integration/EIP-1271 usage is in scope).

Available evidence for the engagement:

- Repository: <https://github.com/kdsmith18542/Resurgence-Protocol>. Exact audited commit(s) will be frozen and recorded before
  kickoff.
- Local verification already run after the bounty removal (2026-12-17): Hardhat suite (618
  passing, 2 pending), Foundry fuzz suites in CI, `checkUpgrades` and `checkAuditRefs`. Earlier
  live-testnet checks (`verifyDeployedBytecode`, `auditLiveAuthority`) predate the removal and must
  be re-run after the testnet upgrade. Evidence is in [`audit-scope.md`](audit-scope.md) §9 and
  [`testnet.md`](testnet.md).
- Testnet only; never treat testnet keys/funds as production.

## 3. Required proposal contents

Please include:

1. **Firm/team overview:** relevant Solidity engagements, auditor CVs/roles, and any
   planned subcontractors. List conflicts of interest, if any.
2. **Technical approach:** how you will review the UUPS/governance authority surface, mint caps,
   exit-desk custody, EIP-712 claim attestations and replay rules, and the Option A boundary. Identify any additional scope you believe is
   required.
3. **Deliverables:** written report with severity ratings and exploitability reasoning, code
   locations and concrete reproduction steps/PoCs, recommended fixes, an executive summary, and a
   remediation re-review/retest confirmation. Specify whether a private draft review is included
   before publication.
4. **Timeline and availability:** estimated calendar time from kickoff to draft and final report,
   availability for remediation review, and key milestones. State assumptions on team size and
   responsiveness.
5. **Fixed-fee quote:** itemized across (a) core Solidity and (b) remediation/retest. State valid-until date, payment schedule, and expense assumptions.
   Our planned budget range is approximately **$15k–$80k** depending on final scope and team;
   we welcome a phased quote if that improves coverage per dollar.
6. **Confidentiality and communications:** secure channel, vulnerability disclosure process,
   whether you require an NDA, and how you handle findings during the engagement. No production
   secrets will be shared; testnet-only keys and public source are available.
7. **Public credit:** whether we may publish that the audit was performed and link the final
   report; we will not publish unremediated findings before fixes land.

## 4. Evaluation criteria

Proposals will be evaluated on: demonstrable Solidity + governance/UUPS audit depth; quality of proposed
invariants and threat-model coverage; clear PoC and remediation deliverables; schedule; and
total fixed-fee value. Lowest price alone is not the deciding factor. We expect to select after
reviewing scope clarifications and a short call.

## 5. Logistics and contact

- Repository/package: [`audit-scope.md`](audit-scope.md), [`contract-reviews.md`](contract-reviews.md),
  [`mainnet-readiness.md`](mainnet-readiness.md), [`testnet.md`](testnet.md).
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
- [ ] Freeze the protocol commit again after the 2026-12-17 bounty removal and write it into the
      evidence package (`audit-scope.md` §10 holds the superseded 2026-12-16 record).
- [x] Upgrade the testnet canary to the bounty-removal implementations and re-run
      `verifyDeployedBytecode`/`auditLiveAuthority` (executed 2026-12-18 00:27 UTC, tx
      `0xe3814b11…c005`; 9/9 bytecode match, 0 failures/3 warnings; see `testnet.md`). Re-check
      against the frozen commit once it is chosen.
- [x] Keep all claim policies off on mainnet; do not deploy to mainnet until the report is accepted
      and every gate in `mainnet-readiness.md` is evidenced.
