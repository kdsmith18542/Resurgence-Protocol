# ChronoNode local Bitcoin Core RPC cutover + canary backfill runbook (Dedi)

> **RETIRED 2026-12-17.** This runbook served the zk dormancy bounty's checkpoint feed and
> backfill evidence. The bounty is removed from Resurgence, so this cutover is no longer a mainnet
> gate; the file is kept as an operations record.

> **Status (2026-12-16): local-RPC cutover complete; 6 h clean cycle passed; canary evidence closed.**
> Bitcoin Core finished IBD (`980295/980295`, `initialblockdownload=false`, `prune=false`);
> preflight returned `CUTOVER PREFLIGHT: READY`. Local-RPC configs were installed at 2026-12-15
> 16:33 UTC, follow-ingest resumed from `980057`, archive catch-up completed at 18:56:40 UTC, and
> the 6 h clean-cycle monitor passed **`2026-12-15T19:47:51Z..2026-12-16T01:49:53Z`**.
> Final evidence (`deployments/backfill-evidence-421614.json`,
> `deployments/indexer-evidence-421614.json`) is at tip **`980350`**, coverage `980044..980350`,
> **1,324,195 leaves**, tip hash `0x000000000000000000015f51a7376f946e083300efbcc99d47e291c43e829e26`,
> activity root `0x77e4039cc5dc03be595d53f3ba1ff23721ed880c6467bc40f767ca83b247b875`. Fresh
> checkpoints: Dedi Safe nonce `314` (130-byte EIP-1271) and prlt EOA nonce `2` (65-byte), 1 s
> skew; readiness with both evidence files and `SUBMITTER_ADDRESS` reported **NOT READY (5 gates
> open)** at the time (gates 2 and 5 pass; 7 after the 2026-12-17 Safe-code, guest-ELF and
> role-holder hardening, where the two new failures are the testnet submitter's attested/relay
> roles that Option A closes on mainnet). The mock v2 proof smoke test passed earlier (checkpoint nonce
> `255`, tip `980310`, root `0x3ce7aaee…16c10c`, 256 siblings, 130-byte Safe signature).
> Dedi ingest resumed following the live tip at 02:07:46 UTC. The 6 h cycle ran on ChronoNode
> `db708fb` binary `bbb40c08…8a1e`; immediately after the cycle, optimized `77bcb1f` (release
> `--features zkvm`, binary `673e51d1…f361`) was deployed to both hosts and used for the final
> checkpoints/evidence (adds in-memory watched-address matching). On 2026-12-16 `af3c704`
> (`914972fb…d535`) replaced it on both hosts with the early `--features zkvm` CLI gate; the
> zkvm proving path is unchanged. `blocksonly=1`, `prune=0`, RPC
> loopback `127.0.0.1:8332`. Never print RPC credentials.
>
> Cutover fixes landed while exercising the real index: `221bd85` raised SQLite busy_timeout to
> 120 s; `2b27f39` replaced the 256n node-cache proof builder with O(n)-memory
> `proof_from_leaves` (the old path reached 32 GiB RSS and was OOM-killed on 1.15M leaves);
> `c34d9ba` enabled WAL, synchronous=NORMAL, temp_store=MEMORY and a 512 MiB default page cache
> per connection (pool max 4; Dedi ingest overrides `CHRONONODE_SQLITE_CACHE_KIB=2097152`); `db708fb` made `register_chain`
> read-before-write so the periodic publisher no longer takes the writer lock at startup.
> The dormancy-scan timer ran successfully at 17:59–18:01 UTC (3 watched addresses: 1 dormant,
> 2 active), was paused during the 6 h cycle to avoid SQLite read contention on the HDD host, and
> was re-enabled after the cycle (its 02:10:51 UTC run completed in 7.2 s, 1 dormant / 2 active).
> Checkpoint publication at 1.3M leaves costs ~2 min CPU / ~444 MiB RSS per run (O(leaves × 256)
> hashing): fine for the 5-minute canary cadence, but production full-history scale needs a
> benchmarked CPU budget or incremental/persistent SMT root cache.

## Preconditions

Run the read-only preflight script on Dedi and require `CUTOVER PREFLIGHT: READY` before step 1:

```bash
scp scripts/ops/checkDediCutover.sh hashhard-dedi:/tmp/checkDediCutover.sh
ssh hashhard-dedi 'bash /tmp/checkDediCutover.sh'
```

It verifies `initialblockdownload=false`, `blocks == headers`, `pruned=false`, historical
`getblock(..., 3)` prevout readback, pending config permissions/contents (never prints
credentials), disk headroom, and that the publisher/monitor/dogecoin/BaaLS services remain active.
After Bitcoin Core IBD completed on 2026-12-15 the preflight returned `CUTOVER PREFLIGHT: READY`
(all config, prevout, disk, IBD and service checks passed).

