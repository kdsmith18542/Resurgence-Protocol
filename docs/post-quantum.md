# Post-quantum readiness plan

> **This is a plan for the application and key surfaces.** No application code in this repository
> implements a post-quantum signature verifier today. Host-level hybrid PQ SSH and PQ TLS are live
> on Dedi (see §3), and both APIs are loopback-bound behind Caddy.
>
> **Update 2026-12-17:** the zk dormancy bounty, and with it the SP1 Groth16 verification path
> (surface #4, roadmap rows 7 and 15), was removed from the contracts. Groth16 over BN254 is not
> post-quantum safe, so this removes a classical-only proof surface rather than weakening any PQ
> work. The PQ attestation-verifier plan in §4 is unchanged; where §4 describes the SP1 verifier
> as the existing swappable-address pattern, a new router would now be added fresh. Source line
> references in this document predate the removal.

Covers the open item in `TODO.md:116` ("hybrid post-quantum TLS and SSH on the frontend and servers,
swappable signature verifiers, a migration path for BaaLS attestations"). Current behaviour is cited
to source. Where an answer depends on a version that only exists on the box, the text says so and
gives the command rather than a number.

---

## 1. Where signatures and keys actually are

Signer identities are from `docs/role-check.md` (live testnet reads), not assumed.

| # | Surface | Where | What it authorises | If the key breaks | Timing |
|---|---|---|---|---|---|
| 1 | EIP-712 transfer-claim attestation, secp256k1 | `contracts/LegacyClaimRegistry.sol:356-359`; typehash `:30-32`; domain `:33-37`, `:348-352`; recovery `:374` | A whole `LegacyClaim` incl. `rewardAmount`, with `deadline` (`:362-364`, `:372`). Signer must hold `DORMANCY_ORACLE_ROLE` (`:375`); on testnet that is the rotated BaaLS EVMSubmitter EOA `0x01DD…B6Bc`, which holds the registry role; the old `0x2016…a447` key was exposed and is retired (`docs/role-check.md` §Key rotation). Submission is permissionless (`:287-297`), so the signature *is* the authority | Mint without dormancy. Capped by policy and auto-quarantine above `maxRewardPerClaim` (`:323-324`), campaign budget (`:381-387`), controller epoch caps (`contracts/DormancyRewardController.sol:295-302`) | **Forgery-now.** No store-now value: claims are public on-chain (`:144`) |
| 2 | ChronoNode ed25519 fields | `contracts/RewardDistributor.sol:478-488` (`signerPubkey` `:484`, `signature` `:485`) | Nothing. NatSpec: stored "for audit but access control is via msg.sender role" (`:468-469`); reverts unconditionally (`:487`) and is declared `view` (`:486`), so it cannot mint even without the revert | Nothing — dead path. Callers pass `ZeroHash` / `"0x"` (`scripts/liveNonEvmProof.js:100-101`) | None |
| 3 | BaaLS attestation blob, live path | `contracts/LegacyClaimRegistry.sol:279` — `bytes calldata /* baalsAttestation */`, discarded; trust is the caller role at `:280` | Nothing on-chain. No on-chain attestation envelope exists today | Nothing to forge here; forged off-chain attestation still needs an oracle-role key | None — this is the gap §5 fills |
| 4 | ~~SP1 Groth16 proof verification~~ (removed 2026-12-17) | `contracts/interfaces/ISP1DormancyVerifier.sol:9-19`; address `contracts/RewardDistributor.sol:112`, set `:546-549`, called `:520`; controller resolves live `contracts/DormancyRewardController.sol:263`, calls `:266` | One dormancy claim per `(chainId, wallet)` (`contracts/SP1Verifier.sol:171-173`), with chain, wallet, block range and recipient committed by the program (`:104-113`, `:164-168`) | No key involved. Soundness rests on pairing-based Groth16 plus the program ID (`:178`); Shor attacks discrete log generally, so a CRQC would be expected to break this too — that needs a cryptographer's review, and it is unaddressed in the repo | Forgery-now, ranked below #1: a forged proof must be *constructed*, and `verifyAndMint` has no epoch cap (`contracts/RewardDistributor.sol:491-493`) |
| 5 | Token permit (EIP-2612), secp256k1 | `contracts/ResurgeToken.sol:24`, `:51` | Approving RESURGE allowances | Drain approved balances | Forgery-now, bounded by nonce and deadline |
| 6 | Admin roles, timelock, multisig | `docs/role-check.md:42-47`, `:66-73`, `:81-87`; upgrades gated by `TIMELOCK_ROLE` (`contracts/ResurgeToken.sol:96`, `contracts/RewardDistributor.sol:569`, `contracts/LegacyClaimRegistry.sol:625`) | Code changes, role grants, verifier swaps | A CRQC recovers an EOA key from its public key and takes the role. There is **no multisig in the live role table yet** — holders are EOAs (`docs/role-check.md:42-47`, `:66-72`) | **Forgery-now, and it dominates**: it bypasses every cap |
| 7 | Other role-gated mint paths | `mintForRelay` needs `RELAY_MINTER_ROLE` + relay key (`contracts/RewardDistributor.sol:267`, `:272-274`); `mintForBridge` needs `authorizedBridges[msg.sender]` (`:346`); votes are `msg.sender` only (no `castVoteBySig` in `contracts/ResurgenceGovernance.sol`) | Bounded minting; governance | No signature surface — key compromise only | Key-compromise class, not PQ-specific |
| 8 | Frontend wallet connectors | `frontend/src/config/wagmi.ts:25-29` (injected, Coinbase Wallet, WalletConnect) | User-signed transactions | User keys, not protocol keys; the protocol cannot migrate them | Out of our control |
| 9 | TLS to the hosts and SSH to the VPS | Caddy on `40.160.34.83` (`hashhard-dedi`) serving `/var/www/resurge/` for `resurge.cc` (and the `resurge.baals.network` alias) (`agents.md:90-93`); deploy by `rsync` over SSH (`:66`); subgraph admin and IPFS over SSH tunnels (`:82-84`, `:94-95`) | Confidentiality of deploy traffic, env values, BaaLS/ChronoNode payloads (`:127-131`), subgraph admin | **Store-now-decrypt-later**: recorded sessions decrypt later. Includes operator keys and the legacy-address ↔ EVM-wallet link before it is published | SN-DL is happening now; mitigation is fixing it, not detecting it |

Two structural facts shape the rest: the EVM has no post-quantum verification precompile, so
"swappable verifier" always means a contract call; and the frontend is a static export
(`frontend/next.config.mjs:3`), so it terminates no TLS itself — the only levers are the terminator
and the client's group preferences.

## 2. Threat model and priorities

**A. Store-now-decrypt-later (confidentiality).** Matters only where traffic carries something secret
*and* still valuable later: SSH and the rsync channel (`agents.md:66`), the subgraph/IPFS tunnels
(`:82-84`, `:94-95`), BaaLS/ChronoNode payloads with legacy addresses and evidence (`:127-131`), env
values. It does **not** meaningfully include claim data: `LegacyClaim` records are public
(`contracts/LegacyClaimRegistry.sol:144`), so a recorded session reveals a link published on-chain
minutes later. Frontend RPC reads go to third-party endpoints from viem defaults
(`frontend/src/config/wagmi.ts:44-46`); that TLS is not ours.

**B. Forgery-now (authenticity).** Every on-chain authority in §1 is secp256k1 or a role check on an
address derived from it, and any EOA that has ever signed has published its public key. Ranked:

1. **Admin/timelock keys** (#6). One key can upgrade a UUPS implementation, swap the verifier, or grant
   itself `DORMANCY_ORACLE_ROLE`; no cap applies. The fresh testnet hub closed the retired hub's
   orphaned-timelock/deployer-role gaps (`docs/role-check.md`; `auditLiveAuthority` 0 failures) and
   vested the premint, so "the timelock can fix it" now holds on the rehearsal deployment. The
   production deployment must repeat those checks, and the `CANCELLER_ROLE`/proposer roles remain
   privileged governance surfaces to audit.
2. **The BaaLS EVMSubmitter key** (#1). Direct mint authority on the live path, capped but real; it also
   holds `RELAY_MINTER_ROLE` (`docs/role-check.md:85-86`).
3. ~~**SP1 path soundness** (#4).~~ Removed 2026-12-17 with the zk dormancy bounty.
4. **Permits** (#5). Narrow window, per-user, and the user owns the key.
5. **TLS/SSH** (§3). The only item already exposed to SN-DL, and the only one that needs neither an
   audit nor a governance vote — so it runs in parallel with everything above, not after it.

The ordering conclusion: fix keys and authority before adding new cryptography, and do the transport
work now because nothing blocks it.

## 3. Hybrid post-quantum TLS and SSH

No Caddyfile, `sshd_config` or Ansible is in this repository. Everything starts with a read-only
inventory, and every version-dependent statement is left to that check.

```bash
ssh hashhard-dedi 'cat /etc/caddy/Caddyfile; caddy version; openssl version; uname -a'
ssh hashhard-dedi 'sudo ss -ltnp'                  # what listens, and on which interface
ssh -Q kex                                      # client KEX list
ssh hashhard-dedi 'ssh -Q kex; ssh -Q key'         # server KEX and host-key lists
sudo sshd -T | grep -i kexalgorithms            # effective config, not the file on disk
openssl s_client -groups ? </dev/null 2>&1 | head -30   # local client: groups this OpenSSL knows
```

### 3.0 Measured on the host (2026-12-13)

The commands above were run against `hashhard-dedi` (`40.160.34.83`, the host that replaced
`198.71.49.148`). Results, so the two subsections below stop being conditional:

| Item | Measured | Consequence |
| --- | --- | --- |
| Server SSH | `OpenSSH_10.2p1 Ubuntu-2ubuntu3.8` | Knows both hybrid KEX families |
| Effective `sshd -T` KexAlgorithms | `mlkem768x25519-sha256,sntrup761x25519-sha512,sntrup761x25519-sha512@openssh.com,curve25519-sha256,…` | **Hybrid KEX is already first in the list — nothing to add** |
| Negotiated by default | `sntrup761x25519-sha512@openssh.com` | Deploys are **already** hybrid-PQ, from this workstation, with no config change |
| Workstation SSH | `OpenSSH_9.6p1` | Does not know `mlkem768x25519-sha256` (needs ≥ 9.9), so it falls back to `sntrup761` |
| Host OpenSSL | `OpenSSL 3.5.5` | ML-KEM capable |
| Caddy | `2.11.9` (official package, upgraded 2026-12-13) | **PQ-capable** — see §3.2 |
| TLS offered by Caddy | `TLS_AES_128_GCM_SHA256`, negotiated group `X25519MLKEM768` | Hybrid PQ by default |
| `X25519MLKEM768` offered to Caddy | **`Negotiated TLS1.3 group: X25519MLKEM768`** | PQ TLS is live on all Caddy sites |
| Public listeners | `baalsd` on `127.0.0.1:18080`, `chrononode-cli` on `127.0.0.1:18100` (rebound 2026-12-13); UFW also blocks both | **Done** — reachable only through Caddy |

Two conclusions change the plan:

- **§3.1 is already done on the server.** The `+mlkem768x25519-sha256,…` edit is unnecessary; the
  Debian/Ubuntu OpenSSH 10.x default ordering already prefers hybrid and the box negotiates
  `sntrup761x25519-sha512@openssh.com` by default. What remains is *client* coverage: anything older
  than OpenSSH 9.9 cannot use ML-KEM and silently settles for `sntrup761`. Both are PQ-hybrid, so
  this is a version-currency task, not a gap to close.
- **§3.2 is now done.** Caddy was upgraded from the Ubuntu 2.6.2 package to 2.11.9 from the official
  Caddy repository. `openssl s_client` reports `Negotiated TLS1.3 group: X25519MLKEM768` for
  `resurge.cc`, `subgraph.resurge.cc` and `chrono.resurge.cc`, while an explicit `-groups X25519`
  fallback still completes — so old clients are not locked out. The Caddyfile was unchanged.

**Done 2026-12-13 — loopback binding.** Both APIs had `0.0.0.0` hard-coded. BaaLS (`feat/api-bind-host`)
and ChronoNode (`feat/api-bind-host`) now read `BAALS_API_HOST` / `CHRONONODE_API_HOST` (an IP
address; unset keeps `0.0.0.0`). On dedi, systemd drop-ins
`/etc/systemd/system/{baalsd,chrononode-api}.service.d/bind-loopback.conf` set both to `127.0.0.1`.
Every Caddy site already proxied to `127.0.0.1`, and no remote client held a connection to either port.
After the restart, `ss` shows `127.0.0.1:18080` and `127.0.0.1:18100`. `baals.resurge.cc/health`,
`chrono.resurge.cc/health`, `chrono.baals.network/health` and the explorer API return 200. Direct
`40.160.34.83:18080`/`:18100` connections get no answer. The previous binaries are kept as
`/usr/local/bin/{baalsd,chrononode-cli}.bak-20261213-bind`. To roll back, remove the drop-ins, restore
the backups and restart.

**Addendum 2026-12-17:** `chrono.resurge.cc` now proxies `chrononode-resurge-api.service` on
`127.0.0.1:18102` (the Resurgence Bitcoin index in `/var/lib/chrononode-resurge`), not the legacy
`luckylode` API on `18100`; that legacy service remains bound to loopback for
`chrono.baals.network`. The new service also has `CHRONONODE_API_HOST=127.0.0.1`.

Record it in the ops runbook. If `ss` shows BaaLS on `18080` (`agents.md:127`) or the subgraph admin
port reachable on a public interface rather than through Caddy or an SSH tunnel, fix that first — it
outranks everything here.

### 3.1 SSH

Target: add hybrid KEX, never replace the defaults. In `/etc/ssh/sshd_config`, and (for the deploy
host only) under `Host hashhard-dedi` in `~/.ssh/config`:

```
KexAlgorithms +mlkem768x25519-sha256,sntrup761x25519-sha512@openssh.com
```

- The `+` prefix is the whole staging story: a peer that does not know an algorithm simply does not
  negotiate it, so old clients keep working. Using `=` instead locks older clients out, which is the
  usual way this change breaks a deploy.
- **A name the installed OpenSSH does not know stops `sshd` from starting.** Validate
  `sudo sshd -t && sudo systemctl reload sshd`, and drop any rejected name. The usable set depends
  entirely on the version on the box, so none is asserted here.
- Verify negotiation, not configuration:
  `ssh -o KexAlgorithms=mlkem768x25519-sha256 -v hashhard-dedi true 2>&1 | grep -i 'kex:'`.
- Residual risk, stated plainly: hybrid KEX protects the session key, not the server's identity. Host
  authentication stays Ed25519/ECDSA/RSA, so a future CRQC could still impersonate the host. PQ host
  keys are a `[WATCH]` item, not part of this plan.

### 3.2 TLS (Caddy in front of the static export and the subgraph proxy)

The hybrid group is negotiated from the TLS library's group list. In Caddy that comes from the Go
runtime the binary was built with; there is no Caddyfile directive this repo knows of that sets
key-exchange groups, and the deployed Caddyfile is not in the repo — so step one is `caddy version`
plus reading the config on the host. Do not assume the group exists because a recent Go has it.

If it is available, no config change is needed and the work is verification:

```bash
openssl s_client -connect resurge.cc:443 -tls1_3 -groups X25519MLKEM768 </dev/null 2>&1 | grep -Ei 'negotiated|temp key|error'
openssl s_client -connect resurge.cc:443 -tls1_3 </dev/null 2>&1 | grep -Ei 'negotiated|temp key'
```

The field reporting the negotiated group differs between OpenSSL builds; if the grep says nothing
useful, rerun without it and read the handshake block. A forced-group failure is a result, not proof of
absence — compare against the `-groups ?` list from the same client before concluding anything.

If the installed Caddy cannot, cost order: (1) upgrade the Caddy binary (the Caddyfile does not change);
(2) put a hybrid-capable terminator in front; (3) do SSH first and treat TLS as best-effort. Option 3 is
legitimate — SN-DL on the public site exposes public content, while SSH carries the secrets. Repeat for
`subgraph.resurge.cc` and `chrono.resurge.cc` (`agents.md:118-120`), separate site blocks.

**Measured on `hashhard-dedi`, 2026-12-13:** `caddy 2.11.9` after the upgrade; the service is configured by
`/etc/caddy/sites/resurge.cc.caddy` and `subgraph.resurge.cc.caddy`, both behind the shared
`/etc/caddy/Caddyfile`. Caddy 2.6.2 could not be configured into PQ support; 2.11.9 is built with a Go 1.24+ toolchain and
negotiates the hybrid group by default. The host OpenSSL is 3.5.5, so the probe below is real.

| Option | What it buys | Cost / risk | Verdict |
| --- | --- | --- | --- |
| **Upgrade Caddy to 2.10+ (Go 1.24+)** | Hybrid `X25519MLKEM768` on every Caddy site, no Caddyfile change; keeps one terminator and one certificate store | One package swap and a `systemctl restart caddy`; a few seconds of downtime on a host serving five projects | **Recommended.** Stage the binary, validate the config, use a short maintenance window |
| Newer terminator in front (Caddy 2.10 on :8443, nginx built with OpenSSL 3.5, HAProxy 3.x) | PQ from client to the new hop | Two TLS layers, two certificate stores, another failure domain; origin hop may still be classical | Only if the Caddy restart cannot be scheduled |
| CDN edge (Cloudflare or similar) | PQ between client and edge, DDoS/WAF | DNS/trust change, origin link still needs its own TLS; not self-hosted | Not optimal for a protocol front door |
| Rebuild Caddy 2.6.2 with Go 1.24 | Maybe picks up Go's TLS defaults | Unsupported old source on a new toolchain; no security updates; non-reproducible | Do not |
| Leave 2.6.2 | Nothing; clients fall back to X25519 | SN-DL risk continues | Only as a temporary state |

If a Caddyfile sets `curves` explicitly, keep `x25519mlkem768` in the list; setting the directive
replaces the defaults and silently removes the hybrid group. Caddy 2.10+ enables it by default, so the
least risky change is to not add a `curves` directive at all.

Safe upgrade shape (short window, rollback ready):

```bash
# On a workstation: fetch the official linux_amd64 tarball and its checksum, then copy it up.
scp caddy_2.10.x_linux_amd64.tar.gz hashhard-dedi:/tmp/
ssh hashhard-dedi
sudo cp /usr/bin/caddy /usr/bin/caddy-2.6.2.bak
sudo tar -xzf /tmp/caddy_2.10.x_linux_amd64.tar.gz -C /tmp caddy
sudo /tmp/caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile
sudo install -m 0755 /tmp/caddy /usr/bin/caddy
sudo systemctl restart caddy          # reload keeps the old binary running
caddy version
# From the host (OpenSSL 3.5.5) or a current Chrome:
openssl s_client -connect 127.0.0.1:443 -servername resurge.cc -groups X25519MLKEM768 </dev/null 2>&1 | grep -Ei 'temp key|negotiated|error'
```

The last command must report a hybrid temp key. If it fails, restore `/usr/bin/caddy-2.6.2.bak` and
restart. Do the same check for `subgraph.resurge.cc` and `chrono.resurge.cc`; a single Caddy process
serves all three.

Staging and monitoring:

- Hybrid groups are additive: keep the classical groups so clients that lack the hybrid one still
  connect. After any change, test one old client and one current browser.
- Caddy access logs do not record the negotiated group, so probe externally — a cron or uptime check
  running the `openssl s_client` line, alerting when the group is classical or the handshake fails.
- For SSH, drift-check `sudo sshd -T | grep -i kexalgorithms` against the intended string, plus a
  periodic forced-algorithm probe. `monitoring/` holds only Forta, Tenderly and Defender configs, so
  this lives in the ops runbook.

## 4. Swappable signature verifiers

### 4.1 The pattern the repo already uses

1. `RewardDistributor` holds a verifier **address**, not code: `ISP1DormancyVerifier public
   sp1DormancyVerifier` (`contracts/RewardDistributor.sol:112`), set under `TIMELOCK_ROLE` (`:546-549`).
2. The consumer resolves it **at call time** instead of caching it
   (`contracts/DormancyRewardController.sol:263`, `:266`), so a swap applies to the next claim with no
   redeploy of controller or registry.
3. The verifier rotates its inner verifier and program ID under `onlyOwner`
   (`contracts/SP1Verifier.sol:246`, `:270`); the NatSpec requires that owner to be the timelock and
   warns that a persistent EOA owner "would let a single key swap the verifier or program ID and forge
   dormancy attestations" (`:20-28`).

The interface is one function in 20 lines (`contracts/interfaces/ISP1DormancyVerifier.sol:9-19`), kept in
one file because duplicate declarations broke the build (`:6-8`). New interfaces should copy that shape.

### 4.2 Extending it to PQ without redeploying the registry

The live check is `_verifyBaalsAttestation` (`contracts/LegacyClaimRegistry.sol:365-378`): decode
`(deadline, signature)`, enforce the deadline, `ECDSA.tryRecover`, then `hasRole(DORMANCY_ORACLE_ROLE,
signer)` (`:374-375`). Target shape:

```solidity
interface IClaimAttestationVerifier {
    function schemeId() external view returns (bytes32);   // e.g. keccak256("ecdsa-secp256k1-v1")
    function verify(bytes32 digest, bytes calldata sig, bytes calldata pubkey) external view returns (bool ok, bytes32 keyId);
}
// Registry state, appended after existing storage (append-only convention: LegacyClaimRegistry.sol:627-631)
mapping(bytes32 schemeId => address verifier) public attestationVerifiers;  // timelock-set
mapping(bytes32 schemeId => bool enabled)      public attestationSchemeEnabled;
mapping(bytes32 keyId => bool authorised)      public attestationKeys;      // replaces hasRole for PQ
```

Two things that are easy to get wrong:

- **`hasRole` cannot survive unchanged.** ML-DSA has no address to grant a role to. Either the verifier
  returns a scheme-scoped 20-byte identifier the timelock has granted the role to, or the registry keeps
  the `attestationKeys` allowlist and skips `hasRole` for non-ECDSA schemes. Decide before any key
  exists, because it defines what "revoke the oracle key" means in an incident.
- **The router must recompute the digest**, exactly as `hashTransferClaim` does (`:356-359`). Accepting
  a caller-supplied digest lets an attacker submit one the verifier likes.

### 4.3 Version and domain tagging

Today's digest is EIP-712, name `LegacyClaimRegistry`, version `1` (`contracts/LegacyClaimRegistry.sol:33-37`),
domain over chain id and verifying contract (`:348-352`), struct hash over `TRANSFER_CLAIM_TYPEHASH`
(`:30-32`). That stops cross-chain and cross-contract replay; it does not stop cross-*scheme* replay,
because the scheme is not signed.

Rule: **the scheme identifier must be inside the digest.** Either bump `EIP712_VERSION_HASH` to `"2"`
and add `bytes32 schemeId` to the struct, or add the field to the typehash and keep version `1`. Both
change the struct hash, so both invalidate outstanding signatures — acceptable, because they are
deadline-bounded (`:372`). Carrying the scheme as a calldata sibling of the signature is not an option:
an unsigned scheme lets an attacker present a valid ECDSA signature as scheme `ml-dsa-65-v1`.

### 4.4 The dual-verify window

Two schemes enabled at once, both recorded. Code facts that decide the design:

- **Why the window is safe:** `getClaimId` hashes the claim fields but not the signature or the scheme
  (`:258-269`), and any previously seen claim id is refused (`:303-305`), so the same claim signed under
  a second scheme cannot mint twice.
- **Why you must not "fix" that:** adding the scheme to `getClaimId` would let one claim mint once per
  scheme. Leave `getClaimId` alone.
- **What is missing:** `LegacyClaimSubmitted` has no scheme field (`:195-201`). Add one plus a
  `schemeOfClaim` mapping, so every mint is attributable and the window's close is provable.

Refusing the old scheme is one timelock transaction — `attestationSchemeEnabled[ecdsa] = false` — which
is also the rollback, with no redeploy, because the registry only holds addresses.

### 4.5 Target the live path, not the dead one

`RewardDistributor.submitDormancyProof` is deactivated in code (`:487`) and its signature is `public
view ... onlyRole(DORMANCY_ORACLE_ROLE)` (`:478-488`); a `view` function cannot mint, so removing the
revert would not revive it — that needs a new implementation through the UUPS path (`:569`). The live
non-EVM path is `LegacyClaimRegistry` (`docs/role-check.md:149-155`). The wizard previously called
`submitLegacyClaim` (in the pre-2026-12-17 revision of `frontend/src/app/non-evm-claims/page.tsx`), which is
`onlyRole(DORMANCY_ORACLE_ROLE)` (`contracts/LegacyClaimRegistry.sol:280`), so a retail wallet could
not succeed through that call. As of 2026-12-17 the wizard no longer sends it and shows the
oracle/attestation limitation instead; `submitTransferClaim` (`:287-297`) is still not used by the
wizard. (The permissionless zk route was removed with the dormancy bounty the same day.) Decide which is the production route before building a verifier for it,
because supporting both doubles the audit surface for no benefit.

## 5. BaaLS attestation migration

Current state: on-chain the blob is discarded (`contracts/LegacyClaimRegistry.sol:279`) and authority is
the caller's role (`:280`); the ed25519 fields exist only in the dead distributor path
(`contracts/RewardDistributor.sol:484-485`) and are audit-only by design (`:468-469`). The envelope to
migrate is therefore **off-chain**, in the BaaLS and ChronoNode repositories that sit beside this one on
the build host:

- `baals/contracts/oracle-wasm/src/lib.rs:66-87` defines the real envelope, `DormancyProof`, with
  `version`, `chain_id`, `address`, `dormant_since_block`, `current_block`, `threshold_blocks`,
  `signer_pubkey`, `signature`, `evm_wallet`, `claim_type`, `confidence_tier`, `source_tx_hash`,
  `zk_proof` and `public_inputs`. `OracleAttestation` (`:89-105`) wraps it with BaaLS's own key and
  signature.
- `DormancyProof::canonical_message()` (`:107+`) already builds the signed byte string and *starts with
  the `version` field*, so the migration below extends an existing versioned format rather than
  inventing one.
- ChronoNode builds the on-chain public inputs in `chrononode/crates/chrononode-core/src/zkvm.rs:106`
  (it passes `proof.public_values` through unchanged) and the guest program lives at
  `chrononode/crates/chrononode-zkvm-program/src/main.rs`.

Confirm the deployed schema matches those files before relying on it: the host copy is authoritative
for what is actually running.

### 5.1 Envelope v2

```
version        "2"
scheme         "ed25519-v1" | "ml-dsa-65-v1" | "hybrid-ed25519+ml-dsa-65-v1"
keyId          hash of the signing key (rotation handle, not the key)
pubkey         the key itself, or a keyId resolved against a registry
domain         {name, version, chainId, registryAddress}   // must equal the on-chain EIP-712 domain
claimDigest    the digest the registry will compute (claim fields + scheme + deadline)
issuedAt       / deadline
signatures[]   {scheme, keyId, sig}; a hybrid envelope carries two signatures over the SAME digest
```

The single-digest rule is what makes "hybrid" mean anything: both signatures cover the same bytes, so a
verifier cannot be handed two messages. `domain` must be copied from the registry domain (`:348-352`),
not invented per service, or an attestation signed for one deployment becomes valid on another.

### 5.2 Adding an ML-DSA (or hybrid) signer

1. New key type in the BaaLS keystore, separate from the ed25519 operator key, with its own `keyId` and
   rotation procedure. Do not reuse ed25519 material. ChronoNode keeps signing the dormancy facts and
   BaaLS keeps counter-signing — only the proof mechanism changes (`agents.md:127-129`).
2. On-chain cost decides where verification happens. Verifying ML-DSA in EVM code is expensive, and no
   PQ verification library is vendored here (root `package.json` has no PQ crypto dependency). Either
   (a) verify ML-DSA off-chain in BaaLS and keep an on-chain ECDSA attestation over a digest committing
   to the ML-DSA signature and keyId, or (b) verify a zk proof of the ML-DSA signature, using a
   verifier-address indirection like the removed SP1 verifier's (deleted 2026-12-17, so it would be
   rebuilt for this purpose). (b) fits §4 and keeps on-chain verification
   cheap; (a) ships sooner but leaves the forgery surface where it is.

### 5.3 How the EVMSubmitter proves which scheme it used

The submitter passes `(schemeId, keyId, pubkey)` with the signature; the registry checks
`attestationSchemeEnabled[schemeId]` and the key allowlist, then records: a `schemeOfClaim[claimId]`
mapping (appended at `contracts/LegacyClaimRegistry.sol:631`) so an audit can answer "which scheme
minted this claim", and a scheme field on `LegacyClaimSubmitted` (`:195-201`) so the subgraph and
monitoring can attribute mints per scheme without tracing storage. Because `submitTransferClaim` is
permissionless (`:287-297`), those records are also the claimant's proof of PQ attestation.

### 5.4 Rollback

- **Shadow mode.** BaaLS stores ML-DSA/hybrid signatures for every attestation while the on-chain
  scheme is still ed25519; nothing mints under the new scheme. Compare acceptance and latency.
- **Dual-verify.** Enable both (§4.4); a faulty new verifier is recovered by disabling the scheme — one
  timelock transaction, no redeploy.
- **Retirement.** Disable `ed25519-v1` once nothing in flight needs it. Attestations carry a deadline
  (`contracts/LegacyClaimRegistry.sol:372`), so the cutoff is "deadline + margin", not a calendar date.
- **Failure to avoid:** retiring the old scheme while attestations are still only being signed under it.
  Guard with a monitored per-scheme attestation count, and refuse the retirement transaction while that
  count is non-zero.

## 6. Ordered roadmap with gates

| # | Item | Gate | Why here |
|---|---|---|---|
| 1 | Run the §3 inventory: `openssl`, `caddy`, `sshd`, `ssh -Q kex`, listening sockets | `[NOW]` | No code, no vote, no audit; every transport statement here depends on it |
| 2 | Add hybrid SSH KEX with `+`; `sshd -t` before reload; verify from two clients | `[NOW]` | Cheap, reversible, closes an SN-DL channel open today |
| 3 | Enable/verify hybrid TLS per hostname; if the Caddy build cannot, record the blocker and upgrade path | `[NOW]` | The static export (`frontend/next.config.mjs:3`) means nothing to change in the app |
| 4 | External probe for negotiated TLS group and SSH KEX drift | `[NOW]` | Silent regression is the failure mode; `monitoring/` does not cover it |
| 5 | Revoke the dead `DORMANCY_ORACLE_ROLE` on `RewardDistributor`; mark superseded scripts | `[NOW]` | `docs/role-check.md:149-155`; shrinks the forgery surface to the one live path |
| 6 | Hub timelock must hold `ResurgeToken` `TIMELOCK_ROLE`/`DEFAULT_ADMIN_ROLE` | `[BEFORE MAINNET]` | `docs/role-check.md:99-104`, gate `:184-187`; without it #9 has no authority path |
| 7 | ~~Confirm `SP1DormancyVerifier.owner()` is the timelock~~ (verifier removed 2026-12-17); move pause roles to a multisig | `[BEFORE MAINNET]` | `contracts/SP1Verifier.sol:20-28`; `docs/role-check.md:180-191` |
| 8 | Freeze the digest format (§4.3): scheme inside the signed payload | `[BEFORE MAINNET]` | Must be decided before any PQ attestation exists; changing later invalidates live signatures |
| 9 | Registry upgrade: router, scheme/key allowlists, `schemeOfClaim`, scheme in the event | `[POST-AUDIT]` | New mint path means new audit surface; `docs/audit-scope.md` §4 lists mint paths |
| 10 | Deploy a PQ verifier (direct or zk-proved) behind the router; testnet rehearsal with real ML-DSA keys | `[POST-AUDIT]` | The repo has no PQ verification code; unaudited surface |
| 11 | Envelope v2 in shadow mode → dual-verify → retire ed25519 | `[POST-AUDIT]` | Off-chain first, on-chain second; the reverse has no rollback |
| 12 | Rehearse rollback: disable the PQ scheme mid-window, confirm minting continues | `[POST-AUDIT]` | One tx to prove before it is needed |
| 13 | Browser/Go/OpenSSL hybrid-group rollout; Caddy updates; PQ host keys and certificates | `[WATCH]` | Vendor-dependent; hybrid KEX does not fix server authentication (§3.1) |
| 14 | EVM verification cost / any PQ precompile; PQ validation in the chosen multisig | `[WATCH]` | The desk's posture — a multisig that "can later move to post-quantum signature checks without redeploying the desk" (`docs/exit-desk-launch-values.md:66-68`) — holds only if its validation logic is upgradeable |
| 15 | ~~Cryptographer's review: does Groth16 soundness survive a CRQC?~~ | Closed | The SP1 path was removed 2026-12-17; only relevant again if option (b) in §5.2 uses a zk proof |

Hard ordering: #6 and #7 before #8 (a frozen digest with no authority to implement it is a dead
document); #11 after #9 (an envelope the registry cannot verify is just more data at rest).

## 7. Open questions

1. Which route is production for non-EVM claims — the role-gated `submitLegacyClaim`, the
   permissionless `submitTransferClaim` (`contracts/LegacyClaimRegistry.sol:287-297`)?
2. Does the oracle identity stay one key (`0x01DD…B6Bc`; the old `0x2016…a447` is retired), or become a threshold?
   A single ML-DSA key is still a single point of forgery if the host falls.
3. Direct on-chain ML-DSA verification or a zk proof of it? Decides whether the work lands in the
   verifier or the prover, and whether a claim's gas budget changes materially.
4. Is the scheme allowed to change without changing the claim id? §4.4 argues yes — confirm with the
   auditor, since it makes "the same claim" one claim across schemes.
5. Retention rule for retired keys: revoke in BaaLS, on-chain, or both? Both is safer; only the on-chain
   side is enforceable.
6. Which multisig, and does it support PQ validation? Neither vendor nor address is recorded here
   (`docs/role-check.md:180-191` states the requirement, not the implementation).
7. ~~Actual OpenSSH, Caddy/Go and OpenSSL versions? Is the BaaLS `18080` listener behind Caddy?~~
   **Answered 2026-12-13, see §3.0.** OpenSSH 10.2p1 (hybrid KEX already default), Caddy 2.6.2
   (no PQ TLS group — needs ≥ 2.10), OpenSSL 3.5.5. And no: `18080` and `18100` are bound to
   `0.0.0.0`, so they are directly on the internet, which is the open item that matters most.
