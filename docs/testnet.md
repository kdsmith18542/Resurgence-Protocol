# Fresh testnet — Arbitrum Sepolia, 2026-12-13

This replaces the May 2026 v4 deployment. It is a **hub-only** testnet; the old Amoy/Base
deployments are historical. Everything below was verified from the host and the browser on
2026-12-13.

## Endpoints

| What | Where |
| --- | --- |
| Frontend | https://resurge.cc |
| Subgraph | https://subgraph.resurge.cc/subgraphs/name/resurgence-protocol |
| RPC used by the frontend | `https://arbitrum-sepolia-rpc.publicnode.com` (`NEXT_PUBLIC_ARBITRUM_SEPOLIA_RPC_URL`) |
| Graph Node | `graphprotocol/graph-node:v0.35.0` on `hashhard-dedi`, host network, `127.0.0.1:8000` |
| Indexed database | host PostgreSQL `graphnew` (locale `C`) |

## Contracts

| Contract | Address |
| --- | --- |
| ResurgeToken | `0x235dc81977E6293e0F4a5A57E7f52bE064c9397c` |
| ResurgenceTimelockController | `0xe404D4A415b956804383b0252C56C4aC8Fd7792B` |
| RewardDistributor | `0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8` |
| StakingPoolManager | `0x94016FA59457705fEBeEDf2D2872d6ea14216417` |
| ResurgeStakingPool | `0xe0bD7c128E875fdE3B6c72C1cdC8f194feeF6018` |
| ResurgenceGovernance (2/50 blocks) | `0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3` |
| NonEvmStakingPool (implementation) | `0x2A6368Df4Aca2847c91E54213f2491A4CAdE3c9c` |
| NonEvmStakingPool (proxy) | `0x82EC59470C18b2293A6F6Ea4A296626Cd07435EC` |
| LegacyClaimRegistry | `0x6fa40E3c126cF2D4d10a4ce46c9093378539303E` |
| DormancyRewardController | `0x381866a63B43918B968ddF2F659abbe9c72919aB` |
| SP1DormancyVerifier (real) | `0x481c3b5bAED0706948f0dF3331ac28681Ab93C6F` |
| DEADTEST demo token | `0x4567E150eb6dE906Fd3e33850f9f6CcB8e5b0666` |
| DEADTEST staking pool | `0xc3FD7768A43cE0d28E018534Dc0B705D7F172314` |
| BaaLS EVM submitter (rotated) | `0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc` |

The deployer EOA `0x42060A5Fc138ee019BC3F777B51c6490A1b881f0` holds no privileged role. It
holds a **1,000,000 RESURGE testnet premint** for governance bootstrap; 10,000 RESURGE and
10,000 DEADTEST were sent to the test wallet `0x99220419A29220ab0A2CDE25bF2C9ACBEddeEB1E`.
The test wallet must delegate to itself before it has voting power.

## Governance state at handoff

- LACE wiring proposal executed: controller authorized, real SP1 verifier set, verifier owner
  is the timelock, timelock delay shortened from 1 hour to **60 seconds**.
- DEADTEST pool proposal executed; the test wallet approved and staked 100 DEADTEST, and the pool now reports 100 staked / 1 staker in the UI and subgraph.
- `npm run audit:live`: **0 failures, 4 warnings** (manager has no `RATE_SETTER_ROLE` getter;
  no CCIP receiver; historical legacy timelock canceller; testnet premint).
- Strict `checkRoles.js`: no unexpected EOA role holders.
- BaaLS EVM submitter `0x01DD…B6Bc` holds `DORMANCY_ORACLE_ROLE` on the registry and `RELAY_MINTER_ROLE` on the distributor (both via governance, 2026-12-13). The previous key `0x2016…a447` was exposed in a public test vector; its roles were renounced on the old hub and its balance swept.

## Claim pipeline canary

A synthetic ChronoNode-signed Bitcoin dormancy proof was POSTed to
`http://127.0.0.1:18080/api/v1/oracle/attest`. BaaLS counter-signed it and its
EVMSubmitter wrote the claim to `LegacyClaimRegistry`:

- BaaLS EVM tx: `0xa845a8805ee99eec97a30f608452cfa97a08ef05d80ba00c2e8bd1c467a0862e` (status 1)
- Claim ID: `0x6981156f512e43943ca0c673bfe2120b0817c1cd3464596cdf5fa6226de8a10c`
- `ClaimMinted`: **400 RESURGE** to `0x9922…EB1E`
- Test wallet balance: **10,000 → 10,400 RESURGE**
- `RewardDistributor.totalResurgeMinted()`: **400**
- Controller epoch 0 global/wallet minted: **400**

The first attempt reverted at a 500,000 gas limit (used 486,532); raising the
submitter's claim limit to 1,500,000 fixed it (successful claim used 573,850).

## SP1 rebuild

The guest was rebuilt from ChronoNode `fix/sp1-public-values-recipient` (merged PR #4):

```text
program_id = 0x003d5af2e972bdb7e28d92c17c1d1b45247b780c864de97a7074696605e91532
elf_sha256 = 6b565669876c189135107eb147702fc9166574cd8dcd29f5803a725f7e21a3b6
```

Rust `public_values` tests (including the shared keccak `0xac0bd8…68ca00`
golden vector) and Resurgence's `test/ZkPublicValuesVector.test.js` both pass.
The governance proposal executed (`0x81ad5dd6…f54a`); the fresh verifier now reports
`dormancyProgramId = 0x003d5af2…1532`, owner `0xe404…792B`, and authorised callers for both the
controller and distributor. `minThresholdBlocks(bitcoin)` remains 0, so zk claims stay off.

## Verification commands

```bash
# Expected-holder audit (read-only, exits 1 on drift)
RPC_URL=https://sepolia-rollup.arbitrum.io/rpc node scripts/auditLiveAuthority.js

# Strict role scan against the fresh manifest
ROLE_CHECK_SKIP_LOGS=1 ROLE_CHECK_STRICT=1 npx hardhat run scripts/checkRoles.js --network arbitrumSepolia

# Deployed proxies still point at the local artifacts (immutables/metadata can differ)
RPC_URL=https://sepolia-rollup.arbitrum.io/rpc node scripts/verifyDeployedBytecode.js

# Subgraph head
curl -s https://subgraph.resurge.cc/subgraphs/name/resurgence-protocol \
  -H 'content-type: application/json' -d '{"query":"{ _meta { block { number } hasIndexingErrors } }"}'

# Hybrid PQ TLS (Caddy 2.11.9)
echo | openssl s_client -connect resurge.cc:443 -servername resurge.cc \
  -groups X25519MLKEM768 -tls1_3 2>&1 | grep -i 'Negotiated TLS1.3 group'
```

## Known gaps

- No CCIP receiver or spoke in this deployment; cross-chain paths are offline.
- The attested-claim path is configured (BaaLS oracle role + conservative policy). The zk claim
  path is still off: ChronoNode master merged the recipient/public-values fix (PR #4), but the
  vendored SP1 ELF/program ID has not been rebuilt and re-verified against the Solidity golden
  vector yet.
- The `ResurgenceGovernance` windows are in **L1** blocks on Arbitrum (`block.number` is the L1
  number, ~12 s), not L2 blocks. The testnet uses explicit 2/50.
