# Role check — live deployment evidence

`scripts/checkRoles.js` rebuilds the live role holders of every deployed contract from
`RoleGranted` / `RoleRevoked` logs, then re-verifies each candidate with `hasRole()`. It flags any
EOA that holds a privileged role without being explicitly approved. This page records what it
found on Arbitrum Sepolia and what must be true before mainnet.

## How to run

```bash
# Scan the deployment in deployments/resurgence-deployment-manifest-*.json
npx hardhat run scripts/checkRoles.js --network arbitrumSepolia

# Assert the *expected* holder for each privileged role (read-only; exits 1 on drift)
RPC_URL=https://arbitrum-sepolia-rpc.publicnode.com node scripts/auditLiveAuthority.js

# Fail the command if an unexpected EOA holds a role (use in CI against the live deployment)
ROLE_CHECK_STRICT=1 npx hardhat run scripts/checkRoles.js --network arbitrumSepolia

# Approve the two service keys that are meant to be EOAs
ROLE_CHECK_ALLOW="DORMANCY_ORACLE_ROLE=0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc,RELAY_MINTER_ROLE=0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc" \
  npx hardhat run scripts/checkRoles.js --network arbitrumSepolia

# Probe addresses directly when the grant predates the 5,000,000-block scan window
ROLE_CHECK_HOLDERS=0x42060A5Fc138ee019BC3F777B51c6490A1b881f0 npx hardhat run scripts/checkRoles.js --network arbitrumSepolia
```

The event scan is capped at the most recent 5,000,000 blocks because public RPCs limit the block
span of `eth_getLogs`. Grants older than that window only show up through `ROLE_CHECK_HOLDERS`, so
always pass the deployer and every known service key.

## Run: fresh Arbitrum Sepolia hub, 2026-12-13 (current testnet)

A clean hub was deployed from `main` (`deployments/resurgence-deployment-manifest-20261213T190000Z.json`).
The deployer EOA kept no role after the handover. The original run after the SP1 wiring proposal
reported **0 failures / 4 warnings** (including "no CrossChainReceiver"); after the 2026-12-15
fresh-hub `CrossChainReceiver` deployment and role renounce, the current check reports
**0 failures / 3 warnings** (the receiver roles are timelock-only; `auditLiveAuthority.js` now
reads `deployments/crosschain-hub-421614.json`). The historical SP1-wiring output was:

```text
ok    ResurgeToken.DEFAULT_ADMIN_ROLE / TIMELOCK_ROLE -> timelock
ok    StakingPoolManager.DEFAULT_ADMIN_ROLE / TIMELOCK_ROLE / EMERGENCY_PAUSER -> timelock
ok    ResurgeStakingPool.DEFAULT_ADMIN_ROLE / TIMELOCK_ROLE / EMERGENCY_PAUSER / RATE_SETTER_ROLE -> timelock
ok    RewardDistributor.DEFAULT_ADMIN_ROLE / TIMELOCK_ROLE -> timelock
warn  StakingPoolManager has no RATE_SETTER_ROLE getter (by design)
warn  no CrossChainReceiver in this hub-only deployment
warn  the historical legacy timelock still names an EOA canceller
ok    SP1DormancyVerifier.owner -> timelock; distributor verifier -> 0x481c3b5b...
warn  1,000,000 RESURGE testnet premint (990,000 held after sending 10,000 to the test wallet)

A DEADTEST demo pool was then created through governance at `0xc3FD7768A43cE0d28E018534Dc0B705D7F172314` (60s timelock after the wiring proposal shortened it from 1 hour).
```

> That premint warning was captured before the 2026-12-14 vesting move. The current read is in
> §Premint vesting rehearsal: 990,000 in the timelock-owned vesting wallet, 10,000 in the test wallet.

The older runs below are kept as history; their orphaned-timelock and EOA findings describe the
**previous** v4 deployment, not the fresh hub.

## Key rotation — BaaLS EVM submitter, 2026-12-13

