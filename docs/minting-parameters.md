# Minting parameters — proposal for governance review

> **Status: proposal. Nothing here is deployed, scheduled, voted on, or audited.** The numbers live in
> [`scripts/minting/params.testnet.js`](../scripts/minting/params.testnet.js) and
> [`scripts/minting/params.mainnet.js`](../scripts/minting/params.mainnet.js);
> [`scripts/minting/printMintingPlan.js`](../scripts/minting/printMintingPlan.js) turns them into timelock
> calldata without sending anything, and [`test/MintingParams.test.js`](../test/MintingParams.test.js)
> checks them against the contracts' own validation. `[CODE]` marks a value that exists on chain today,
> quoted with `file:line`; `[PROPOSED]` marks a choice made here.

This covers the open Phase A item: choose the per-chain reward and dormancy limits, the epoch caps, the
relayer limits, leave the non-staking claim types off on testnets, and write down what the external zk
program must send. It does not touch contracts, the zk program, or the frontend.

## (a) The mint paths, their guards, and their state at launch

| Path | Entry point | Guard | Rate limit enforced on chain | At launch |
|---|---|---|---|---|
| Staking pool | `mintAndDistribute` (`RewardDistributor.sol:236`) | `authorizedStakingPools[msg.sender]` (`:237`) | **none** — only `maxMintSupply` (`:239-240`) | **On**, out of scope here (pools are live; see `docs/economics.md` §1.3) |
| Relay | `mintForRelay` (`:259`) | `RELAY_MINTER_ROLE` (`:267`), approved `(sourceChainId, crossSender)` (`:270`), replay key (`:272-274`) | per-tx `maxRelayMintPerTx`, per-period `maxRelayMintPerPeriod` over `relayPeriodDuration` (`:289-301`), fail-closed when any is 0 (`:290-292`) | **Off**: limits 0, no role holder |
| Bridge | `mintForBridge` (`:345`) | `authorizedBridges[msg.sender]` (`:346`) | none in this contract; the receiver caps per message | **Off**: no authorized receiver |
| SP1 direct | `verifyAndMint` (`:503`) | `SP1_VERIFIER_ROLE` (`:513`), verifier set (`:514`), proof accepted (`:520-528`) | **none** — the NatSpec says so (`:490-493`); amount is fixed at `sp1RewardAmount` (`:530-534`) | **Off**: role unheld, reward 0 |
| Legacy dormancy | `submitDormancyProof` (`:478`) | `DORMANCY_ORACLE_ROLE` (`:486`) | body is `revert RewardDistributor_LegacyPathDeactivated()` (`:487`) | **Deactivated in code** |
| zk dormancy claim | `LegacyClaimRegistry.submitZkDormancyClaim` (`LegacyClaimRegistry.sol:383`) | claim type must be `ZkDormancyProof` (`:403`), `zkRewardPerClaim != 0` (`:404-406`), policy `zkProofEnabled` (`:609-611`), verifier `authorizedCallers` (`SP1Verifier.sol:138`), `minThresholdBlocks != 0` (`:157-158`) | epoch caps in `DormancyRewardController.mintReward` (`:291-299`) | **Off**: reward 0 and default policy disabled (`LegacyClaimRegistry.sol:589`) |
| Oracle-attested claim | `LegacyClaimRegistry.submitLegacyClaim` (`:271`) | `DORMANCY_ORACLE_ROLE` (`:274`) | epoch caps via `mintReward` | **Off**: default policy disabled (`:589`) |

Two things follow from the table. First, the only path with no epoch or period cap and a caller-supplied
amount is the staking-pool path, which this document does not change. Second, the zk claim path has four
independent off switches, and the launch plan turns all four off.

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
| `minThresholdBlocks(bitcoin)` | 1,440 (≈10 days at 10 min) | 262,800 (≈5 years) | How old the dormancy must be — the cheapest sybil filter (`SP1Verifier.sol:157-162`) | A five-year window makes buying an eligible wallet expensive. Note: the contract's example comment says 26,280 ≈ 5 years (`DormancyRewardController.sol:230`), but 26,280 × 10 min ≈ 182 days; see §f |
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
| `DORMANCY_ORACLE_ROLE` | `RewardDistributor.sol:35`, `LegacyClaimRegistry.sol:24` | On `LegacyClaimRegistry`: the BaaLS EVMSubmitter (`0x201624cBa366250D08bCdA95e6eF64151687A447`, the address `scripts/proposeRelayMinterRole.js:16` uses), and only while the attested-claim path is open. On `RewardDistributor`: **no holder** | The `RewardDistributor` copy is now dead — its only consumer `submitDormancyProof` always reverts (`:478-488`). On the registry it still gates `submitLegacyClaim` (`:274`) and the EIP-712 attestations for permissionless transfer claims (`:358-371`) |
| `RELAY_MINTER_ROLE` (`RewardDistributor.sol:37`) | `RewardDistributor` | Nobody at launch. The BaaLS EVMSubmitter when the relay ships, granted by timelock proposal | `scripts/proposeRelayMinterRole.js:34-40` already builds that `grantRole` call. Even then the relay caps (§b) bound the key. The BaaLS `RelayWatcher` should hold nothing on the hub: it only watched spokes |
| `RISK_MANAGER_ROLE` (`LegacyClaimRegistry.sol:26`) | `LegacyClaimRegistry` | The timelock at launch; a separate multisig once a review desk exists | It can release quarantined claims, which mints (`:459-476`). It should not share a key with the oracle that submits them |
| `EMERGENCY_PAUSER` (`RewardDistributor.sol:31`) | `RewardDistributor` | A separate guardian multisig | It can stop minting but not start or redirect it (`:557-560`); `unpause` needs `DEFAULT_ADMIN_ROLE` (`:563-565`) |
| Ownership of `SP1DormancyVerifier` | `SP1Verifier.sol:94` | Acquired by the timelock via `Ownable2Step` (`:20-26`) | The owner can swap the verifier or the program ID (`:246-274`), i.e. forge attestations. The testnet deployment was made by an EOA (`deployments/contracts/sp1-verifier.json`), so **confirm the transfer happened** before scheduling `setMinThresholdBlocks` |

