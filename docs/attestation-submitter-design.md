# Attested claim path — mainnet design note (work plan 3)

> **Status: PROJECT DECISION — OPTION A SELECTED (2026-12-14); GOVERNANCE ADOPTION PENDING.**
> This note is a design record, not audited. Mainnet gate 8 remains closed until governance adopts
> the resolution in [`attestation-signoff-resolution.md`](attestation-signoff-resolution.md). On
> the fresh testnet the attested path is enabled behind `DORMANCY_ORACLE_ROLE` held by BaaLS
> submitter `0x01DD…B6Bc` and the claim controller's epoch caps. That single EOA is a privileged
> mint authority and must not be carried to mainnet unchanged.
>
> **Update 2026-12-17:** the zk dormancy bounty was removed from the protocol, so Option A no longer
> has a zk path behind it. Under Option A as written, mainnet has no legacy-coin claim path: owner-
> signed type 4 and transfer/burn claims both need a `DORMANCY_ORACLE_ROLE` holder. Choosing how
> those open (for example Option B's bounded submitter for transfer/burn attestations) is an open
> decision.

## What exists today

- ChronoNode creates a `DormancyProof` for a watched address, optionally auto-submits it to BaaLS
  `POST /api/v1/oracle/attest`.
- BaaLS verifies the ed25519 signature over the canonical proof fields against the
  `signer_pubkey` embedded in the proof JSON, and when `oracle.oracle_signer_pubkeys` /
  `BAALS_ORACLE_SIGNER_PUBKEYS` is configured it rejects any signer not in that allowlist (an empty
  allowlist logs a warning and accepts any valid proof-internal signer). It then counter-signs an
  `OracleAttestation` with its ed25519 node key and stores it in oracle storage. The testnet
  Dedi/prlt instances pin the ChronoNode operator pubkey; keep the loopback endpoint private and do
  not carry the attested path to mainnet.
- BaaLS's EVMSubmitter loop (separate secp256k1 key) reads pending attestations and calls
  `LegacyClaimRegistry.submitLegacyClaim` (type 5, `PublicRpcEvidenceProof`). Its zk v1/v2
  submissions stop working once the bounty removal is deployed. The registry applies policy/epoch caps and mints via the controller. The attested
  path remains executable in code and uses a local legacy reward table; Option A ("relayer-only")
  is enforced by **not granting** `DORMANCY_ORACLE_ROLE`/`RELAY_MINTER_ROLE` and disabling policies,
  not by a separate BaaLS flag.
- The solver/claimant does not sign the attested path; the oracle key is trusted for the claim
  facts. This is why the attested path is a capped testnet canary, not a mainnet design.

## Mainnet options

### Option A — keep the attested path closed (selected 2026-12-14, revised 2026-12-17)

Keep `submitLegacyClaim` oracle-signed types (except owner-signed type 4 if governance enables it)
disabled on mainnet, and grant `DORMANCY_ORACLE_ROLE` to nobody at launch. Until 2026-12-17 this
option relied on the zk v2 dormancy bounty as the public claim path; that path is removed. With no
oracle-role holder, no legacy-coin claim can be made on mainnet until governance decides how
type-4 or transfer/burn claims are authorized.

### Option B — on-chain attested submitter with bounded role (only if type-5 claims are required)

If non-zk type-5 claims must stay available at mainnet:

1. Replace the single EOA with an audited submitter/attester contract or a 2-of-3 Safe; do not
   grant `DORMANCY_ORACLE_ROLE` to a hot wallet.
2. Have the submitter sign an EIP-712 `TransferClaim` digest (the registry already defines
   `TRANSFER_CLAIM_TYPEHASH`) and verify it on chain, or have BaaLS publish a signed attestation
   digest that the submitter contract verifies before calling the registry. Keep the ed25519
   operational signature as a second factor, not the sole authority.
3. Keep the independent epoch caps as the hard brake; publish per-epoch minted totals and a
   stop-role proposal. Prefer a per-chain policy cap explicitly voted in a governance proposal.
4. Do not allow the submitter to choose `rewardAmount`, `dormancySeconds`, `confidenceTier`, or
   `campaignId`; derive or constrain them from policy on chain.

## Non-negotiable constraints

- Never reuse the exposed key `0x2016…a447`.
- No mainnet deployment until the external audit and the production gate in
  [`mainnet-readiness.md`](mainnet-readiness.md) pass.
- Keep the dormant-asset custody rule: no claim path takes custody of someone else's dormant
  coins, and no reward goes to a claimant who cannot show they control the coins.
