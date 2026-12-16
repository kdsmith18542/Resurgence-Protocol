# Minting parameters — proposal for governance review

> **Status: proposal + live testnet snapshot.** The numbers in
> [`scripts/minting/params.testnet.js`](../scripts/minting/params.testnet.js) and
> [`scripts/minting/params.mainnet.js`](../scripts/minting/params.mainnet.js) are the pre-agreed
> launch/whenEnabled plan, not a live read. The live Arbitrum Sepolia hub currently runs a smaller
> attested-claim canary with different epoch caps and staged zk values; the table below is the live
> read on 2026-12-15. `[CODE]` = a value in the contracts; `[PROPOSED]` = a choice made here.
> See [`economics.md`](economics.md) §0 and [`tokenomics-review.md`](tokenomics-review.md).

This covers the open Phase A item: choose the per-chain reward and dormancy limits, the epoch caps, the
relayer limits, leave the non-staking claim types off on testnets, and write down what the external zk
program must send. It does not touch contracts, the zk program, or the frontend.

### Live testnet values (updated 2026-12-15)

| Setting | Live Arbitrum Sepolia |
|---|---|
| `epochDuration` | 86,400 s (1 day) |
| `maxRewardPerWalletPerEpoch` | 10,000 RESURGE |
| `maxRewardPerChainPerEpoch` | 20,000 RESURGE |
| `maxRewardGlobalPerEpoch` | 50,000 RESURGE |
| Relay limits | 1,000 / 10,000 per 86,400 s (testnet rehearsal; authorized sender/receiver wired 2026-12-15) |
| `sp1RewardAmount` | 0 (direct path off) |
| Native pool | 0.25 RESURGE/s, `maxBoostBps=10000` (1x launch cap) |
| `zkRewardPerClaim(bitcoin)` / `(dogecoin)` | 500 / 0 |
| `minThresholdBlocks(bitcoin)` / `(dogecoin)` | 10 / 0 |
| Claim paths | attested **on**, zk v2 **testnet canary on** (BTC 10 blocks, 500 bounty), relay and CCIP bridge **on for the bounded Base Sepolia testnet rehearsal** (2026-12-15), direct SP1 **off**; mainnet plan keeps non-staking paths off |
| Verifier program ID | `SP1DormancyVerifierV2` `0x22C9…FD6E`, SP1 verifier `0xE780…3Ced1`, program `0x003a5fbe…f986d6`, BTC threshold 10, freshness 600s (tightened 2026-12-14), nonceLag 3; real canary `ClaimMinted` 500 verified 2026-12-14; v1 verifier retired from the path |

The live caps are tighter than the contract defaults (100k/1M/1M per 7 days) and are testnet
rehearsal values, not the mainnet proposal. The zk path is a **dormancy bounty** (first valid claim
wins, no owner proof); see [`economics.md`](economics.md) §4.5.

## (a) The mint paths, their guards, and their state at launch

