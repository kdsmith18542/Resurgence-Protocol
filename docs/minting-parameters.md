# Minting parameters — proposal for governance review

> **Update 2026-12-17: the zk dormancy bounty is removed.** The zk claim path (claim type 8,
> `submitZkDormancyClaim`/`V2`), the direct SP1 mint (`verifyAndMint`) and the SP1 verifier contracts
> are gone from the code; the per-chain zk reward and threshold settings no longer exist in the
> params files. The live testnet still runs the old canary until the timelock upgrades the proxies
> (see [`testnet.md`](testnet.md)). The sections below describe the code after the removal; the
> live-values table is a snapshot of the testnet before that upgrade.

> **Status: proposal + live testnet snapshot.** The numbers in
> [`scripts/minting/params.testnet.js`](../scripts/minting/params.testnet.js) and
> [`scripts/minting/params.mainnet.js`](../scripts/minting/params.mainnet.js) are the pre-agreed
> launch/whenEnabled plan, not a live read. The live Arbitrum Sepolia hub currently runs a smaller
> attested-claim canary with different epoch caps and the old zk canary values; the table below is the live
> read on 2026-12-15. `[CODE]` = a value in the contracts; `[PROPOSED]` = a choice made here.
> See [`economics.md`](economics.md) §0 and [`tokenomics-review.md`](tokenomics-review.md).

This covers the open Phase A item: choose the per-chain reward and dormancy limits, the epoch caps, the
relayer limits, and leave the non-staking claim types off on testnets. It does not touch contracts or the
frontend.

### Live testnet values (read 2026-12-15, before the bounty-removal upgrade)

| Setting | Live Arbitrum Sepolia |
|---|---|
| `epochDuration` | 86,400 s (1 day) |
| `maxRewardPerWalletPerEpoch` | 10,000 RESURGE |
| `maxRewardPerChainPerEpoch` | 20,000 RESURGE |
| `maxRewardGlobalPerEpoch` | 50,000 RESURGE |
| Relay limits | 1,000 / 10,000 per 86,400 s (testnet rehearsal; authorized sender/receiver wired 2026-12-15) |
| `sp1RewardAmount` | 0 (direct path off; removed in code) |
| Native pool | 0.25 RESURGE/s, `maxBoostBps=10000` (1x launch cap) |
| `zkRewardPerClaim(bitcoin)` / `(dogecoin)` | 500 / 0 (removed in code) |
| `minThresholdBlocks(bitcoin)` / `(dogecoin)` | 10 / 0 (removed in code) |
| Claim paths | attested **on**, zk v2 **testnet canary on** (BTC 10 blocks, 500 bounty), relay and CCIP bridge **on for the bounded Base Sepolia testnet rehearsal** (2026-12-15), direct SP1 **off**; mainnet plan keeps non-staking paths off |
| Verifier program ID (removed in code) | `SP1DormancyVerifierV2` `0x22C9…FD6E`, SP1 verifier `0xE780…3Ced1`, program `0x003a5fbe…f986d6`, BTC threshold 10, freshness 600s (tightened 2026-12-14), nonceLag 3; real canary `ClaimMinted` 500 verified 2026-12-14; v1 verifier retired from the path |

The live caps are tighter than the contract defaults (100k/1M/1M per 7 days) and are testnet
rehearsal values, not the mainnet proposal. The zk path on the live testnet was a dormancy bounty
(first valid claim wins, no owner proof). It is removed from the code and from the plan; the testnet
canary stops once the timelock upgrade in [`testnet.md`](testnet.md) is executed.

## (a) The mint paths, their guards, and their state at launch