The BaaLS EVM submitter key was committed in a public unit test
(`src/evm_submitter.rs`, `test_evm_address_derivation`) and derived
`0x201624cBa366250D08bCdA95e6eF64151687A447`. That address held
`DORMANCY_ORACLE_ROLE` and `RELAY_MINTER_ROLE` on the old hub and
`DORMANCY_ORACLE_ROLE` on the old claim registry, so it was treated as stolen.

Remediation, all executed:

| Action | Tx / evidence |
| --- | --- |
| Renounce `DORMANCY_ORACLE_ROLE` on old distributor | `0x7163813b34f7b24b32727ae9a15bd121d86ee97083d3523b412ea9bcdaf7a8a8` |
| Renounce `RELAY_MINTER_ROLE` on old distributor | `0xe2e545fd7ab15c0e98ead4729439bbdf2d557ec249f830b03e3ba7d1ebe424af` |
| Renounce `DORMANCY_ORACLE_ROLE` on old registry | `0x51feb31870b97171431283a31490fd8ba9049f41b345ee564a1b8901300c2621` |
| Sweep old testnet balance to the replacement | `0xb7fb6ff3327bbfc3bd7e6a590f43f0ebaf63735eb082618c704db0aeca757f4a` |
| Grant `DORMANCY_ORACLE_ROLE` to new key on fresh registry | proposal executed `0xe1a92589…3b16` |
| Grant `RELAY_MINTER_ROLE` to new key on fresh distributor | proposal executed `0x07395970…eabc` |

The replacement key is `0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc`, generated
offline and stored only in `/etc/baals/evm.env` (0600, root). It is configured as
BaaLS's `BAALS_EVM_PRIVATE_KEY`, and BaaLS logs `Signing address: 0x01dda203…eb6bc`.
The exposed key remains in git history; it must never be reused. The current unit test
uses the dummy key `0x…0001`.

A claim canary then exercised the replacement twice: BaaLS signed a synthetic proof and a real
operator-key proof, submitting claims `0x6981156f…a10c` (tx `0xa845a880…862e`, 573,850 gas) and
`0xfb0bb23a…f73d` (tx `0x0acfe8da…da84`, 488,350 gas). Each minted 400 RESURGE, bringing the test
wallet to 10,800 and `totalResurgeMinted()` to 800. BaaLS's hardcoded 500,000 gas limit was below
the first claim's usage; it now uses 1,500,000.

A third, fully live claim came from the Resurgence-specific ChronoNode ingest: a Bitcoin dormancy
scan of `1Enjoy…` produced a type-5 proof, BaaLS submitted tx `0x7365f28d…ac66`, and the registry
minted 1,200 RESURGE. The test wallet is now 12,000 and `totalResurgeMinted()` is 2,000. This
exercised the rotated BaaLS EVM key and the new 2,000/10,000 claim policy.

On 2026-12-14 the real v2 zk canary proof (wallet `112xYUtf1FjQPCdNds5BXVJjcuEMeU5CKW`) claimed
500 RESURGE via tx `0x21fdcd401dad8dc0422f115c49f07d0ac174aeefb8933a939eac86d1edfbc19f`
(block 337,714,391, gas 904,400, `ClaimMinted` claimId `0x186c9b44…eab58`). The test wallet was
then **12,500 RESURGE**, `totalSupply()` was **1,002,500**, and `totalResurgeMinted()` was **2,500**
(the 2026-12-15 cross-chain E2E later minted 416 to the bootstrap signer, taking these to
`1,002,916` and `2,916` while the test wallet stayed 12,500).
The proof was counter-signed by BaaLS; its automatic first relay failed because the V2 verifier
inherited a no-code SP1 verifier address from retired v1, repaired by governance before the
permissionless relay above. See [`testnet.md`](testnet.md).

## Key rotation — bootstrap deployer, 2026-12-13

