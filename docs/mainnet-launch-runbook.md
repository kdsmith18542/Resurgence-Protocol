# Mainnet launch runbook (blocked until gates pass)

> **Status: NOT READY.** This is the ordered launch procedure for when the gates in
> [`mainnet-readiness.md`](mainnet-readiness.md) are evidenced and the external audit is complete.
> Testnet-only scripts refuse mainnet; the hub/vesting/legacy L2/exit-desk deploy scripts
> require the explicit post-gate opt-in `ALLOW_MAINNET_DEPLOY=1` (vesting also requires explicit
> production addresses and a governance-controlled delegate), and
> `scripts/checkMainnetReadiness.js` exits non-zero until the automatic evidence gates pass.
> The readiness script checks a subset of the gates; gate 9's audit-authority/bytecode/upgrade/
> cargo/monitoring/ELF checks must also be run and recorded. Nothing in this runbook authorizes
> a mainnet deployment today.

## 0. Preconditions (all required before any mainnet transaction)

- External audit report accepted (`AUDIT_REPORT`), findings fixed or accepted in writing, and
  `docs/audit-scope.md` updated with the audited commit + deployed evidence.
- Production parameters reviewed from `scripts/minting/params.mainnet.js`: native rate
  `0.25 RESURGE/s` bootstrap, `maxBoostBps=10000` (1x), explicit claim caps, and a scheduled
  rate-review/stop-rate proposal. Keep non-staking claim paths off at launch until their gates are
  evidenced.
- Dedi/chrononode/BaaLS binaries built and verified against the deployment host (glibc/target
  compatibility recorded).
- Custody ready: separate deployer/bootstrap key, governance timelock signers, production
  checkpoint Safe owners (2-of-3, independent keys not on the BaaLS host in production), and
  BaaLS submitter key. Never reuse the exposed `0x2016…a447` key or a testnet Safe key.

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

## 2. Deploy the production checkpoint Safe and wire BaaLS

1. Deploy (or select) a Safe v1.4.1 2-of-3 with the compatibility fallback handler
   (`0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99`) and owners held independently of the submitter.
   Record the Safe address, owners, threshold, and deployment tx in `deployments/`.
2. Configure BaaLS in Safe mode:
   - `BAALS_CHECKPOINT_SAFE_ADDRESS=<Safe>`
   - `BAALS_CHECKPOINT_SAFE_OWNER_KEYS=<at least two owner keys, never the submitter key>`
   - `BAALS_CHECKPOINT_VERIFIER=<SP1DormancyVerifierV2>`
   - `BAALS_CHECKPOINT_CHAIN_ID=42161`
   - Remove `BAALS_CHECKPOINT_PRIVATE_KEY` from the service environment.
3. Keep the claim submitter (`BAALS_EVM_PRIVATE_KEY`) a distinct key/role. Supply its address as
   `SUBMITTER_ADDRESS` to the readiness check. Note: BaaLS `POST /api/v1/oracle/attest` verifies the
   ed25519 signature against the pubkey embedded in the untrusted proof JSON and does not pin an
   operator pubkey allowlist; keep the endpoint loopback-only, and on mainnet do not grant the
   attested submitter `DORMANCY_ORACLE_ROLE` (Option A above).
4. Deploy `SP1DormancyVerifierV2` with the audited 32-bit v2 guest program ID, transfer ownership
   to the timelock and have the timelock accept, set `checkpointSigner=Safe`,
   `maxCheckpointAge<=900`, `nonceLag>=3`, and `sp1Verifier` code checked before use. Record the
   program ID, ELF sha256, and verifier code evidence in the manifest.

## 3. Keep the attested path closed

Adopt and record a governance decision (`docs/attestation-submitter-design.md` Option A) keeping
oracle-signed type-5 claims disabled on mainnet, with zk v2 as the public path. Use
`scripts/proposeAttestationResolution.js` (resolution text:
`docs/attestation-signoff-resolution.md`; preflight requires `SUBMITTER_ADDRESS` and refuses
attested/relay role holders and the retired exposed key). The proposal is record-only (a view
call); revoke/never grant `DORMANCY_ORACLE_ROLE` and `RELAY_MINTER_ROLE` on chain in separate
transactions, verify role holders/policies have no EOA holders, and save the adopted resolution
with real proposal/vote/queue/execute tx hashes as the `ATTESTATION_SIGNOFF` evidence file. The
readiness check validates the signoff text/syntax and the configured submitter's roles only —
it does not verify the adoption tx on chain or enumerate every role holder. Do not enable
`DORMANCY_ORACLE_ROLE` or `RELAY_MINTER_ROLE` for a single EOA on mainnet.