Manual equivalent:

```bash
sudo bitcoin-cli -conf=/etc/bitcoin/bitcoin.conf getblockchaininfo \
  | grep -E 'blocks|headers|verificationprogress|initialblockdownload'
# require: initialblockdownload=false, blocks == headers
```

Historical prevout readback was pre-verified during IBD on 2026-12-14: `getblock <hash> 3` for
block `500000` returned 4,370 inputs with `vin[].prevout.scriptPubKey.address` (e.g.
`type=scripthash`) despite `txindex=0` and `blocksonly=1`, because `prune=0` retains the undo
data. Genesis-to-tip historical indexing with local RPC is therefore supported without txindex.
An isolated `/tmp` dry run using `config.toml.rpc` then ingested blocks 499999–500011 via local
RPC (~1 MB compressed archive per block) and `index-activity` for block 500000 produced 7,879
leaves, exactly matching the unique output + prevout address set from raw `getblock ... 3`.
The temporary data directory was removed; live data/services were untouched. This was
re-validated on 2026-12-15 with the then-deployed `6167193` binary (`cafd2de7…7378`, now
superseded by cutover binaries `db708fb` / `bbb40c08…8a1e` and `77bcb1f` / `673e51d1…f361`) in a fresh
isolated data dir: 24 local-RPC blocks ingested in 35 s and block 500000 indexed to the same
7,879 leaves (`root 0x4f4430a1…8337`), after which the temp dir was removed.

Pre-cutover local-RPC configs were prepared (mode 0600, contain RPC credentials; the pre-cutover
configs were backed up as `config.toml.pre-rpc-cutover-*` when the `.rpc` files were installed on
2026-12-15):
- `/var/lib/chrononode-resurge/config.toml.rpc`
- `/var/lib/chrononode-zk/config.toml.rpc`

Both use `[adapters.bitcoin-light] mode="rpc"`, `rpc_url="http://127.0.0.1:8332"` and local
ChronoNode loopback BaaLS `http://127.0.0.1:18080`. The pending `.rpc` configs and the matching
`/var/lib/chrononode-zk` configs were aligned to the canonical dormancy thresholds (`262,800`
BTC / `2,628,000` DOGE) on 2026-12-15; the active files remain mode `0600` owned by `ubuntu`.
The active `chrononode-resurge-bitcoin` service was stopped during IBD to stop public-Esplora
rate-limit churn; the 5-minute checkpoint publisher runs from `/var/lib/chrononode-resurge` and
is independent of ingest.

## Cutover

1. Back up current configs and install the RPC configs:
   ```bash
   sudo cp -a /var/lib/chrononode-resurge/config.toml /var/lib/chrononode-resurge/config.toml.pre-rpc-cutover
   sudo cp -a /var/lib/chrononode-zk/config.toml /var/lib/chrononode-zk/config.toml.pre-rpc-cutover
   sudo install -m 0600 -o ubuntu -g ubuntu /var/lib/chrononode-resurge/config.toml.rpc /var/lib/chrononode-resurge/config.toml
   sudo install -m 0600 -o ubuntu -g ubuntu /var/lib/chrononode-zk/config.toml.rpc /var/lib/chrononode-zk/config.toml
   sudo systemctl daemon-reload
   ```
2. Restart the archive ingest service against local RPC:
   ```bash
   sudo systemctl enable --now chrononode-resurge-bitcoin.service
   sudo journalctl -u chrononode-resurge-bitcoin -f -n 20
   ```
   Expect the next new block at/after `980056` to archive from `getblock <hash> 3` with
   `vin[].prevout.scriptPubKey` preserved. Do not point `chrononode-zk` proving at a different
   archive tip than the activity index.
3. Advance the activity index through the archive tip (this uses archived blocks; new local-RPC
   blocks include prevout addresses). The existing 980044–980056 leaves were built from the
   provider refresh with prevout data, so keep them. Dedi runs ChronoNode `af3c704` (including `77bcb1f`/`db708fb`/`6167193`/`2992194`; binary sha256 `914972fb…d535`), which includes SQLite WAL/busy-timeout/cache, proof-memory, startup read-only registration, in-memory watched-matching fixes, and the early zkvm gate, and skips
   UTXO fallback lookups when prevout addresses are present, parses transaction `extra_data` once
   and canonicalizes each wallet once, batches full-file saves, and refreshes local checkpoint
   evidence on skipped publisher runs; for a long backlog `--flush-every 10000` is recommended
   (default 1000):
   ```bash
   CHRONONODE_DATA_DIR=/var/lib/chrononode-resurge CHRONONODE_STORAGE_BACKEND=local_fs \
     chrononode-cli index-activity --chain bitcoin --flush-every 10000
   ```
   Verify printed coverage equals tip, record leaf count, and compare the root with the next
   signed checkpoint from `chrononode-cli checkpoint-publish --force --out
   /var/lib/chrononode-resurge/data/bitcoin/latest_checkpoint.json`. The SMT root computation is
   memory-safe and cached in `activity_index.json`; publisher timer runs stay fast when no new
   block arrived.