| Path | Entry point | Guard | Rate limit enforced on chain | At launch |
|---|---|---|---|---|
| Staking pool | `mintAndDistribute` (`RewardDistributor.sol:222`) | `authorizedStakingPools[msg.sender]` (`:223`) | **none** — only `maxMintSupply` (`:225-226`) | **On**, out of scope here (pools are live; see `docs/economics.md` §1.3) |
| Relay | `mintForRelay` (`:245`) | `RELAY_MINTER_ROLE` (`:253`), approved `(sourceChainId, crossSender)` (`:256`), replay key (`:258-260`) | per-tx `maxRelayMintPerTx`, per-period `maxRelayMintPerPeriod` over `relayPeriodDuration` (`:275-286`), fail-closed when any is 0 (`:276-278`) | **Off**: limits 0, no role holder |
| Bridge | `mintForBridge` (`:336`) | `authorizedBridges[msg.sender]` (`:337`) | none in this contract; the receiver caps per message | **Off**: no authorized receiver |
| Legacy dormancy | `submitDormancyProof` (`:469`) | `DORMANCY_ORACLE_ROLE` (`:477`) | body is `revert RewardDistributor_LegacyPathDeactivated()` (`:478`) | **Deactivated in code** |
| Oracle-attested claim | `LegacyClaimRegistry.submitLegacyClaim` (`:274`) | `DORMANCY_ORACLE_ROLE` | epoch caps via `DormancyRewardController.mintReward` (`:225-245`) | **Live testnet canary on** (BaaLS role); mainnet launch plan **off** |
| Attested transfer/burn claim | `LegacyClaimRegistry.submitTransferClaim` (`:284`) | EIP-712 attestation from a `DORMANCY_ORACLE_ROLE` signer; `TransferToVault`/`BurnProof` only | epoch caps via `mintReward` | Off until a claim policy is enabled |

The zk dormancy claim (`submitZkDormancyClaimV2`) and the direct SP1 mint (`verifyAndMint`) were
removed on 2026-12-17. Claim type 8 (`ZkDormancyProof`) is retired: every entry point refuses it.

The only path with no epoch or period cap and a caller-supplied amount is the staking-pool path, which
this document does not change. Every legacy-coin claim goes through `DormancyRewardController.mintReward`
and its epoch caps.

## (b) The numbers

### Launch values — what governance should set now

Both networks launch with every non-staking path closed. The plan deliberately writes zeros rather than
leaving values unset, because the deployed `DormancyRewardController` proxy was initialized to
100,000 / 1,000,000 / 1,000,000 RESURGE per 7-day epoch (see below). Those
defaults are live today and are the single largest issuance allowance in the system (`DormancyRewardController.sol:148-150`).

| Setting | Testnet (421614) | Mainnet (42161) | What it bounds | Reasoning |
|---|---|---|---|---|
| `epochDuration` | 1 day (86,400 s) | 7 days (604,800 s) | Only how often the caps reset; epochs advance lazily inside `mintReward` (`:157-164`) | Testnet: a day makes resets observable. Mainnet: a week is the smallest window a human can review before the next one, and matches initialize |
| `maxRewardPerWalletPerEpoch` | 0 | 0 | Nothing while 0; when set, one wallet's epoch take (`:232-233`) | 0 blocks minting through the controller |
| `maxRewardPerChainPerEpoch` | 0 | 0 | One source chain's epoch take (`:235-236`) | 0 |
| `maxRewardGlobalPerEpoch` | 0 | 0 | **Total** issuance through the claim path per epoch (`:238-239`); 0 reverts `GlobalCapExceeded` | 0. This is the number that actually bounds the path, because per-wallet and per-chain caps can be split |
| `setRelayLimits` | 0, 0, 0 | 0, 0, 0 | Relay minting; any zero reverts `RelayLimitsNotSet` (`RewardDistributor.sol:276-278`) | Fail-closed: the relay cannot mint without a timelock vote |
| `nonEvmRewardAmount` | 0 | 0 | Nothing — no live path reads it (`RewardDistributor.sol:99`, `:469-479`) | Pinned to 0 so it cannot look like an active setting |

`claimPaths`: `relay: false`, `bridge: false` on both networks. The zk and SP1-direct switches were
removed with the bounty.

### Values to set once the relay is audited

| Setting | Testnet | Mainnet | What it bounds in the worst case | Reasoning |
|---|---|---|---|---|
| `epochDuration` | 1 day | 7 days | Caps reset cadence | as above |
| `maxRewardPerWalletPerEpoch` | 50 | 1,000 | One wallet's take per epoch | A wallet may claim for many source addresses; this caps the total |
| `maxRewardPerChainPerEpoch` | 200 | 10,000 | One chain's take per epoch | Keeps one chain's incident from consuming the whole epoch |
| `maxRewardGlobalPerEpoch` | 500 | 25,000 | **Total claim issuance**: 500/day (testnet) or 1.3M/yr (mainnet) = **0.26% of the 500M `maxMintSupply`** | A compromised oracle can mint at most this per epoch; the cap makes that a budgeted loss, not a supply event |
| `setRelayLimits` | 10, 25, 1 day | 250, 500, 1 day | A compromised `RELAY_MINTER_ROLE` key mints at most 25 (testnet) or 500 (mainnet) RESURGE per day, 182,500/yr — and only for a whitelisted `(sourceChainId, sender)` with an unused nonce (`RewardDistributor.sol:256-260`) | 500/day keeps a stolen key to a small daily loss. A week-long period would let the same key mint seven times as much before review |