| Path | Entry point | Guard | Rate limit enforced on chain | At launch |
|---|---|---|---|---|
| Staking pool | `mintAndDistribute` (`RewardDistributor.sol:236`) | `authorizedStakingPools[msg.sender]` (`:237`) | **none** — only `maxMintSupply` (`:239-240`) | **On**, out of scope here (pools are live; see `docs/economics.md` §1.3) |
| Relay | `mintForRelay` (`:259`) | `RELAY_MINTER_ROLE` (`:267`), approved `(sourceChainId, crossSender)` (`:270`), replay key (`:272-274`) | per-tx `maxRelayMintPerTx`, per-period `maxRelayMintPerPeriod` over `relayPeriodDuration` (`:289-301`), fail-closed when any is 0 (`:290-292`) | **Off**: limits 0, no role holder |
| Bridge | `mintForBridge` (`:345`) | `authorizedBridges[msg.sender]` (`:346`) | none in this contract; the receiver caps per message | **Off**: no authorized receiver |
| SP1 direct | `verifyAndMint` (`:503`) | `SP1_VERIFIER_ROLE` (`:513`), verifier set (`:514`), proof accepted (`:520-528`) | **none** — the NatSpec says so (`:490-493`); amount is fixed at `sp1RewardAmount` (`:530-534`) | **Off**: role unheld, reward 0 |
| Legacy dormancy | `submitDormancyProof` (`:478`) | `DORMANCY_ORACLE_ROLE` (`:486`) | body is `revert RewardDistributor_LegacyPathDeactivated()` (`:487`) | **Deactivated in code** |
| zk dormancy claim | `LegacyClaimRegistry.submitZkDormancyClaimV2` (`LegacyClaimRegistry.sol`) | claim type must be `ZkDormancyProof`, `zkRewardPerClaim != 0`, policy `zkProofEnabled`, `zkProofVersion(chain) == 2`, `SP1DormancyVerifierV2.authorizedCallers[controller]`, `minThresholdBlocks != 0` | epoch caps in `DormancyRewardController.mintReward` | **Live testnet canary** (BTC 10 blocks, 500 RESURGE, V2 verifier, timelock-owned); **mainnet off** until audit + challenge/independent-indexer gates |
| Oracle-attested claim | `LegacyClaimRegistry.submitLegacyClaim` (`:271`) | `DORMANCY_ORACLE_ROLE` (`:274`) | epoch caps via `mintReward` | **Live testnet canary on** (BaaLS role); mainnet launch plan **off** |

Two things follow from the table. First, the only path with no epoch or period cap and a caller-supplied
amount is the staking-pool path, which this document does not change. Second, the zk claim path has four
independent off switches, and the mainnet launch plan keeps all four off until the audit/challenge
gates pass. The live testnet currently has the attested path and the bounded zk v2 canary on
(`zkProofVersion=2`, BTC min threshold 10, 500 RESURGE fixed bounty, `zkProofEnabled=true`);
the staged production values are not live.

## (b) The numbers

### Launch values — what governance should set now

Both networks launch with every non-staking path closed. The plan deliberately writes zeros rather than
leaving values unset, because the deployed `DormancyRewardController` proxy was initialized to
100,000 / 1,000,000 / 1,000,000 RESURGE per 7-day epoch (`DormancyRewardController.sol:149-152`). Those
defaults are live today and are the single largest issuance allowance in the system.

| Setting | Testnet (421614) | Mainnet (42161) | What it bounds | Reasoning |
|---|---|---|---|---|
| `epochDuration` | 1 day (86,400 s) | 7 days (604,800 s) | Only how often the caps reset; epochs advance lazily inside `mintReward` (`:159-165`) | Testnet: a day makes resets observable. Mainnet: a week is the smallest window a human can review before the next one, and matches initialize (`:149`) |
| `maxRewardPerWalletPerEpoch` | 0 | 0 | Nothing while 0; when set, one wallet's epoch take (`:291-292`) | 0 blocks minting through the controller |
| `maxRewardPerChainPerEpoch` | 0 | 0 | One source chain's epoch take (`:294-295`) | 0 |
| `maxRewardGlobalPerEpoch` | 0 | 0 | **Total** issuance through the claim path per epoch (`:297-298`); 0 reverts `GlobalCapExceeded` (`:70-71`) | 0. This is the number that actually bounds the path, because per-wallet and per-chain caps can be split |
| `setRelayLimits` | 0, 0, 0 | 0, 0, 0 | Relay minting; any zero reverts `RelayLimitsNotSet` (`:290-292`) | Fail-closed: the relay cannot mint without a timelock vote |
| `sp1RewardAmount` | 0 | 0 | Per `verifyAndMint` call (`:530-534`) | 0 makes an accidental role grant mint nothing |
| `nonEvmRewardAmount` | 0 | 0 | Nothing — no live path reads it (`:109`, `:478-488`) | Pinned to 0 so it cannot look like an active setting |
| `zkRewardPerClaim(bitcoin)` / `(dogecoin)` | 0 / 0 | 0 / 0 | Per zk claim; 0 reverts `ZkRewardNotSet` (`LegacyClaimRegistry.sol:404-406`) | 0 keeps the claim type unusable even if a policy is switched on by mistake |
| `minThresholdBlocks(bitcoin)` / `(dogecoin)` | 0 / 0 | 0 / 0 | Per-chain zk enablement; 0 reverts `ChainNotEnabled` (`SP1Verifier.sol:157-158`) | 0 for the same reason |