The original deployer EOA `0x42060A5Fc138ee019BC3F777B51c6490A1b881f0` still held the 990,000
RESURGE bootstrap premint and 990,000 votes after the BaaLS rotation. It was retired rather than
left as the scripted governance signer:

| Action | Tx / evidence |
| --- | --- |
| Transfer 990,000 RESURGE to fresh signer | `0x1b2a71fcc7ed42a550eca050548c3c598506e5e2e467932ea67a33864d3cacea` |
| Sweep 0.032080496581373268 ETH to fresh signer | `0xc9777a654f49513006261c3f313cb463bcf490cbbf834b47cf318d49366a954c` |
| Delegate the fresh signer to itself | `0xf103fa07d8077c76e9673f310a708180b5909d186a6aa7f6619c136fbbcb5fd8` |

The new signer is `0x37eA10EE5fAd3b0C5862faDEb3Db888df015b911`; it held 990,000 RESURGE and
990,000 votes. The retired address holds 0 RESURGE, 0 votes, and `0.00000042` ETH dust (below the
cost of a sweep transaction). `.env` points only at the new signer and is mode `0600`.

On 2026-12-14 the premint moved into the timelock-owned vesting wallet (see the next section), so
the signer now holds 0 RESURGE and 990,000 delegated votes.

## Premint vesting rehearsal — 2026-12-14

`ResurgeVesting` is an OpenZeppelin `VestingWalletCliff` with a four-year linear schedule and a
one-year cliff. It is owned by the timelock and delegates its votes back to the bootstrap signer so
the fast-cycle testnet governance still reaches quorum.

| Action | Tx |
| --- | --- |
| Deploy `0xC72576ba6f4B3032B9D5ed613026dDBd4781f291` | `0x243841c4c79fd076c49c921073fcc232bec147692a80af1b92c759f57096a6e4` |
| Delegate the vesting votes to the signer | `0x90c273a2a5224f8adbdf8ba5e718d03b4a562ff25474d2caed6e399a400f0371` |
| Transfer ownership to the timelock | `0xd7d545fbb53a379a5982a9f4fcc85ab06bd09d356cec84bb9d4fbc1b55bd13f8` |
| Fund with 990,000 RESURGE | `0x82b7cd1f4238d26bc131fa69923e95360cf9620ffe7a11ddd10c4457da1f3671` |

Post-move reads: owner/beneficiary `0xe404…792B`, balance 990,000, delegatee `0x37eA…b911`,
signer votes 990,000, vested 0 before the cliff (cliff timestamp `1828761150`). This is the
testnet rehearsal for the mainnet gate; the mainnet deployment must repeat it against the
production treasury. `CANCELLER_ROLE` on the timelock is held by the governance contract, not an
EOA, so that half of the gate is already satisfied.

The same retired key was then swept on the v4 spokes: 1,044,092 old RESURGE, 990,000 DEADTEST and
50 LINK on Arbitrum Sepolia; 97.404 MATIC, 1,400 DEADTEST and 27 LINK on Amoy; 42 LINK and
0.003537 ETH on Base Sepolia; 25 LINK and 1.251218 ETH on Ethereum Sepolia. The final 25 LINK on
BSC Testnet was swept after funding 0.002 tBNB gas (tx `0xf23566e3…a7fb`); the old address is now
0 tBNB and 0 LINK on BSC. See `docs/testnet.md` for the full tx table.

`scripts/auditLiveAuthority.js` now uses the new signer for the premint disclosure and fails if
the retired address still holds RESURGE or votes.

## Run: Arbitrum Sepolia (421614), 2026-12-12


Head block `337,272,357`. Manifest `deployments/resurgence-deployment-manifest-20260526T053050Z.json`.

Verified with direct `hasRole()` reads against the public RPC, not only from logs.

## Run: Base Sepolia (84532), 2026-12-13

Head block `71,036,439`. Addresses from `agents.md` (spoke senders and pool), because the
spoke deployments have no manifest file.

