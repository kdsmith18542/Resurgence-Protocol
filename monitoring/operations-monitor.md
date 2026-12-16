# Operations monitor (checkpoint freshness + minted amounts)

`scripts/monitorOperations.js` is the host-level complement to the Tenderly/Defender/Forta
on-chain alerts. It is read-only and is intended to run every 5 minutes via cron or systemd.

## What it checks

1. **Signed checkpoint freshness**
   - Fetches `BAALS_URL/api/v1/oracle/checkpoint/latest/<CHAIN>` (or `CHECKPOINT_URL`).
   - Re-verifies the EIP-712 checkpoint signature through the same verifier used by
     `collectIndexerEvidence.js` (EOA recovery or EIP-1271 Safe `isValidSignature` via RPC).
   - Compares the signer against the live `SP1DormancyVerifierV2.checkpointSigner()`.
   - Alerts when the checkpoint is older than `CHECKPOINT_FRESHNESS_WARN_SECONDS` (default 600 s)
     or older than the on-chain `maxCheckpointAge`, is in the future, or has a different tip and
     covered height.
   - Compares the feed nonce with on-chain `latestNonce(chain)` and `nonceLag()`.
   - Checks verifier trust configuration: alerts if `maxCheckpointAge()` exceeds
     `MAX_CHECKPOINT_AGE_CEILING_SECONDS` (default 900), `nonceLag()` is below `MIN_NONCE_LAG`
     (default 3), the checkpoint signer is not a readable >=2-of-3 Safe, or (when
     `EXPECTED_VERIFIER_OWNER` is set) the V2 verifier owner drifts from the expected timelock.

2. **Minted amounts**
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

Required: `RPC_URL`. Useful env: `BAALS_URL` (default `http://127.0.0.1:18080`), `CHAIN`
(default `bitcoin`), `CHECKPOINT_FRESHNESS_WARN_SECONDS` (default 600),
`MAX_CHECKPOINT_AGE_CEILING_SECONDS` (default 900), `MIN_NONCE_LAG` (default 3),
`EXPECTED_VERIFIER_OWNER` (timelock address, recommended for production),
`MINTED_CAP_WARN_BPS` (default 8000), `MINTED_DELTA_WARN_WEI`, `EXPECTED_PREMINT_WEI`,
`MONITOR_STATE_FILE`, `ALERT_WEBHOOK_URL` (optional JSON POST on any alert), and address overrides
`TOKEN_ADDRESS` / `DISTRIBUTOR_ADDRESS` / `NATIVE_POOL_ADDRESS` /
`DORMANCY_CONTROLLER_ADDRESS` / `V2_VERIFIER_ADDRESS`.

Exit codes: `0` healthy, `1` at least one alert, `2` configuration/RPC error. Run the tests with
`npx hardhat test test/OperationsMonitor.test.js`.

## Dedi deployment (testnet canary, 2026-12-14)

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

For production, point `RPC_URL`/`BAALS_URL` at the mainnet hub and host-local BaaLS, set
`MONITOR_STATE_FILE`, and wire `ALERT_WEBHOOK_URL` to the on-call channel before enabling any
production threshold.