`claimPaths`: `zkDormancy: false`, `relay: false`, `bridge: false`, `sp1Direct: false` on both networks.

### Values to set once the zk program ships and the relay is audited

| Setting | Testnet | Mainnet | What it bounds in the worst case | Reasoning |
|---|---|---|---|---|
| `zkRewardPerClaim(bitcoin)` | 25 | 250 | Per claim, fixed by governance; the claimant cannot choose it (`LegacyClaimRegistry.sol:404-406`) | BTC dormancy is the scarce, well-understood case; DOGE wallets are far more numerous, so the DOGE amount is smaller |
| `zkRewardPerClaim(dogecoin)` | 25 | 150 | as above | as above |
| `minThresholdBlocks(bitcoin)` | 1,440 (≈10 days at 10 min) | 262,800 (≈5 years) | How old the dormancy must be — the cheapest sybil filter (`SP1Verifier.sol:157-162`) | A five-year window makes buying an eligible wallet expensive. The contract's NatSpec now says 262,800 blocks ≈ 5 years (`DormancyRewardController.sol:241`); earlier drafts used 26,280 (~182 days) by mistake. |
| `minThresholdBlocks(dogecoin)` | 14,400 (≈10 days at 1 min) | 2,628,000 (≈5 years) | as above | DOGE has 1-minute blocks, so the same wall-clock window needs 10× the blocks |
| `epochDuration` | 1 day | 7 days | Caps reset cadence | as above |
| `maxRewardPerWalletPerEpoch` | 50 | 1,000 | One wallet: 2 testnet claims / 4 BTC claims | A wallet may claim for many source addresses; this caps the total |
| `maxRewardPerChainPerEpoch` | 200 | 10,000 | One chain: 8 testnet claims / 40 BTC claims per epoch | Keeps one chain's incident from consuming the whole epoch |
| `maxRewardGlobalPerEpoch` | 500 | 25,000 | **Total claim issuance**: 500/day (testnet) or 1.3M/yr (mainnet) = **0.26% of the 500M `maxMintSupply`** | A compromised oracle or zk relayer can mint at most this per epoch; the cap makes that a budgeted loss, not a supply event |
| `setRelayLimits` | 10, 25, 1 day | 250, 500, 1 day | A compromised `RELAY_MINTER_ROLE` key mints at most 25 (testnet) or 500 (mainnet) RESURGE per day, 182,500/yr — and only for a whitelisted `(sourceChainId, sender)` with an unused nonce (`RewardDistributor.sol:270-274`) | 250 is one claim's worth; 500/day is two. A week-long period would let the same key mint seven times as much before review |
| `sp1RewardAmount` | 5 | 250 | **Unbounded per epoch** (`:490-493`): the only limits are `maxMintSupply` remaining and one claim per source wallet (`SP1Verifier.sol:171-173`). Worst case is the remaining mint ceiling | 250 matches a BTC claim. The amount is not the real limit; see §c — the role must stay unheld |

Invariant enforced by the test: `maxRewardPerWalletPerEpoch <= maxRewardPerChainPerEpoch <=
maxRewardGlobalPerEpoch`, `relayPeriodDuration <= 30 days`, `maxRelayMintPerTx <= maxRelayMintPerPeriod`,
and every mainnet number >= the testnet number.

## (c) Who holds which role

