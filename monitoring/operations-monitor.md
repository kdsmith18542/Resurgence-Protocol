# Operations monitor (minted amounts)

`scripts/monitorOperations.js` is the host-level complement to the Tenderly/Defender/Forta
on-chain alerts. It is read-only and is intended to run every 5 minutes via cron or systemd.

## What it checks

The signed-checkpoint checks (feed freshness, checkpoint signer, nonce lag and V2 verifier trust
settings) were removed on 2026-12-17 with the zk dormancy bounty; the checkpoint feed is no longer
part of Resurgence. The monitor now checks minted amounts only.

1. **Minted amounts**
   - Reads `RewardDistributor.totalResurgeMinted()` / `maxMintSupply()`, token `totalSupply()`,
     `cap()`, `initialCap()`, and `totalBurned()`.
   - Alerts when minted usage reaches `MINTED_CAP_WARN_BPS` (default 8000 = 80%),
     exceeds the cap, or the supply invariant
     `totalSupply == premint + totalResurgeMinted - totalBurned` breaks (`EXPECTED_PREMINT_WEI`,
     default the disclosed 1,000,000 premint).
   - Tracks the previous `totalResurgeMinted` in `MONITOR_STATE_FILE` and alerts on a mint delta
     above `MINTED_DELTA_WARN_WEI` when configured.
   - Emits the current native pool rate/boost/staked supply and dormancy epoch caps alongside the
     verdict for audit logs.

## Configuration

Required: `RPC_URL`. Useful env: `MINTED_CAP_WARN_BPS` (default 8000), `MINTED_DELTA_WARN_WEI`,
`EXPECTED_PREMINT_WEI`, `MONITOR_STATE_FILE`, `ALERT_WEBHOOK_URL` (optional JSON POST on any alert),
and address overrides `TOKEN_ADDRESS` / `DISTRIBUTOR_ADDRESS` / `NATIVE_POOL_ADDRESS` /
`DORMANCY_CONTROLLER_ADDRESS`. The old checkpoint settings (`BAALS_URL`, `CHAIN`,
`CHECKPOINT_*`, `MIN_NONCE_LAG`, `EXPECTED_VERIFIER_OWNER`, `V2_VERIFIER_ADDRESS`) are ignored.

Exit codes: `0` healthy, `1` at least one alert, `2` configuration/RPC error. Run the tests with
`npx hardhat test test/OperationsMonitor.test.js`.

## Dedi deployment (testnet canary, 2026-12-14)

> History. The deployed copy still runs the version with checkpoint checks; redeploying this
> version drops them, and its `monitor.env` checkpoint settings can then be removed.

- Code/state: `/opt/resurgence-monitor` (`monitor.log`, `state.json`, `monitor.env` with no
  secrets except the configured RPC URL).
- Units: `resurgence-monitor.service` (oneshot) + `resurgence-monitor.timer` (every 5 minutes,
  `OnBootSec=2min`, `Persistent=true`).
- First live run: `HEALTHY` for BTC checkpoint nonce 9/10 (EIP-1271 Safe signer verified), minted
  `2,500 / 500,000,000 RESURGE` (0 bps), advertised supply invariant `1,002,500` matched.
- Updated 2026-12-15: trust-config checks deployed (`EXPECTED_VERIFIER_OWNER` pinned to timelock
  `0xe404D4A4…792B`; observed Safe 2-of-3, `maxCheckpointAge=600`, `nonceLag=3`, owner match,
  `HEALTHY`). After the Base Sepolia relay/CCIP E2E mints (`totalSupply=1,002,916`,
  `totalResurgeMinted=2,916`), the monitor still reports `HEALTHY` with the supply invariant
  matched.
- Updated 2026-12-16: monitor reported `HEALTHY` on every 5-minute check across the clean 6 h
  local-RPC canary cycle (`2026-12-15T19:47:51Z..2026-12-16T01:49:53Z`) and after cutover to
  tip `980350`; supply invariant remained `1,002,916` (canary thresholds still `btc=10`, `doge=0`).

For production, point `RPC_URL` at the mainnet hub, set `MONITOR_STATE_FILE`, and wire
`ALERT_WEBHOOK_URL` to the on-call channel before enabling any claim policy.