| Contract | Role | Holder | Expected? |
| --- | --- | --- | --- |
| `CrossChainSender` (relay) `0xF389…12ea` | `DEFAULT_ADMIN_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `CrossChainSender` (relay) | `TIMELOCK_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `CrossChainSender` (CCIP) `0xe88C…0FD4` | `DEFAULT_ADMIN_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `CrossChainSender` (CCIP) | `TIMELOCK_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `DeadCoinStakingPool` (DEADBASE) `0xB4Ba…2982` | `TIMELOCK_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `DeadCoinStakingPool` (DEADBASE) | `EMERGENCY_PAUSER` | deployer EOA `0x4206…81f0` | No — should be a multisig |
| `StakingPoolManager` `0xA136…613E` | — | no roles found in the scan window | n/a |

Six unexpected EOA assignments. On a spoke this means one key can upgrade the sender and the pool.
`agents.md` describes these spokes as owner-locked by the hub timelock in places; the on-chain
state shows the deployer EOA instead. Spokes are testnet-only for now and Phase E defers them until
their own audits, so this is a Phase E prerequisite rather than a v1 blocker — but it must be
cleaned up before any spoke is promoted.

## Run: Polygon Amoy (80002), 2026-12-13

Head block `55,307,912`. The default Amoy RPC (`rpc-amoy.polygon.technology`) does not resolve from
the build environment, so this used `AMOY_RPC_URL=https://polygon-amoy-bor-rpc.publicnode.com`. The
event scan was skipped (`ROLE_CHECK_SKIP_LOGS=1`) because Amoy's deployment is far outside any
practical `eth_getLogs` window and the public RPC is slow; the two service keys were probed
directly instead.

| Contract | Role | Holder | Expected? |
| --- | --- | --- | --- |
| `ResurgenceTimelockController` (Amoy) `0xcce4…FA3` | `DEFAULT_ADMIN_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `ResurgenceTimelockController` (Amoy) | `PROPOSER_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `ResurgenceTimelockController` (Amoy) | `EXECUTOR_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `ResurgenceTimelockController` (Amoy) | `CANCELLER_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `CrossChainSender` (relay) `0xD410…a5C6` | `DEFAULT_ADMIN_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `CrossChainSender` (relay) | `TIMELOCK_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `DeadCoinStakingPool` (active) `0xA474…922D` | `EMERGENCY_PAUSER` | deployer EOA `0x4206…81f0` | No — should be a multisig |
| `CrossChainSender` (CCIP) `0x3F1E…7B5`, `StakingPoolManager` `0xBC6d…a9b` | — | no roles held by the probed keys | n/a |

The Amoy spoke timelock is entirely one EOA's: it can propose, execute and cancel on its own. That
is acceptable for a rehearsal chain but is the opposite of the governance model the docs describe,
and it must not be carried into a promoted spoke.

> **v4 history:** the `0x2016…a447` key in this table is the exposed key; it is retired and must never be reused. The fresh hub uses `0x01DD…B6Bc`.

| Contract | Role | Holder | Expected? |
| --- | --- | --- | --- |
| `CrossChainReceiver` v2 (active) `0x5B80…1A5F` | `DEFAULT_ADMIN_ROLE` | deployer EOA `0x4206…81f0` | **No** |
| `CrossChainReceiver` v2 (active) | `TIMELOCK_ROLE` | deployer EOA `0x4206…81f0` (and the hub timelock) | **No** |
| `CrossChainReceiver` v2 (active) | `EMERGENCY_PAUSER` | deployer EOA `0x4206…81f0` (and the hub timelock) | Tolerable, but should be a multisig |
| `ResurgenceTimelockController` (hub) | `CANCELLER_ROLE` | deployer EOA `0x4206…81f0` | Tolerable |
| `RewardDistributor` | `RELAY_MINTER_ROLE` | BaaLS EVMSubmitter EOA `0x2016…a447` | Yes — by design |
| `RewardDistributor` | `DORMANCY_ORACLE_ROLE` | BaaLS EVMSubmitter EOA `0x2016…a447` | Yes — legacy path is disabled, see below |
| `RewardDistributor` | `DEFAULT_ADMIN_ROLE`, `TIMELOCK_ROLE` | hub timelock `0xf412…cE87` only | Yes |
| `CrossChainReceiver` v1 (legacy, broken) | `EMERGENCY_PAUSER` | deployer EOA `0x4206…81f0` | Legacy contract, retire it |

