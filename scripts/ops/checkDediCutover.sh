#!/usr/bin/env bash
# Read-only preflight for the Dedi ChronoNode local-Bitcoin-Core RPC cutover.
# Run on Dedi (default SSH host hashhard-dedi). Requires bitcoind and the pending .rpc configs.
# Exits 0 only when initialblockdownload=false, blocks==headers, prevout readback works,
# configs are valid mode-0600 local-RPC configs, disk headroom exists, and publisher/monitor
# timers are active. Never prints RPC credentials.
set -euo pipefail

BITCOIN_CLI=${BITCOIN_CLI:-"sudo -n bitcoin-cli -conf=/etc/bitcoin/bitcoin.conf"}
DATA_DIR=${DATA_DIR:-/var/lib/chrononode-resurge}
ZK_DIR=${ZK_DIR:-/var/lib/chrononode-zk}
MIN_FREE_GB=${MIN_FREE_GB:-100}
SAMPLE_HEIGHT=${SAMPLE_HEIGHT:-500000}
RES_FILES=("$DATA_DIR/config.toml.rpc" "$ZK_DIR/config.toml.rpc")

problems=()
fail() { problems+=("$1"); echo "FAIL  $1"; }
ok() { echo "ok    $1"; }
warn() { echo "WARN  $1"; }

echo "chrononode-cutover-preflight: $(date -u +%FT%TZ) on $(hostname)"