| Role | Contract(s) | Recommendation | Why |
|---|---|---|---|
| `TIMELOCK_ROLE` (and `DEFAULT_ADMIN_ROLE`) | `RewardDistributor.sol:29`, `DormancyRewardController.sol:20`, `LegacyClaimRegistry.sol:22` | The timelock, and nothing else. Its proposer/executor should be a multisig smart account | Every setter in this document is behind it (`RewardDistributor.sol:318`, `DormancyRewardController.sol:312-336`, `LegacyClaimRegistry.sol:562`). `initialize` grants the deployer a temporary copy (`RewardDistributor.sol:211-212`, `DormancyRewardController.sol:145-146`, `LegacyClaimRegistry.sol:246-248`); confirm it was renounced, as `scripts/checkRoles.js` does |
| `SP1_VERIFIER_ROLE` (`RewardDistributor.sol:39`) | `RewardDistributor` | **Nobody at launch. If it is ever granted, only to a reviewed relayer contract — never an EOA** | `verifyAndMint` has no epoch cap (`:490-493`) and mints a fixed amount per call, so the role is a direct, uncapped mint key. The public zk claim path does not need it: `submitZkDormancyClaim` goes through `DormancyRewardController.mintReward` and its epoch caps (`LegacyClaimRegistry.sol:429-442`) |
| `DORMANCY_ORACLE_ROLE` | `RewardDistributor.sol:35`, `LegacyClaimRegistry.sol:24` | On `LegacyClaimRegistry`: the rotated BaaLS EVMSubmitter (`0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc`; the old `0x2016…a447` key is exposed and retired), and only while the attested-claim path is open. On `RewardDistributor`: **no holder** | The `RewardDistributor` copy is now dead — its only consumer `submitDormancyProof` always reverts (`:478-488`). On the registry it still gates `submitLegacyClaim` (`:274`) and the EIP-712 attestations for permissionless transfer claims (`:358-371`) |
| `RELAY_MINTER_ROLE` (`RewardDistributor.sol:37`) | `RewardDistributor` | Nobody at launch. The BaaLS EVMSubmitter when the relay ships, granted by timelock proposal | `scripts/proposeRelayMinterRole.js:34-40` already builds that `grantRole` call. Even then the relay caps (§b) bound the key. The BaaLS `RelayWatcher` should hold nothing on the hub: it only watched spokes |
| `RISK_MANAGER_ROLE` (`LegacyClaimRegistry.sol:26`) | `LegacyClaimRegistry` | The timelock at launch; a separate multisig once a review desk exists | It can release quarantined claims, which mints (`:459-476`). It should not share a key with the oracle that submits them |
| `EMERGENCY_PAUSER` (`RewardDistributor.sol:31`) | `RewardDistributor` | A separate guardian multisig | It can stop minting but not start or redirect it (`:557-560`); `unpause` needs `DEFAULT_ADMIN_ROLE` (`:563-565`) |
| Ownership of `SP1DormancyVerifier` | `SP1Verifier.sol:94` | Acquired by the timelock via `Ownable2Step` (`:20-26`) | The owner can swap the verifier or the program ID (`:246-274`), i.e. forge attestations. The testnet deployment was made by an EOA (`deployments/contracts/sp1-verifier.json`), so **confirm the transfer happened** before scheduling `setMinThresholdBlocks` |

What the BaaLS EVMSubmitter should hold, in one line: `DORMANCY_ORACLE_ROLE` on `LegacyClaimRegistry` and,
once the relay is audited, `RELAY_MINTER_ROLE` on `RewardDistributor` — and **not** `SP1_VERIFIER_ROLE`,
because that role can mint without any epoch cap.

## (d) zk-program hand-off

> **v2 supersedes this section’s v1 layout.** The live testnet canary uses `SP1DormancyVerifierV2`
> and the checkpoint/SMT guest (`0x003a5fbe…f986d6`, ELF sha256 `88255a49…3bfb7e`). Its committed
> public values are `expectedPublicValuesV2(sourceChainId, walletAddress, dormantSince, current,
> threshold, recipient, tipHash, activityRoot, lastActivity, firstSeen)` (ABI-encoded dynamic string:
> 416 bytes for a wallet ≤64 bytes, up to 480 bytes at the 128-byte canonical limit) and its claim
> hash is `computeProofHashV2` over the same fields including `tipHash`/`activityRoot`; source
> address hash is `keccak256(bytes(canonicalWallet))`. See [`zk-plan-v2.md`](zk-plan-v2.md) §4 and
> `test/vectors/zk-v2-vectors.json`. The v1 layout below documents the retired verifier and must
> not be used for new proofs.