### Finding 1 — the RESURGE token is governed by an orphaned 60-second timelock

This is the most serious result of the run, and it contradicts the trust model in `README.md`
("all privileged roles held by `TimelockController`") and `docs/audit-scope.md`.

`ResurgeToken` (`0xa95D…AfE0`):

| Role | Holder | Notes |
| --- | --- | --- |
| `TIMELOCK_ROLE` (gates UUPS upgrades) | `0x65ddC4419c34cCe678a9A6D44E05666af2B1D869` | a TimelockController with **`getMinDelay() == 60` seconds** |
| `DEFAULT_ADMIN_ROLE` | same `0x65dd…D869` | |

The current hub timelock `0xf412aD48e83a2537f017b0CbeA5A990CCEA9cE87` (minDelay 3600 s, the one
`ResurgenceGovernance.timelock()` returns and the only one governance can propose to) does **not**
hold either role on the token (`hasRole` returns `false`).

Consequences:

- The live DAO cannot upgrade `ResurgeToken`, grant or revoke `MINTER_ROLE`/`PAUSER_ROLE`, or change
  its admin. A governance vote on these matters can pass and execute while having no effect on the token.
- Upgrades of the token instead require a 60-second delay on `0x65dd…D869`. That timelock is
  self-administered (`DEFAULT_ADMIN_ROLE` is held by the timelock itself, so only a timelock
  operation can grant roles) and its `PROPOSER_ROLE` **and** `EXECUTOR_ROLE` are held by the
  legacy governance `0x2E3817C70Dc07e1Aa4239dCFfD62af28632b1228` — whose `timelock()` is
  `0x65dd…D869` and whose `token()` is this same RESURGE token. Its `CANCELLER_ROLE` is held by
  the old deployer EOA `0x9922…EB1E`.

  So the authority is not lost: it is still reachable, but only through a proposal on the **legacy**
  governance. The current governance cannot fix it, because the current governance cannot schedule
  anything on the legacy timelock.
- On mainnet a 60-second upgrade delay on the token is far below the 2-day floor Phase B requires.

**Remediation before mainnet (and on testnet, to make the rehearsal meaningful):** the holder of
`0x65dd…D869`'s proposer role (the legacy governance `0x2E3817…1228`) must schedule the batch that
grants `TIMELOCK_ROLE` and `DEFAULT_ADMIN_ROLE` to the hub timelock and then revokes both from
`0x65dd…D869`. That exact batch is built and dry-run by
[`scripts/migrateTokenAuthority.js`](../scripts/migrateTokenAuthority.js):

```bash
# Read-only: prints the batch, the current roles and the proposal description.
npx hardhat run scripts/migrateTokenAuthority.js --network arbitrumSepolia

# Actually propose → vote → queue → execute on the LEGACY governance.
DRY_RUN=false npx hardhat run scripts/migrateTokenAuthority.js --network arbitrumSepolia
```

The call order is fixed and tested (`test/TokenAuthorityPlan.test.js`): the
`DEFAULT_ADMIN_ROLE` revoke is last, because it removes the executor's own admin power and would
break any later call in the same batch. After it executes, verify with `hasRole` and re-run
`checkRoles.js` in `ROLE_CHECK_STRICT=1` mode.

### Finding 1b — the same orphaned timelock governs the pool manager and the RESURGE pool

The original run recorded the token only. Re-checking every core proxy on 2026-12-13 against the
current hub manifest shows the orphaned 60-second timelock `0x65dd…D869` also holds the
administration of the staking system:

| Contract | Roles held by `0x65dd…D869` (60 s timelock) | Consequence |
| --- | --- | --- |
| `ResurgeToken` `0xa95D…AfE0` | `DEFAULT_ADMIN_ROLE`, `TIMELOCK_ROLE` | cannot upgrade or re-role |
| `StakingPoolManager` `0x8852…23dd` | `DEFAULT_ADMIN_ROLE`, `TIMELOCK_ROLE`, `EMERGENCY_PAUSER`, `RATE_SETTER_ROLE` | cannot add/remove pools, change rates, pause, or upgrade |
| `ResurgeStakingPool` `0xC4e5…afAD` | `DEFAULT_ADMIN_ROLE`, `TIMELOCK_ROLE`, `EMERGENCY_PAUSER`, `RATE_SETTER_ROLE` | cannot change the RESURGE reward rate, pause, or upgrade |
| `RewardDistributor` `0xCDfd…f2Ed` | `EMERGENCY_PAUSER` (admin/timelock correctly on `0xf412…cE87`) | the current timelock can unpause but the orphaned one can pause |

So the active DAO can govern the distributor's minting parameters and the receiver, but it cannot
do the ordinary pool operations the UI and docs describe. Every governance proposal about a pool
rate, a new dead-coin pool, or a pool upgrade can succeed on `0xfb6d…269B` and then have no effect,
because the call lands on a timelock that does not hold the role.

The same check also shows two EOA cancellation keys:

| Timelock | `PROPOSER_ROLE` / `EXECUTOR_ROLE` | `CANCELLER_ROLE` |
| --- | --- | --- |
| current `0xf412…cE87` (3600 s) | `ResurgenceGovernance` `0xfb6d…269B` | deployer EOA `0x4206…81f0` |
| orphaned `0x65dd…D869` (60 s) | legacy governance `0x2E38…1228` | `0x9922…EB1E` |

A canceller cannot move funds, but it can cancel any queued proposal, so neither timelock is purely
governance-controlled today.

**Remediation:** the legacy governance must schedule **one batch that covers all four contracts**,
not just the token. Per contract, grant every role the new timelock must hold, revoke the
non-admin roles from `0x65dd…D869`, and revoke `DEFAULT_ADMIN_ROLE` last. On the distributor the
legacy timelock should either grant `EMERGENCY_PAUSER` to a guardian multisig and then renounce its
own copy, or simply renounce it if the current timelock's pauser is sufficient. `scripts/migrateTokenAuthority.js`
implements the token-only batch and is the template; its plan must be widened before it is run, or
the fix will move the token and leave pool governance orphaned.

### Finding 2 — the active CCIP receiver is still admin-controlled by an EOA

`CrossChainReceiver` v2 holds `DEFAULT_ADMIN_ROLE` and `TIMELOCK_ROLE` on the deployer EOA
`0x4206…81f0` as well as on the hub timelock. The receiver is upgradeable, so that EOA can upgrade
the contract that triggers bridge mints (`mintForBridge` on `RewardDistributor`). It should be
revoked from the EOA and left with the timelock only; the emergency pause role should move to a
multisig rather than an EOA.

### Finding 3 — `DORMANCY_ORACLE_ROLE` on the distributor is dead

`RewardDistributor.submitDormancyProof` always reverts `RewardDistributor_LegacyPathDeactivated`, so
the `DORMANCY_ORACLE_ROLE` grant on the distributor confers nothing. It should be revoked to keep
the role surface honest. `scripts/grantDormancyOracle.js` and `scripts/liveNonEvmProof.js` still act
on it and should be marked superseded. (The live dormancy path is `LegacyClaimRegistry`, which
grants the same role to the same EVMSubmitter and does work.)

### Remediation for findings 2 and 3

