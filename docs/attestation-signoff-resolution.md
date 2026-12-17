# Attestation path governance resolution (mainnet gate 8)

> **Status: PROJECT DECISION — OPTION A SELECTED (2026-12-14); GOVERNANCE ADOPTION PENDING.**
> **Revised 2026-12-17:** the zk dormancy bounty was removed from the protocol, so the resolution
> no longer names zk v2 as the public claim path. The operative rule is unchanged: the attested
> oracle and relay mint paths stay closed on mainnet. Which legacy-coin claim path mainnet opens
> (owner-signed type 4 and transfer/burn claims both need a `DORMANCY_ORACLE_ROLE` holder today) is
> an open decision; until governance makes it, mainnet launches with staking only.
> Mainnet readiness gate 8 remains open until governance formally adopts the resolution below.
> This document contains the exact resolution text to be adopted by governance after review. Do
> **not** save it as the `ATTESTATION_SIGNOFF` evidence file until the vote/proposal has actually
> been executed and the adoption record at the bottom is filled with real transaction hashes. Do
> not enable `DORMANCY_ORACLE_ROLE` or `RELAY_MINTER_ROLE` on mainnet in the meantime.

## Purpose

`LegacyClaimRegistry.submitLegacyClaim` currently authorises the attested (type-5) claim path
purely from the caller's `DORMANCY_ORACLE_ROLE`; the BaaLS ed25519 attestation blob is not
verified on chain. On the testnet canary that role is held by a single hot BaaLS submitter EOA
with epoch caps. That is not acceptable as a mainnet trust model. Work plan 3 proposes either
on-chain attestation verification or keeping the path closed; the recommended decision is
Option A in [`attestation-submitter-design.md`](attestation-submitter-design.md): keep the
attested path disabled on mainnet. (Until 2026-12-17 Option A also made the zk v2 dormancy bounty
the public claim path; the bounty has since been removed.)

## Proposed resolution text

> **Resurgence Protocol Mainnet Claim-Path Resolution — No Dormancy Bounty; Attested Path Disabled**
>
> **Resolution ID:** RES-MAINNET-ATTESTATION-001
>
> **Whereas** the zk dormancy bounty (a reward to the first valid claim on a dormant wallet, with
> no proof of ownership) was removed from the protocol on 2026-12-17, and RESURGE is paid for
> legacy coins only under the Legacy Asset Claim Engine policy;
>
> **Whereas** the legacy type-5 attested path (`submitLegacyClaim` with
> `DORMANCY_ORACLE_ROLE`) authorises claims from an off-chain BaaLS attestation and does not yet
> verify that attestation on chain, so a single oracle EOA would be a privileged mint authority;
>
> **Whereas** enabling that path on mainnet requires the separate on-chain attestation/submitter
> contract design, audit, and bounded-role review in work plan 3, which are not complete;
>
> **Now therefore, the governance of Resurgence Protocol resolves:**
>
> 1. **Adopt Option A** of `docs/attestation-submitter-design.md` for the mainnet launch:
>    no dormancy bounty is part of the protocol, and the attested oracle path stays closed.
>    Owner-signed type-4 and transfer/burn claims are separate paths and may be enabled only by a
>    later explicit governance act.
> 2. **Keep the attested oracle/relay paths disabled on mainnet.** The production
>    `LegacyClaimRegistry`/`RewardDistributor` must not grant `DORMANCY_ORACLE_ROLE` or
>    `RELAY_MINTER_ROLE` to the BaaLS submitter, to any EOA, or to any other account at launch.
>    Type-5 claims must remain disabled in every source chain's claim policy.
> 3. **Separate relayer from authority.** The BaaLS submitter is a gas-paying relayer and
>    BaaLS API operator only. It must hold no attestation authority and must never reuse the
>    exposed retired key `0x2016…a447`. Because the relayer holds no claim authority, governance
>    may rotate or replace it without changing claim validity.
> 4. **No type-5 enablement without a new vote.** Any future proposal to enable the attested path
>    must link the audited on-chain verification/submitter design, constrain reward and caps on
>    chain, remove single-EOA authority, and disclose the risk acceptance. Until then the path
>    stays closed.
> 5. **Readiness evidence.** The mainnet readiness check must verify on chain that the submitter
>    holds no `DORMANCY_ORACLE_ROLE` on the registry/distributor and no `RELAY_MINTER_ROLE` on
>    the distributor, and the adopted resolution text plus vote/transaction record below is the
>    `ATTESTATION_SIGNOFF` evidence file for gate 8.
>
> **Adopted by:** _<governance proposal id / Safe resolution reference>_
> **Vote / execution transactions:** _<propose tx, vote tx, queue tx, execute tx>_
> **Date (UTC):** _<adoption timestamp>_