The legacy v1 external SP1 guest program (the `chrononode-zkvm-program`, not in this repo) emitted
exactly one committed public-values byte string, equal to the ABI encoding of this tuple:

```
abi.encode(bytes32 chainId, string walletAddress, uint64 dormantSinceBlock,
           uint64 currentBlock, uint64 thresholdBlocks, address recipient)
```

- **Source of truth:** `SP1DormancyVerifier.expectedPublicValues` (`SP1Verifier.sol:104-113`).
- **How it is checked:** `keccak256(publicInputs) == keccak256(expectedPublicValues(...))`
  (`SP1Verifier.sol:165-168`). The bytes are compared as encoded — no length prefix, no extra fields, no
  reordering.
- **The sixth field is the change.** `recipient` (the EVM address that receives RESURGE) must be committed
  by the proof; without it a proof for a dormant wallet could be replayed to a different recipient. This is
  the field the minting-hardening PR added (`SP1Verifier.sol:100-113`, interface
  `ISP1DormancyVerifier.sol:10-19`), and the reason the claim paths stay off.
- **What the program must change:** `recipient` is already committed in the rebuilt 32-bit guest; the
  remaining blocker is checkpoint/SMT anchoring, not the encoding. See
  [`zk-plan-v2.md`](zk-plan-v2.md). The resulting program ID (the SP1 vkey, `SP1Verifier.sol:11`, `:35`)
  changes; the timelock must call `setDormancyProgramId` (`:270-274`) — and `setSP1Verifier`
  (`:246-250`) if the Succinct verifier contract itself changes.