What the BaaLS EVMSubmitter should hold, in one line: `DORMANCY_ORACLE_ROLE` on `LegacyClaimRegistry` and,
once the relay is audited, `RELAY_MINTER_ROLE` on `RewardDistributor` — and **not** `SP1_VERIFIER_ROLE`,
because that role can mint without any epoch cap.

## (d) zk-program hand-off

The external SP1 guest program (the `chrononode-zkvm-program`, not in this repo) must emit exactly one
committed public-values byte string, equal to the ABI encoding of this tuple:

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
- **What the program must change:** include `recipient` in the committed encoding, bump to the 6-field
  order above, and rebuild. The resulting program ID (the SP1 vkey, `SP1Verifier.sol:11`, `:35`) changes;
  the timelock must call `setDormancyProgramId` (`:270-274`) — and `setSP1Verifier` (`:246-250`) if the
  Succinct verifier contract itself changes.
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

## (e) The testnet switch-off rule

Until the program in §d ships and the relay has its own review, **keep `zkDormancy`, `relay`, `bridge` and
`sp1Direct` off on testnet**. The contracts already fail closed; the rule is about not re-opening them by
accident:

- Relay: all three limits 0 (`RewardDistributor.sol:290-292`) and no `RELAY_MINTER_ROLE` holder.
- SP1 direct: `sp1DormancyVerifier == address(0)`, `sp1RewardAmount == 0`, no `SP1_VERIFIER_ROLE` holder
  (`:513-514`).
- Bridge: `authorizedBridges` empty (`:346`).
- zk claims: `zkRewardPerClaim(chain) == 0` (`LegacyClaimRegistry.sol:404-406`), the default policy left
  all-false so `zkProofEnabled` is false (`:589`, `:609-611`), and `minThresholdBlocks == 0` on the
  verifier (`SP1Verifier.sol:157-158`).
- Legacy dormancy: `submitDormancyProof` reverts unconditionally (`RewardDistributor.sol:487`).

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

Expected: every number 0, `sp1DormancyVerifier` zero address, `enabled`/`zkProofEnabled` false, no role
members. `scripts/checkRoles.js` rebuilds role holders from `RoleGranted`/`RoleRevoked` and is the better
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
3. **The 5-year example is wrong by 20×.** `DormancyRewardController.sol:230` says "26280 for ~5yr BTC";
   26,280 blocks at 10 minutes is ≈182 days. Five years is ≈262,800. Mainnet params use 262,800.
4. **`submitLegacyClaim` can mint a `ZkDormancyProof` claim with no proof.** The type check and the
   `zkRewardPerClaim` match exist only on `submitZkDormancyClaim`
   (`LegacyClaimRegistry.sol:403-406`); `_submitClaimInternal` (`:292-338`) neither checks the claim type
   nor calls `verifyZkProof`. With `zkProofEnabled` true, a compromised `DORMANCY_ORACLE_ROLE` can mint
   "zk" claims up to the policy and epoch caps without any proof. The policy flag is the real gate; this
   is why §(e) keeps it false and why the oracle key must not be shared.
5. **`setEpochDuration` accepts 0** (`DormancyRewardController.sol:312-314`). Since epochs advance when
   `block.timestamp >= epochStart + epochDuration` (`:159-165`), a zero duration makes every `mintReward`
   start a fresh epoch, silently resetting the per-wallet/per-chain/global counters — i.e. disabling the
   caps. There is no upper bound either. A timelock vote that sets 0 is not a fail-closed configuration;
   do not do it (the plan never sets 0 for an enabled path).
6. **The confidence multiplier is not applied when minting.** `calculateAndVerifyReward` scales by
   `getConfidenceMultiplier` (`DormancyRewardController.sol:172-177`, `:183-217`), but `mintReward` mints
   `claim.rewardAmount` unchanged (`:304`) and `submitZkDormancyClaim` only checks it equals the per-chain
   fixed amount (`LegacyClaimRegistry.sol:404-406`, `:442`). Per-chain `zkRewardPerClaim` is therefore the
   whole reward; multipliers only matter to off-chain quoting.
7. **The chain-ID encoding is inconsistent across repo scripts.** `scripts/proposeLaceConfig.js:20` and
   `scripts/checkRegistryState.js:9` use right-padded ASCII; `scripts/liveNonEvmProof.js:21` uses
   `keccak256("bitcoin")`. On chain, `encodeBytes32String` is what the tests and the LACE scripts use, so
   the params files and the zk program must use it too.
8. **`maxRewardPerChainPerEpoch` is redundant at its initialize default.** It equals
   `maxRewardGlobalPerEpoch` (both 1,000,000, `DormancyRewardController.sol:151-152`), so at defaults the
   per-chain number never binds. This proposal sets per-chain well below global so it does.
9. **The recorded testnet controller address is not an address.** `plan.md:560` records
   `0x7fC5c1f56D1E0D5Fa17A83A44f61f5F1A0Ea23e`, which is 39 hex characters, so
   `params.testnet.js` cannot default to it and requires `MINTING_DORMANCY_CONTROLLER` from the
   environment instead. Read the controller from the live deployment before scheduling anything.