## Adoption procedure (to be completed only after all other gates are ready)

1. Freeze the audited commit and confirm production contract addresses. Verify on chain that
   `DORMANCY_ORACLE_ROLE` and `RELAY_MINTER_ROLE` are not held by the submitter or any EOA.
2. Put the resolution to governance. Proposal tooling is
   `scripts/proposeAttestationResolution.js` (helper `scripts/lib/attestationResolution.js`,
   local execution rehearsal in `test/AttestationResolution.test.js`):
   - `STEP=propose|vote|queue|execute` uses the standard governance flow; `SUBMITTER_ADDRESS` is
     required and preflight refuses if that address still holds `DORMANCY_ORACLE_ROLE` on the
     registry/distributor, `RELAY_MINTER_ROLE` on the distributor, or is the exposed retired key
     `0x2016…a447`.
   - OpenZeppelin Governor rejects zero-target proposals, so the proposal carries a
     zero-state-effect `ResurgenceToken.totalSupply()` view call as its record anchor; the exact
     resolution text is in the proposal description alongside `RES-MAINNET-ATTESTATION-001`.
   - Do not run it against the testnet canary while the attested path is intentionally enabled
     (its submitter holds the roles and preflight will refuse); use it for the production
     deployment after its own preflight checks pass. Mainnet requires
     `ALLOW_MAINNET_GOVERNANCE=1`.
   Record the proposal id, vote result, and executed transaction hashes on chain, and re-read the
   role holders. If the governance action includes revoking roles, record those tx hashes too.
3. Copy the adopted resolution text with the completed adoption record into the secure evidence
   location passed as `ATTESTATION_SIGNOFF` (for example
   `/secure/attestation-signoff-mainnet.txt`). Do not commit secrets or fake evidence. The
   readiness checker validates the evidence file (not just non-empty): it requires
   `RES-MAINNET-ATTESTATION-001` and the required Option A clauses, a completed `Adopted by`
   field, a `Vote / execution transactions` field with at least one non-zero 32-byte tx/proposal hash,
   a valid ISO `Date (UTC)`, and rejects template placeholders (`_<...>_`) or drafts. These checks
   started syntactic; since 2026-12-17 the readiness check also requires a listed hash to be an
   executed governance/timelock transaction on chain and rebuilds every holder of the attested,
   relay and SP1 roles from the role logs. It still does not read claim policies. Keep the tx evidence and
   explorer/role-check output with the secure record.
4. Run `checkMainnetReadiness.js` with `ATTESTATION_SIGNOFF` and `SUBMITTER_ADDRESS`; confirm the
   script passes the attested-role and signoff checks. Gate 8 can only be marked done after that.

## Current gate status

- Testnet canary: attested path is intentionally enabled behind the rotated BaaLS submitter
  `0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc` with 10k/wallet, 20k/chain, 50k global caps per
  epoch; this is a testnet rehearsal, not a mainnet model.
- Mainnet: **gate 8 open**. No production deployment exists; no `ATTESTATION_SIGNOFF` file has
  been created by this draft.