- **The bytes go to Succinct verbatim.** `verifyDormancyProof` passes `publicInputs` and `proof` straight to
  `ISP1Verifier.verifyProof(programVKey, publicValues, proofBytes)` (`SP1Verifier.sol:177-181`), and the
  wrapper's own commitment check is keccak, so the guest must commit this exact string as the program's
  public values (the Succinct verifier hashes that same string into the proof's public-values digest).
- **The layout is pinned by a test:** [`test/ZkPublicValuesVector.test.js`](../test/ZkPublicValuesVector.test.js)
  fixes a known vector and states the guest's obligations concretely — the encoding is 288 bytes, `walletAddress`
  sits behind a `0xc0` dynamic-string offset (it is a `string`, not `bytes`), and `recipient` is the sixth head
  word. Committing the fields as separate values can never match that layout, which is why the pre-hardening
  guest could not produce a verifying proof at all.
- **Chain ID encoding:** `hex(bytes32)` = right-padded ASCII of the chain name —
  `ethers.encodeBytes32String("bitcoin")` = `0x626974636f696e` + zeros. That is what
  `LegacyClaimRegistry` is fed (`scripts/proposeLaceConfig.js:20`, `scripts/checkRegistryState.js:9`,
  `test/LegacyAssetClaimEngine.test.js:10`). If the program commits `keccak256("bitcoin")` instead, every
  proof reverts `PublicValuesMismatch`. (`scripts/liveNonEvmProof.js:21` uses the keccak form, which is why
  this must be stated rather than assumed.)
- **`walletAddress` must be the canonical string.** `DormancyRewardController.verifyZkProof` requires
  `keccak256(abi.encodePacked(walletAddress)) == claim.sourceAddressHash` (`:241-243`), so the program's
  string and the claim's string must be byte-identical (case, encoding, no prefix).
- **Block fields:** `uint64`, and the claim must satisfy `currentBlock >= dormantSinceBlock +
  thresholdBlocks` (`SP1Verifier.sol:160-162`) with `thresholdBlocks >= minThresholdBlocks[chainId]`
  (`:157-159`). The program should enforce the same window itself so an invalid proof is never produced.
- **One claim per source wallet:** `claimedWallets[keccak256(abi.encode(chainId, walletAddress))]`
  (`SP1Verifier.sol:171-173`, `:202`) is set on the first proof, so the program must not be relied on for
  replay protection — it cannot mint twice, but it also cannot un-claim.
- **Two hashes to keep aligned:** the verifier returns
  `proofHash = keccak256(abi.encodePacked(chainId, walletAddress, dormantSinceBlock, currentBlock,
  thresholdBlocks))` (`SP1Verifier.sol:191-197`). `DormancyRewardController` recomputes the same value from
  the claim and reverts `ProofHashMismatch` if they differ (`:245-257`). The claimant/relayer must build the
  claim's `proofHash` from exactly those five fields in that order.
- **Callers must be authorized:** `authorizedCallers[msg.sender]` must be true for the
  `DormancyRewardController` and the `RewardDistributor` (`SP1Verifier.sol:138`, `:254-258`). Confirm both
  before enabling anything.
- **Observation, not a requirement:** the contract comment calls the program ID "SHA256 of compiled ELF"
  (`SP1Verifier.sol:11`, `:35`). SP1's vkey is derived by the SP1 tooling; take the value from the build
  output rather than hashing the ELF by hand.

## (e) Testnet switch state and the mainnet rule

On the live Arbitrum Sepolia rehearsal, the bounded **zk v2 canary** is on (BTC only, 10-block
threshold, 500 RESURGE fixed bounty, `zkProofVersion(bitcoin)=2`, V2 verifier timelock-owned,
`maxRewardPerClaim=2,000`, `maxRewardPerEpoch=10,000`). The rule for mainnet is:
**keep `relay`, `bridge`, and `sp1Direct` off, and keep zk/attested paths off on mainnet until
[`mainnet-readiness.md`](mainnet-readiness.md) gates pass**:

- Relay: all three limits 0 (`RewardDistributor.sol:290-292`) and no `RELAY_MINTER_ROLE` holder.
- SP1 direct: no `SP1_VERIFIER_ROLE` holder and `sp1RewardAmount == 0` (`:513-514`).
- Bridge: `authorizedBridges` empty (`:346`).
- zk claims: testnet BTC canary is enabled; DOGE remains `zkProofEnabled=false` /
  `minThresholdBlocks(dogecoin)=0`. Production thresholds (`262,800` BTC / `2,628,000` DOGE) stay
  off until the challenge/two-independent-indexer, backfill, and external audit gates pass.
- Legacy dormancy: `submitDormancyProof` reverts unconditionally (`RewardDistributor.sol:487`).

The v1 verifier remains deployed only as a historical contract; `zkProofVersion=2` routes claims
to V2 and the old v1 program IDs are never used on chain.

Verify with reads only (`npx hardhat console --network arbitrumSepolia`, then paste):

```js
const rd = await ethers.getContractAt("RewardDistributor", process.env.MINTING_REWARD_DISTRIBUTOR);
const c  = await ethers.getContractAt("DormancyRewardController", process.env.MINTING_DORMANCY_CONTROLLER);
const r  = await ethers.getContractAt("LegacyClaimRegistry", process.env.MINTING_CLAIM_REGISTRY);
const v  = await ethers.getContractAt("SP1DormancyVerifier", process.env.MINTING_SP1_VERIFIER);
for (const f of ["maxRelayMintPerTx","maxRelayMintPerPeriod","relayPeriodDuration","sp1RewardAmount"]) console.log(f, await rd[f]());
console.log("sp1DormancyVerifier", await rd.sp1DormancyVerifier());
console.log("global cap", await c.maxRewardGlobalPerEpoch());
for (const s of ["bitcoin","dogecoin"]) console.log("zk reward", s, await r.zkRewardPerClaim(ethers.encodeBytes32String(s)), "minBlocks", await v.minThresholdBlocks(ethers.encodeBytes32String(s)));
const p = await r.defaultPolicy(); console.log("defaultPolicy.enabled", p.enabled, "zkProofEnabled", p.zkProofEnabled);
console.log("SP1_VERIFIER_ROLE held?", (await rd.getRoleMemberCount(await rd.SP1_VERIFIER_ROLE())) > 0n);
```

For the **proposal** values, every number is 0, `sp1DormancyVerifier` is unset, `enabled`/`zkProofEnabled`
are false, and no role is held. The **live testnet** is different: caps 10k/20k/50k per day,
`zkRewardPerClaim(bitcoin)=500`, `minThresholdBlocks(bitcoin)=10`, distributor verifier is
`SP1DormancyVerifierV2` `0x22C9…FD6E`, the attested policy is enabled, and the BTC zk policy is
enabled for the bounded canary while DOGE stays off. Use the live table above;
`scripts/checkRoles.js` rebuilds role holders from `RoleGranted`/`RoleRevoked` and is the better
check for the role rows.

## (f) Where the code does not match the docs or TODO

1. **`nonEvmRewardAmount` is dead state.** `submitDormancyProof` always reverts
   (`RewardDistributor.sol:478-488`) and no other function reads the variable (`:109`, `:461-464`), yet
   `scripts/liveNonEvmProof.js:57-60` still refuses to run when it is 0. It is pinned to 0 here.
2. **`DORMANCY_ORACLE_ROLE` on `RewardDistributor` is now unused.** Its only consumer is the deactivated
   function (`:486-487`), yet `scripts/grantDormancyOracle.js:4` still builds a governance proposal to
   grant it there, while the live grant is on the registry (`scripts/proposeLaceConfig.js:50-61`,
   `LegacyClaimRegistry.sol:24`, `:274`). Granting the `RewardDistributor` copy now buys nothing; the
   registry one is the decision that matters.
3. **The 5-year example was wrong by 20× — fixed.** The NatSpec now says 262,800 blocks ≈ 5 years
   (`DormancyRewardController.sol:241`); the mainnet params use 262,800 and 2,628,000 DOGE.
4. **`submitLegacyClaim` no longer mints a `ZkDormancyProof` claim.** Fixed: the oracle path now
   refuses that claim type with `LegacyClaimRegistry_ZkClaimRequiresProof`; zk claims must arrive
   through the versioned entrypoint (`submitZkDormancyClaimV2` for the live v2 canary), which
   checks `zkRewardPerClaim`, `zkProofVersion`, and calls the verifier. The policy flag remains a
   second gate.
5. **`setEpochDuration` is bounded.** Fixed: it now requires 1 hour–365 days
   (`DormancyRewardController.sol:319-322`), so a zero or absurd duration can no longer reset the
   epoch on every call and silently disable the caps.
6. **The confidence multiplier is not applied when minting.** `calculateAndVerifyReward` scales by
   `getConfidenceMultiplier` (`DormancyRewardController.sol:172-177`, `:183-217`), but `mintReward` mints
   `claim.rewardAmount` unchanged (`:304`) and the zk entrypoint only checks it equals the per-chain
   fixed amount. Per-chain `zkRewardPerClaim` is therefore the whole reward; multipliers only matter
   to off-chain quoting.
7. **The chain-ID encoding is inconsistent across repo scripts.** `scripts/proposeLaceConfig.js:20` and
   `scripts/checkRegistryState.js:9` use right-padded ASCII; `scripts/liveNonEvmProof.js:21` uses
   `keccak256("bitcoin")`. On chain, `encodeBytes32String` is what the tests and the LACE scripts use, so
   the params files and the zk program must use it too.
8. **`maxRewardPerChainPerEpoch` is redundant at its initialize default.** It equals
   `maxRewardGlobalPerEpoch` (both 1,000,000, `DormancyRewardController.sol:151-152`), so at defaults the
   per-chain number never binds. This proposal sets per-chain well below global so it does.
9. **The recorded testnet controller address was not an address.** `plan.md:560` had a 39-hex
   string; `scripts/minting/params.testnet.js` now defaults to the fresh hub controller
   `0x381866a63B43918B968ddF2F659abbe9c72919aB` and the other fresh hub addresses. Always re-read
   them from `deployments/resurgence-deployment-manifest-20261213T190000Z.json` before queueing.