4. Refresh and smoke-test the proof path:
   ```bash
   # Refresh the signed checkpoint (or wait for the 5-minute timer) and confirm GET latest/bitcoin
   # returns the same nonce/root with the Safe EIP-1271 signature.
   CHRONONODE_DATA_DIR=/var/lib/chrononode-resurge CHRONONODE_STORAGE_BACKEND=local_fs \
     chrononode-cli checkpoint-publish --chain bitcoin --force \
       --out /var/lib/chrononode-resurge/data/bitcoin/latest_checkpoint.json

   # Pick a leaf with last_activity <= tip - 10 from activity_index.json, then run a mock v2 proof:
   CHRONONODE_DATA_DIR=/var/lib/chrononode-resurge CHRONONODE_STORAGE_BACKEND=local_fs \
     chrononode-cli prove --chain bitcoin --address <bitcoin-address> \
       --recipient 0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E \
       --zkvm sp1v2 --threshold-blocks 10 --mock --out /tmp/zk-v2-mock.json
   ```
   Confirm the output carries the current checkpoint nonce, tip/root, 130-byte Safe signature,
   and a 256-sibling activity proof. Never pair `--mock` with `--submit`.
5. Test the dormancy scan unit and leave ingest running for one full 6h cycle:
   ```bash
   sudo systemctl start chrononode-resurge-dormancy-scan@bitcoin.service
   sudo journalctl -u chrononode-resurge-dormancy-scan@bitcoin -n 40 --no-pager
   sudo systemctl list-timers chrononode-resurge-dormancy-scan@bitcoin.timer
   ```
   Watch `chrononode-resurge-bitcoin`, `chrononode-resurge-checkpoint`, and
   `resurgence-monitor` logs for 6 hours; require no ingest errors/gaps and healthy checkpoints.

## Record BACKFILL_EVIDENCE (only after the full 6h cycle is clean)

```bash
cp /var/lib/chrononode-resurge/data/bitcoin/latest_checkpoint.json /tmp/bitcoin-checkpoint.json
# leaf count from activity_index.json
python3 - <<'PY'
import json
d=json.load(open('/var/lib/chrononode-resurge/data/bitcoin/activity_index.json'))
print(d['indexed_from_height'], d['indexed_height'], len(d['leaves']), d.get('cached_root'))
PY
```
Copy the checkpoint to the protocol host and run:
```bash
node scripts/createBackfillEvidence.js \
  --checkpoint /tmp/bitcoin-checkpoint.json \
  --expected-from 980044 \
  --confirm-complete \
  --leaves <leaf_count> \
  --cycle-completed-at "$(date -u +%FT%TZ)" \
  --notes "testnet canary coverage from 980044; production requires full history from genesis" \
  --out deployments/backfill-evidence-421614.json
```
Before running readiness, refresh the two-indexer canary evidence. Once ingest resumes from
local RPC, Dedi's archive tip and activity root advance past the 980044–980056 canary snapshot, so
the stored `deployments/indexer-evidence-421614.json` would sit behind the new backfill height.
`validateEvidenceConsistency` requires the indexer snapshot tip to be at least the backfill
height and, at an equal tip, identical tip hash and activity root. `prlt-vps` has already
pre-ingested/indexed 980044–980213 (772,192 leaves, root `0x35de2a5d…3628c5`; record in
`deployments/second-indexer-421614.json`), so after cutover extend only from 980214 to the same
final Dedi tip (public Esplora is acceptable for this bounded rehearsal range; never for
production ingestion). Force a fresh checkpoint on both BaaLS instances, and rerun
`scripts/collectIndexerEvidence.js` to rewrite `deployments/indexer-evidence-421614.json`. Do not
reuse the old 980056 evidence with a newer backfill file.

Then run `checkMainnetReadiness.js` with `INDEXER_EVIDENCE` and
`BACKFILL_EVIDENCE=deployments/backfill-evidence-421614.json`: gate 5 should pass for the canary
and the report should drop to the remaining external/operational gates. **Production
`BACKFILL_EVIDENCE` must use `--expected-from 0` after a full genesis backfill**, not the canary
start. Creating this evidence does not authorize production thresholds (`262,800` BTC /
`2,628,000` DOGE): audit, submitter separation/attested roles, timelock >=2d, vesting delegate,
and attestation signoff gates remain open.