## 4. Backfill, index, and independent checkpoints

1. Run ChronoNode against the synced local Bitcoin Core node: complete archive backfill from
   `indexedFromHeight` (genesis `0` for full-history production coverage) through tip,
   `index-activity`, and one full 6h ingest cycle. Record coverage and leaves. Keep a periodic
   `chrononode-cli checkpoint-publish --chain bitcoin --min-interval-seconds 240 --out
   <data>/latest_checkpoint.json` timer running every 5 minutes so `maxCheckpointAge<=900s` is
   actually maintained; pair it with `scripts/monitorOperations.js` / an alert webhook.
2. Produce `BACKFILL_EVIDENCE` JSON with `guest_program_id`, `guest_elf_sha256` matching the
   manifest, and `chains[]` entries (`source_chain_id`, `indexed_from_height`, `indexed_height`,
   `tip_hash`, `activity_root`, `complete: true`) for every chain whose threshold is enabled:
   ```bash
   node scripts/createBackfillEvidence.js \
     --checkpoint /path/to/latest_checkpoint.json \
     --expected-from 0 \
     --confirm-complete \
     --cycle-completed-at <ISO timestamp after the 6h cycle> \
     --out /secure/backfill-evidence.json
   ```
   Do not pass `--expected-from` a narrower canary start on mainnet; the readiness checker records
   the acknowledged start height and production thresholds require full history.
3. Run a second independent indexer/operator with its own signer (or an audited challenge window
   + bond if that path is chosen instead). Save each operator's signed checkpoint feed — the
   saved response from `chrononode-cli checkpoint-publish` (`POST /api/v1/oracle/checkpoint`) or
   the read-only loopback `GET /api/v1/oracle/checkpoint/latest/bitcoin` — and build evidence:
   ```bash
   node scripts/collectIndexerEvidence.js \
     --source operator-a=/path/or/url-a.json \
     --source operator-b=/path/or/url-b.json \
     --verifier <SP1DormancyVerifierV2> \
     --chain-id 42161 \
     --rpc <arbitrum-one-rpc> \
     --expect-signer operator-a=<signerA> \
     --expect-signer operator-b=<signerB> \
     --out deployments/indexer-evidence-mainnet.json
   ```
   The collector rejects duplicate operator/signer pairs, mismatched
   chain/tip/coverage/root, timestamp skew > 900s, and invalid EOA/EIP-1271 signatures.
   Public Esplora endpoints (Blockstream, mempool.space, mempool.emzy.de) have no API-key
   authentication tier and enforce tight rate limits, so they are acceptable only for the
   testnet canary range. For the production backfill/checkpoint cycle, the second operator needs
   an independent unpruned Bitcoin Core node via local RPC (or a self-hosted Esplora/paid
   provider with enough quota); plan for ~1 TB+ for a full unpruned node, not a 75 GB host.

### 4.1 Production ChronoNode runtime notes (from the 2026-12-15/16 canary cutover)

- **Build with the prover feature:** `cargo build --release --locked --features zkvm`. A default
  release binary still builds, but `chrononode-cli prove --zkvm sp1v2` fails with “zkVM feature is
  not enabled”. In `77bcb1f` that gate is evaluated late, after loading the index and potentially
  POSTing a checkpoint request, so use the `--features zkvm` binary for any proof run and verify
  its hash and `GLIBC_*` symbol ceiling against the production host.
- **Local RPC mode:** `[adapters.bitcoin-light] mode = "rpc"`, `rpc_url =
  "http://127.0.0.1:8332"` with credentials from the host-only `config.toml`; Bitcoin Core needs
  `prune=0` and `getblock(..., 3)` prevout readback. Never point production at public Esplora.