Both contracts keep `TIMELOCK_ROLE`/`DEFAULT_ADMIN_ROLE` on the hub timelock, so the current
governance can execute this cleanup directly — no legacy detour is needed (unlike finding 1).
[`scripts/revokeDeployerRoles.js`](../scripts/revokeDeployerRoles.js) builds that batch:

```bash
# Read-only: prints the current role state and the batch.
npx hardhat run scripts/revokeDeployerRoles.js --network arbitrumSepolia

# Move the pause role to a multisig and revoke the EOA's roles for real.
EMERGENCY_PAUSER_MULTISIG=0xYourMultisig DRY_RUN=false \
  npx hardhat run scripts/revokeDeployerRoles.js --network arbitrumSepolia
```

The batch grants the replacement pause role **before** revoking the deployer's, so the receiver is
never left with no emergency pauser (`test/RoleRevocationPlan.test.js` executes the batch against
real contracts and asserts this). Without `EMERGENCY_PAUSER_MULTISIG` the deployer's pause role is
revoked with no replacement, which the script warns about; set `KEEP_DEPLOYER_PAUSER=true` to leave
a human pauser in place until a multisig exists.

### Finding 4 — the deployer EOA holds the entire initial RESURGE supply

The token's `totalSupply()` is `1,044,091.999…` and address `0x4206…81f0` holds all of it.
`totalResurgeMinted()` on the distributor is `44,091.999…`, so about **1,000,000 RESURGE was
minted outside the reward distributor** (the deployment's `PREMINT_AMOUNT` path, or a direct
`mint()` before the minter role was handed to the distributor). The deployer also still holds
`CANCELLER_ROLE` on the current timelock and therefore has proposal-cancellation power.

On a testnet this is a rehearsal convenience. On mainnet it contradicts `README.md`'s "no
pre-mine by default" and would give one key 0.1% of the capped supply plus influence over
governance. Before mainnet: document the premint's purpose and destination, or burn/vest it through
the timelock, and transfer the canceller role off the deployer.

### Reproduce the whole check with one command

`scripts/auditLiveAuthority.js` asserts the expected holder for every role above instead of merely
listing who holds what. Run on the Arbitrum Sepolia hub on 2026-12-13, it reports **14 failures and
3 warnings**: the token, manager and RESURGE-pool roles are all on the legacy timelock, the
receiver's three roles are still on the deployer EOA, the SP1 verifier is owned by the deployer EOA,
and the premint gap is 1,000,000 RESURGE. The command exits non-zero, so it can gate a redeploy:

```bash
RPC_URL=https://arbitrum-sepolia-rpc.publicnode.com node scripts/auditLiveAuthority.js
```

## Mainnet gate

Before any mainnet deployment, all of the following must hold, with the output pasted into this file:

1. `ROLE_CHECK_STRICT=1` passes on the target deployment, with only the approved service EOAs listed.
2. No EOA holds `DEFAULT_ADMIN_ROLE` or `TIMELOCK_ROLE` on any contract.
3. `ResurgeToken.TIMELOCK_ROLE` and `DEFAULT_ADMIN_ROLE` are held by the mainnet timelock, whose
   `getMinDelay()` is at least 2 days (`scripts/lib/timelockDelay.js`).
4. Each paused/emergency role is held by a multisig, not a single key.
5. `scripts/minting/printMintingPlan.js` shows every non-staking claim path disabled at launch.

Every deploy now runs this check for you: `scripts/deployResurgenceProtocol.js` finishes with
`assertTrustModel` (`scripts/lib/trustModel.js`), which fails the deployment unless the governance
timelock holds each privileged role, that timelock is a contract, and the deployer EOA kept none.
That assertion exists because this class of drift went unnoticed on testnet.

## Known limitation

`AccessControl` is not enumerable, so holders are reconstructed from logs plus the
`ROLE_CHECK_HOLDERS` probe. A grant and a revoke that both happened before the scan window will not
be seen unless the address is passed in `ROLE_CHECK_HOLDERS`. Treat a clean run as evidence, not proof.
