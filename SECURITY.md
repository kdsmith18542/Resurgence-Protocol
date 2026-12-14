# Security policy

## Reporting a vulnerability

Please report suspected vulnerabilities **privately** to `grywrm1337@gmail.com` with the subject
prefix `Resurgence security`. Include the affected repository/contract or component, impact,
reproduction steps or proof-of-concept, and any suggested mitigation. Do not open a public issue
or publish details before a fix or coordinated disclosure is agreed.

We aim to acknowledge reports within a few business days and will coordinate remediation and
disclosure with the reporter. This is a pre-mainnet project; please be especially careful not to
trigger live-fund losses or disrupt testnet/public services while testing. Good-faith research
against our own testnet and local forks is welcome; do not test third-party systems.

## Scope

In scope for the protocol/reporting program (see [`docs/audit-scope.md`](docs/audit-scope.md) and
[`docs/audit-rfp.md`](docs/audit-rfp.md)):

- Solidity contracts in this repository, including the UUPS hub, staking pools, reward minting,
  claims/oracle and checkpoint-anchored zk v2 verifier/controller paths, governance/timelock, and
  the exit desk.
- The v2 off-chain path in the sibling ChronoNode and BaaLS repositories: SP1 guest/SMT, activity
  index and checkpoint publisher, BaaLS checkpoint EIP-712/EIP-1271 signing and submitter logic.
- Deployment/authority configuration that affects the trust boundary.

Out of scope: frontend UI, public subgraph indexing logic, third-party Safe contracts themselves,
and social engineering/phishing. Do not reuse or publish exposed/retired testnet keys.

## Rewards

A bug bounty program is planned after the external audit completes; see
[`docs/security-checklist.md`](docs/security-checklist.md) and `README.md`. Reports received before
the program launches will still be triaged privately.