- **SQLite concurrency/performance:** current code uses WAL, `synchronous=NORMAL`,
  `temp_store=MEMORY`, a 120 s busy timeout, and a 512 MiB default page cache *per connection*
  (pool max 4 connections, so worst-case aggregate is ~4×). On the HDD Dedi host the follow-ingest
  service overrides `CHRONONODE_SQLITE_CACHE_KIB=2097152` (2 GiB per connection); size for the
  production host RAM while leaving room for the node and monitor. Keep ingest and the
  independent 5-minute checkpoint publisher running as separate services; avoid long ad-hoc
  dormancy scans overlapping backfill/checkpoint work on slow disks.
- **Canary benchmark/caveat:** at 1.3M leaves, `checkpoint-publish` root recomputation cost ~2 min
  CPU and ~444 MiB RSS per publication (within the 5-minute/600 s freshness window, but
  O(leaves × 256) hashing). Before production full-history scale, benchmark and budget CPU/RAM or
  implement an incremental/persistent SMT root cache; the canary is not a production throughput
  benchmark.
- **Evidence hygiene:** run `--flush-every 10000` for large backfills, never pair `--mock` with
  `--submit`, and pause optional long scans during the clean-cycle evidence window. Copy the
  exact signed checkpoint plus leaf count and cycle-completion timestamp into
  `createBackfillEvidence.js`; align both indexers to the exact same tip/root before collecting
  `INDEXER_EVIDENCE`.

## 5. Readiness gate — must print ALL GATES EVIDENCED

Set all evidence env vars and run from the protocol repo:

```bash
RPC_URL=<arbitrum-one-rpc> \
AUDIT_REPORT=/secure/audit-report.txt \
INDEXER_EVIDENCE=/secure/indexer-evidence-mainnet.json \
BACKFILL_EVIDENCE=/secure/backfill-evidence.json \
ATTESTATION_SIGNOFF=/secure/attestation-signoff.txt \
SUBMITTER_ADDRESS=<distinct BaaLS submitter> \
TOKEN_ADDRESS=<mainnet token> \
VESTING_ADDRESS=<mainnet vesting> \
REGISTRY_ADDRESS=<mainnet LegacyClaimRegistry> \
DISTRIBUTOR_ADDRESS=<mainnet RewardDistributor> \
NATIVE_POOL_ADDRESS=<mainnet native pool> \
DORMANCY_CONTROLLER_ADDRESS=<mainnet dormancy controller> \
TIMELOCK_ADDRESS=<mainnet timelock> \
GOVERNANCE_DELEGATE=<governance multisig/timelock> \
node scripts/checkMainnetReadiness.js
```

It must report `mainnet-readiness: ALL GATES EVIDENCED` (exit 0) before setting production
thresholds. It re-verifies every indexer checkpoint signature under the live verifier domain,
requires at least one signer to match the live `checkpointSigner()`, and checks backfill evidence
structure/manifest fields, native boost/rate, dormancy caps, timelock delay, vesting delegate,
submitter separation, Safe threshold/owners, freshness, and SP1 verifier code/program ID. It does
not hash the ELF file, verify the signoff tx on chain, enumerate all role holders, or run the
audit/bytecode/upgrade/cargo/monitoring tools. Also record fresh `auditLiveAuthority.js`,
`verifyDeployedBytecode.js`, `checkUpgrades.js`, `checkAuditRefs.js`, `sha256sum` of the guest ELF
matching `VKEY-v2`, and `cargo audit` outputs.

## 6. Enable production thresholds and monitor

1. Only after the gate check is green, run the separate governance proposal to set production
   thresholds (`262,800` BTC; `2,628,000` DOGE when enabled) and the published claim caps/reward
   schedule. Keep `maxBoostBps=10000` and `0.25/s` unless a separate budget vote changes them.
2. Monitor checkpoint freshness/publishing (~5–10 min via `chrononode-cli checkpoint-publish`
   and `scripts/monitorOperations.js`), minted amounts per claim path, pool rates vs. budget, and
   the scheduled rate-review/stop-rate proposal. Publish the live values and update
   `docs/economics.md`, `docs/tokenomics-review.md`, and `docs/testnet.md` evidence.