Invariant enforced by the test: `maxRewardPerWalletPerEpoch <= maxRewardPerChainPerEpoch <=
maxRewardGlobalPerEpoch`, `relayPeriodDuration <= 30 days`, `maxRelayMintPerTx <= maxRelayMintPerPeriod`,
and every mainnet number >= the testnet number.

## (c) Who holds which role

| Role | Contract(s) | Recommendation | Why |
|---|---|---|---|
| `TIMELOCK_ROLE` (and `DEFAULT_ADMIN_ROLE`) | `RewardDistributor`, `DormancyRewardController`, `LegacyClaimRegistry` (`:23`) | The timelock, and nothing else. Its proposer/executor should be a multisig smart account | Every setter in this document is behind it (`RewardDistributor.sol:308`, `DormancyRewardController.sol:256-293`). `initialize` grants the deployer a temporary copy; confirm it was renounced, as `scripts/checkRoles.js` does |
| `SP1_VERIFIER_ROLE` (`RewardDistributor.sol:39`) | `RewardDistributor` | **Nobody. Revoke any holder** | Deprecated: the function it gated (`verifyAndMint`) was removed on 2026-12-17. The constant stays so existing holders can still be revoked |
| `DORMANCY_ORACLE_ROLE` | `RewardDistributor.sol:34`, `LegacyClaimRegistry.sol:25` | On `LegacyClaimRegistry`: the rotated BaaLS EVMSubmitter (`0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc`; the old `0x2016…a447` key is exposed and retired), and only while the attested-claim path is open. On `RewardDistributor`: **no holder** | The `RewardDistributor` copy is now dead — its only consumer `submitDormancyProof` always reverts (`:469-479`). On the registry it still gates `submitLegacyClaim` (`:274`) and signs the EIP-712 attestations for permissionless transfer claims (`submitTransferClaim`, `:284`) |
| `RELAY_MINTER_ROLE` (`RewardDistributor.sol:37`) | `RewardDistributor` | Nobody at launch. The BaaLS EVMSubmitter when the relay ships, granted by timelock proposal | `scripts/proposeRelayMinterRole.js:34-40` already builds that `grantRole` call. Even then the relay caps (§b) bound the key. The BaaLS `RelayWatcher` should hold nothing on the hub: it only watched spokes |
| `RISK_MANAGER_ROLE` (`LegacyClaimRegistry.sol:27`) | `LegacyClaimRegistry` | The timelock at launch; a separate multisig once a review desk exists | It can release quarantined claims, which mints (`releaseClaim`, `:395`). It should not share a key with the oracle that submits them |
| `EMERGENCY_PAUSER` (`RewardDistributor.sol:30`) | `RewardDistributor` | A separate guardian multisig | It can stop minting but not start or redirect it (`:482`); `unpause` needs `DEFAULT_ADMIN_ROLE` (`:487`) |

What the BaaLS EVMSubmitter should hold, in one line: `DORMANCY_ORACLE_ROLE` on `LegacyClaimRegistry` and,
once the relay is audited, `RELAY_MINTER_ROLE` on `RewardDistributor` — and **not** `SP1_VERIFIER_ROLE`,
which is deprecated and should have no holder.

## (d) zk-program hand-off (retired)

> **Retired 2026-12-17.** The zk dormancy bounty, its SP1 verifier contracts and the public-values
> layout this section used to pin are removed from the code. Resurgence no longer consumes the
> external `chrononode-zkvm-program` or its checkpoint feed. The old text is in git history.

## (e) Testnet switch state and the mainnet rule

The live Arbitrum Sepolia hub still runs the old bounded zk v2 canary (BTC only) until the
timelock upgrades the `RewardDistributor`, `LegacyClaimRegistry` and `DormancyRewardController`
proxies to the code without the bounty; the steps are in [`testnet.md`](testnet.md). After that
upgrade the canary's settings are unreachable. The rule for mainnet is:
**keep `relay` and `bridge` off, and keep the attested paths off on mainnet until
[`mainnet-readiness.md`](mainnet-readiness.md) gates pass**:

- Relay: all three limits 0 (`RewardDistributor.sol:276-278`) and no `RELAY_MINTER_ROLE` holder.
- `SP1_VERIFIER_ROLE`: no holder (the role is deprecated).
- Bridge: `authorizedBridges` empty (`:337`).
- Legacy dormancy: `submitDormancyProof` reverts unconditionally (`RewardDistributor.sol:478`).

Verify with reads only (`npx hardhat console --network arbitrumSepolia`, then paste):

```js
const rd = await ethers.getContractAt("RewardDistributor", process.env.MINTING_REWARD_DISTRIBUTOR);
const c  = await ethers.getContractAt("DormancyRewardController", process.env.MINTING_DORMANCY_CONTROLLER);
const r  = await ethers.getContractAt("LegacyClaimRegistry", process.env.MINTING_CLAIM_REGISTRY);
for (const f of ["maxRelayMintPerTx","maxRelayMintPerPeriod","relayPeriodDuration","nonEvmRewardAmount"]) console.log(f, await rd[f]());
console.log("global cap", await c.maxRewardGlobalPerEpoch());
const p = await r.defaultPolicy(); console.log("defaultPolicy.enabled", p.enabled);
console.log("SP1_VERIFIER_ROLE held?", (await rd.getRoleMemberCount(await rd.SP1_VERIFIER_ROLE())) > 0n);
```

For the **proposal** values, every number is 0, `enabled` is false and no role is held. The **live
testnet** is different: caps 10k/20k/50k per day and the attested policy is enabled; use the live
table above. `scripts/checkRoles.js` rebuilds role holders from `RoleGranted`/`RoleRevoked` and is the
better check for the role rows.

## (f) Where the code does not match the docs or TODO

1. **`nonEvmRewardAmount` is dead state.** `submitDormancyProof` always reverts
   (`RewardDistributor.sol:469-479`) and no other function reads the variable (`:99`, `:453`), yet
   `scripts/liveNonEvmProof.js:57-60` still refuses to run when it is 0. It is pinned to 0 here.
2. **`DORMANCY_ORACLE_ROLE` on `RewardDistributor` is now unused.** Its only consumer is the deactivated
   function (`:477-478`), yet `scripts/grantDormancyOracle.js:4` still builds a governance proposal to
   grant it there, while the live grant is on the registry (`scripts/proposeLaceConfig.js:50-61`,
   `LegacyClaimRegistry.sol:25`, `:274`). Granting the `RewardDistributor` copy now buys nothing; the
   registry one is the decision that matters.
3. **The zk dormancy thresholds are gone.** The 262,800-block BTC / 2,628,000-block DOGE windows only
   applied to the zk bounty and were removed with it on 2026-12-17.
4. **`submitLegacyClaim` refuses claim type 8.** `ZkDormancyProof` is retired; every entry point refuses
   it with `LegacyClaimRegistry_ClaimTypeRetired`.
5. **`setEpochDuration` is bounded.** Fixed: it now requires 1 hour–365 days
   (`DormancyRewardController.sol:256`), so a zero or absurd duration can no longer reset the
   epoch on every call and silently disable the caps.
6. **The confidence multiplier is not applied when minting.** `calculateAndVerifyReward` scales by
   `getConfidenceMultiplier` (`DormancyRewardController.sol:170-181`), but `mintReward` mints the
   amount it is given unchanged (`:225-245`). Multipliers only matter to off-chain quoting.
7. **The chain-ID encoding is inconsistent across repo scripts.** `scripts/proposeLaceConfig.js:20` and
   `scripts/checkRegistryState.js:9` use right-padded ASCII; `scripts/liveNonEvmProof.js:21` uses
   `keccak256("bitcoin")`. On chain, `encodeBytes32String` is what the tests and the LACE scripts use, so
   the params files must use it too.
8. **`maxRewardPerChainPerEpoch` is redundant at its initialize default.** It equals
   `maxRewardGlobalPerEpoch` (both 1,000,000, `DormancyRewardController.sol:149-150`), so at defaults the
   per-chain number never binds. This proposal sets per-chain well below global so it does.
9. **The recorded testnet controller address was not an address.** `plan.md:560` had a 39-hex
   string; `scripts/minting/params.testnet.js` now defaults to the fresh hub controller
   `0x381866a63B43918B968ddF2F659abbe9c72919aB` and the other fresh hub addresses. Always re-read
   them from `deployments/resurgence-deployment-manifest-20261213T190000Z.json` before queueing.