# 1. Bitcoin Core sync state.
info_json=$($BITCOIN_CLI getblockchaininfo 2>/dev/null) || {
  fail "bitcoin-cli getblockchaininfo failed (is bitcoind running?)"
  info_json=""
}
if [[ -n "$info_json" ]]; then
  sync_summary=$(printf '%s' "$info_json" | python3 -c '
import json, sys
d = json.load(sys.stdin)
blocks = d.get("blocks")
headers = d.get("headers")
ibd = str(d.get("initialblockdownload")).lower()
progress = d.get("verificationprogress", 0)
pruned = str(d.get("pruned")).lower()
disk_gb = d.get("size_on_disk", 0) / 1e9
print("blocks=%s headers=%s ibd=%s progress=%.4f pruned=%s disk_gb=%.1f" % (blocks, headers, ibd, progress, pruned, disk_gb))
ready = (not d.get("initialblockdownload", True)) and blocks == headers and not d.get("pruned", True)
print("READY" if ready else "NOT_READY")
')
  status=$(printf '%s\n' "$sync_summary" | tail -1)
  line=$(printf '%s\n' "$sync_summary" | head -1)
  if [[ "$status" == "READY" ]]; then
    ok "Bitcoin Core synced and unpruned: $line"
  else
    fail "Bitcoin Core not ready for cutover: $line"
  fi
fi

# 2. Prevout readback from historical block (prune=0 and txindex=0 support getblock verbosity 3).
if [[ -n "$info_json" ]]; then
  block_hash=$($BITCOIN_CLI getblockhash "$SAMPLE_HEIGHT" 2>/dev/null) || block_hash=""
  if [[ -z "$block_hash" ]]; then
    fail "getblockhash $SAMPLE_HEIGHT failed"
  else
    prevout_check=$($BITCOIN_CLI getblock "$block_hash" 3 2>/dev/null | python3 -c '
import json, sys
b = json.load(sys.stdin)
found = 0
for tx in b.get("tx", []):
    for vin in tx.get("vin", []):
        spk = (vin.get("prevout") or {}).get("scriptPubKey") or {}
        if spk.get("address") or spk.get("addresses"):
            found += 1
print(found)
' 2>/dev/null) || prevout_check=0
    if [[ "${prevout_check:-0}" -gt 0 ]]; then
      ok "historical getblock(..., 3) at height $SAMPLE_HEIGHT returned $prevout_check prevout address(es)"
    else
      fail "historical getblock(..., 3) at height $SAMPLE_HEIGHT returned no prevout addresses (is prune=0 enabled?)"
    fi
  fi
fi

# 3. Pending local-RPC configs exist, are mode 0600, parse cleanly, and contain no printed credentials.
for f in "${RES_FILES[@]}"; do
  if [[ ! -f "$f" ]]; then
    fail "missing pending RPC config $f"
    continue
  fi
  mode=$(stat -c '%a' "$f")
  owner_group=$(stat -c '%U:%G' "$f")
  if [[ "$mode" != "600" ]]; then
    fail "$f has mode $mode (expected 600)"
  elif [[ "$owner_group" != "ubuntu:ubuntu" ]]; then
    fail "$f is owned by $owner_group (expected ubuntu:ubuntu so the service user can read it)"
  elif ! (sudo -n -u ubuntu test -r "$f" 2>/dev/null || test -r "$f"); then
    fail "$f is not readable by ubuntu"
  else
    ok "$f exists with mode 600, owner ubuntu:ubuntu, readable by service user"
  fi
  check=$(python3 - "$f" <<'PY'
import sys, tomllib
p = sys.argv[1]
try:
    d = tomllib.load(open(p, "rb"))
    bl = d["adapters"]["bitcoin-light"]
    mode = bl.get("mode")
    url = bl.get("rpc_url", "")
    ok = (
        mode == "rpc"
        and url == "http://127.0.0.1:8332"
        and bool(bl.get("rpc_username"))
        and bool(bl.get("rpc_password"))
        and d["attestation"]["baals_api_url"] == "http://127.0.0.1:18080"
    )
    print("OK" if ok else f"BAD mode={mode} url={url}")
except Exception as e:
    print(f"BAD {e}")
PY
)
  if [[ "$check" == "OK" ]]; then
    ok "$f parsed as local-RPC mode (credentials present, not printed)"
  else
    fail "$f invalid RPC config: $check"
  fi
done

# 4. Disk headroom for archive/index/activity growth.
free_gb=$(df -BG --output=avail "$DATA_DIR" 2>/dev/null | tail -1 | tr -dc '0-9')
if [[ -n "$free_gb" && "$free_gb" -ge "$MIN_FREE_GB" ]]; then
  ok "free disk on $DATA_DIR filesystem: ${free_gb} GB (>= ${MIN_FREE_GB} GB)"
else
  fail "free disk on $DATA_DIR filesystem: ${free_gb:-unknown} GB (need >= ${MIN_FREE_GB} GB)"
fi

# 5. Existing services to preserve / verify.
for unit in chrononode-resurge-checkpoint.timer resurgence-monitor.timer chrononode-resurge-dogecoin.service baalsd.service; do
  if systemctl is-active --quiet "$unit"; then
    ok "$unit active"
  else
    fail "$unit is not active"
  fi
done
if systemctl is-active --quiet chrononode-resurge-bitcoin.service; then
  warn "chrononode-resurge-bitcoin.service is already active (expected stopped until cutover)"
else
  ok "chrononode-resurge-bitcoin.service inactive (expected pre-cutover)"
fi

# 6. Current archive/activity index state for the operator (read-only summary; no secrets).
if [[ -f "$DATA_DIR/data/bitcoin/activity_index.json" ]]; then
  idx=$(python3 - "$DATA_DIR/data/bitcoin/activity_index.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
print(f"from={d.get('indexed_from_height')} to={d.get('indexed_height')} leaves={len(d.get('leaves', {}))} root={d.get('cached_root')}")
PY
)
  ok "current activity index: $idx"
fi

echo
if [[ ${#problems[@]} -eq 0 ]]; then
  echo "CUTOVER PREFLIGHT: READY"
  exit 0
fi
echo "CUTOVER PREFLIGHT: NOT READY (${#problems[@]} blocker(s))"
for p in "${problems[@]}"; do echo "  - $p"; done
exit 1
