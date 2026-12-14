const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

// Covers the mint-authorization rules: signed transfer-claim attestations, claim status
// finality, campaign budgets, the global epoch cap, proof binding for zk dormancy claims,
// the SP1 verifier role on RewardDistributor, and relay sender/limit checks.
describe("Mint authorization hardening", function () {
  let token, distributor, registry, controller, sp1Verifier, groth16;
  let owner, timelock, oracle, riskManager, user, attacker, relayer;

  const BITCOIN = ethers.encodeBytes32String("bitcoin");
  const DOGE = ethers.encodeBytes32String("dogecoin");
  const MIN_THRESHOLD = 26280n;
  const ZK_REWARD = ethers.parseEther("250");
  const PROGRAM_ID = ethers.id("dormancy-program");

  const TRANSFER_TYPES = {
    TransferClaim: [
      { name: "sourceChainId", type: "bytes32" },
      { name: "sourceAddressHash", type: "bytes32" },
      { name: "evmWallet", type: "address" },
      { name: "proofHash", type: "bytes32" },
      { name: "sourceTxHash", type: "bytes32" },
      { name: "claimType", type: "uint8" },
      { name: "confidenceTier", type: "uint8" },
      { name: "lastSeenTimestamp", type: "uint256" },
      { name: "dormancySeconds", type: "uint256" },
      { name: "rewardAmount", type: "uint256" },
      { name: "campaignId", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
  };

  async function domain() {
    const { chainId } = await ethers.provider.getNetwork();
    return {
      name: "LegacyClaimRegistry",
      version: "1",
      chainId,
      verifyingContract: await registry.getAddress(),
    };
  }

  async function signTransferClaim(signer, claim, deadline) {
    const signature = await signer.signTypedData(await domain(), TRANSFER_TYPES, { ...claim, deadline });
    return ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "bytes"], [deadline, signature]);
  }

  function transferClaim(overrides = {}) {
    return {
      sourceChainId: BITCOIN,
      sourceAddressHash: ethers.id("bc1-source-address"),
      evmWallet: user.address,
      proofHash: ethers.id("proof-1"),
      sourceTxHash: ethers.id("source-tx-1"),
      claimType: 1, // TransferToVault
      confidenceTier: 3,
      lastSeenTimestamp: 1,
      dormancySeconds: 1000,
      rewardAmount: ethers.parseEther("100"),
      campaignId: 0,
      ...overrides,
    };
  }

  async function futureDeadline() {
    return BigInt(await time.latest()) + 3600n;
  }

  beforeEach(async function () {
    [owner, timelock, oracle, riskManager, user, attacker, relayer] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    token = await upgrades.deployProxy(ResurgeToken, [timelock.address, ethers.parseEther("1000000000")], { kind: "uups" });

    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    distributor = await upgrades.deployProxy(RewardDistributor, [
      await token.getAddress(), ethers.parseEther("500000000"), timelock.address,
    ], { kind: "uups" });

    const LegacyClaimRegistry = await ethers.getContractFactory("LegacyClaimRegistry");
    registry = await upgrades.deployProxy(LegacyClaimRegistry, [timelock.address], { kind: "uups" });

    const DormancyRewardController = await ethers.getContractFactory("DormancyRewardController");
    controller = await upgrades.deployProxy(DormancyRewardController, [
      await registry.getAddress(), await distributor.getAddress(), timelock.address,
    ], { kind: "uups" });

    // Real SP1DormancyVerifier in front of a Groth16 stand-in that only accepts registered proofs
    const Groth16 = await ethers.getContractFactory("MockSP1Groth16Verifier");
    groth16 = await Groth16.deploy();
    const SP1DormancyVerifier = await ethers.getContractFactory("SP1DormancyVerifier");
    sp1Verifier = await SP1DormancyVerifier.deploy(await groth16.getAddress(), PROGRAM_ID);
    await sp1Verifier.setAuthorizedCaller(await controller.getAddress(), true);
    await sp1Verifier.setAuthorizedCaller(await distributor.getAddress(), true);
    await sp1Verifier.setMinThresholdBlocks(BITCOIN, MIN_THRESHOLD);

    await token.connect(timelock).grantRole(await token.MINTER_ROLE(), await distributor.getAddress());
    await distributor.connect(timelock).setSP1DormancyVerifier(await sp1Verifier.getAddress());
    await distributor.connect(timelock).authorizeStakingPool(await controller.getAddress());
    await registry.connect(timelock).setRewardController(await controller.getAddress());
    await registry.connect(timelock).grantRole(await registry.DORMANCY_ORACLE_ROLE(), oracle.address);
    await registry.connect(timelock).grantRole(await registry.RISK_MANAGER_ROLE(), riskManager.address);
    await registry.connect(timelock).setZkRewardPerClaim(BITCOIN, ZK_REWARD);
    await registry.connect(timelock).setZkProofVersion(BITCOIN, 1);

    await registry.connect(timelock).setDefaultPolicy({
      enabled: true,
      transferToVaultEnabled: true,
      burnProofEnabled: true,
      lockProofEnabled: true,
      signatureProofEnabled: true,
      rpcEvidenceEnabled: true,
      explorerEvidenceEnabled: true,
      zkProofEnabled: true,
      minDormancySeconds: 100,
      minHistoricalBalance: 0,
      maxRewardPerClaim: ethers.parseEther("10000"),
      maxRewardPerEpoch: ethers.parseEther("100000"),
      minConfidenceTier: 0,
    });
  });

  // ── Transfer-claim attestations ─────────────────────────────────────────

  describe("submitTransferClaim attestation", function () {
    it("mints when an oracle signs the exact claim", async function () {
      const claim = transferClaim();
      const att = await signTransferClaim(oracle, claim, await futureDeadline());
      await expect(registry.connect(user).submitTransferClaim(claim, att))
        .to.emit(registry, "ClaimMinted");
      expect(await token.balanceOf(user.address)).to.equal(claim.rewardAmount);
    });

    it("rejects an unsigned placeholder attestation", async function () {
      const claim = transferClaim();
      const junk = "0x" + "11".repeat(128);
      await expect(registry.connect(attacker).submitTransferClaim(claim, junk)).to.be.reverted;
      expect(await token.balanceOf(user.address)).to.equal(0n);
    });

    it("rejects a short attestation", async function () {
      const claim = transferClaim();
      await expect(registry.connect(attacker).submitTransferClaim(claim, "0x" + "22".repeat(64)))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_InvalidAttestation");
    });

    it("rejects a signature from an account without the oracle role", async function () {
      const claim = transferClaim();
      const att = await signTransferClaim(attacker, claim, await futureDeadline());
      await expect(registry.connect(attacker).submitTransferClaim(claim, att))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_InvalidAttestation");
    });

    it("rejects a claim whose reward or recipient differs from what the oracle signed", async function () {
      const claim = transferClaim();
      const att = await signTransferClaim(oracle, claim, await futureDeadline());
      await expect(registry.connect(attacker).submitTransferClaim(
        { ...claim, rewardAmount: ethers.parseEther("9999") }, att,
      )).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_InvalidAttestation");
      await expect(registry.connect(attacker).submitTransferClaim(
        { ...claim, evmWallet: attacker.address }, att,
      )).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_InvalidAttestation");
    });

    it("rejects an expired attestation", async function () {
      const claim = transferClaim();
      const deadline = BigInt(await time.latest()) + 10n;
      const att = await signTransferClaim(oracle, claim, deadline);
      await time.increase(60);
      await expect(registry.connect(user).submitTransferClaim(claim, att))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_AttestationExpired");
    });

    it("rejects a signature made for another registry deployment", async function () {
      const claim = transferClaim();
      const deadline = await futureDeadline();
      const { chainId } = await ethers.provider.getNetwork();
      const sig = await oracle.signTypedData(
        { name: "LegacyClaimRegistry", version: "1", chainId, verifyingContract: attacker.address },
        TRANSFER_TYPES, { ...claim, deadline },
      );
      const att = ethers.AbiCoder.defaultAbiCoder().encode(["uint256", "bytes"], [deadline, sig]);
      await expect(registry.connect(user).submitTransferClaim(claim, att))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_InvalidAttestation");
    });

    it("cannot be replayed", async function () {
      const claim = transferClaim();
      const att = await signTransferClaim(oracle, claim, await futureDeadline());
      await registry.connect(user).submitTransferClaim(claim, att);
      await expect(registry.connect(user).submitTransferClaim(claim, att))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ClaimAlreadyConsumed");
    });
  });

  // ── Claim status finality ───────────────────────────────────────────────

  describe("claim status finality", function () {
    it("a rejected claim cannot be submitted again", async function () {
      const claim = transferClaim({ claimType: 9, sourceTxHash: ethers.ZeroHash }); // ManualReview
      const claimId = await registry.getClaimId(claim);
      await registry.connect(oracle).submitLegacyClaim(claim, "0x");
      await registry.connect(riskManager).rejectClaim(claimId);
      await expect(registry.connect(oracle).submitLegacyClaim(claim, "0x"))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ClaimAlreadyConsumed");
    });

    it("a quarantined claim's data cannot be replaced before review", async function () {
      const big = transferClaim({ rewardAmount: ethers.parseEther("20000") }); // over maxRewardPerClaim → quarantined
      const att = await signTransferClaim(oracle, big, await futureDeadline());
      const claimId = await registry.getClaimId(big);
      await registry.connect(user).submitTransferClaim(big, att);
      expect(await registry.claimStatus(claimId)).to.equal(5n); // Quarantined
      await expect(registry.connect(oracle).submitLegacyClaim({ ...big, rewardAmount: ethers.parseEther("1") }, "0x"))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ClaimAlreadyConsumed");
    });

    it("a quarantined claim cannot be released once its source transaction was used", async function () {
      const big = transferClaim({ rewardAmount: ethers.parseEther("20000") }); // quarantined
      const bigId = await registry.getClaimId(big);
      await registry.connect(oracle).submitLegacyClaim(big, "0x");
      expect(await registry.claimStatus(bigId)).to.equal(5n);

      // Another claim names the same source transaction and mints while the first one waits.
      const other = transferClaim({ sourceAddressHash: ethers.id("other-source"), proofHash: ethers.id("proof-other") });
      await registry.connect(oracle).submitLegacyClaim(other, "0x");

      await expect(registry.connect(riskManager).releaseClaim(bigId))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_SourceTxAlreadyConsumed");
      expect(await registry.claimStatus(bigId)).to.equal(5n);
    });

    it("a quarantined claim cannot be released once its proof was used", async function () {
      const big = transferClaim({ rewardAmount: ethers.parseEther("20000"), sourceTxHash: ethers.ZeroHash });
      const bigId = await registry.getClaimId(big);
      await registry.connect(oracle).submitLegacyClaim(big, "0x");

      const other = transferClaim({ sourceAddressHash: ethers.id("other-source"), sourceTxHash: ethers.ZeroHash });
      await registry.connect(oracle).submitLegacyClaim(other, "0x");

      await expect(registry.connect(riskManager).releaseClaim(bigId))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ProofAlreadyConsumed");
    });

    it("a quarantined claim with unused proof and source transaction still releases", async function () {
      const big = transferClaim({ rewardAmount: ethers.parseEther("20000") });
      const bigId = await registry.getClaimId(big);
      await registry.connect(oracle).submitLegacyClaim(big, "0x");
      await expect(registry.connect(riskManager).releaseClaim(bigId)).to.emit(registry, "ClaimReleased");
      expect(await registry.consumedSourceTxHashes(big.sourceTxHash)).to.equal(true);
    });
  });

  // ── Campaign budget ─────────────────────────────────────────────────────

  describe("campaign budget", function () {
    it("stops minting once a campaign's budget is used", async function () {
      const now = BigInt(await time.latest());
      await registry.connect(timelock).setCampaign(7, {
        id: 7, active: true, startTime: now, endTime: now + 86400n,
        maxTotalRewards: ethers.parseEther("150"), rewardsMinted: 0,
      });
      const c1 = transferClaim({ campaignId: 7 });
      await registry.connect(user).submitTransferClaim(c1, await signTransferClaim(oracle, c1, await futureDeadline()));
      expect((await registry.campaigns(7)).rewardsMinted).to.equal(ethers.parseEther("100"));

      const c2 = transferClaim({ campaignId: 7, proofHash: ethers.id("proof-2"), sourceTxHash: ethers.id("tx-2") });
      await expect(registry.connect(user).submitTransferClaim(c2, await signTransferClaim(oracle, c2, await futureDeadline())))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_CampaignBudgetExceeded").withArgs(7n);
    });
  });

  // ── Global epoch cap ────────────────────────────────────────────────────

  describe("global epoch cap", function () {
    it("bounds total minting across wallets and chains", async function () {
      await controller.connect(timelock).setMaxRewardGlobalPerEpoch(ethers.parseEther("150"));
      const c1 = transferClaim();
      await registry.connect(oracle).submitLegacyClaim(c1, "0x");
      // Different wallet and different chain still counts toward the same global cap
      const c2 = transferClaim({
        sourceChainId: DOGE, evmWallet: attacker.address,
        proofHash: ethers.id("proof-2"), sourceTxHash: ethers.id("tx-2"),
      });
      await expect(registry.connect(oracle).submitLegacyClaim(c2, "0x"))
        .to.be.revertedWithCustomError(controller, "DormancyRewardController_GlobalCapExceeded");
    });

    it("blocks minting when the global cap is zero", async function () {
      await controller.connect(timelock).setMaxRewardGlobalPerEpoch(0);
      await expect(registry.connect(oracle).submitLegacyClaim(transferClaim(), "0x"))
        .to.be.revertedWithCustomError(controller, "DormancyRewardController_GlobalCapExceeded");
    });

    it("only the timelock can change it", async function () {
      await expect(controller.connect(attacker).setMaxRewardGlobalPerEpoch(1))
        .to.be.revertedWithCustomError(controller, "AccessControlUnauthorizedAccount");
    });
  });

  // ── zk dormancy claims ──────────────────────────────────────────────────

  describe("zk dormancy claims", function () {
    const WALLET = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
    const DS = 100000n, CUR = 800000n, TH = 50000n;
    const PROOF = "0xabcdef";

    function zkClaim(overrides = {}) {
      return {
        sourceChainId: BITCOIN,
        sourceAddressHash: ethers.solidityPackedKeccak256(["string"], [WALLET]),
        evmWallet: user.address,
        proofHash: ethers.solidityPackedKeccak256(
          ["bytes32", "string", "uint64", "uint64", "uint64"], [BITCOIN, WALLET, DS, CUR, TH],
        ),
        sourceTxHash: ethers.ZeroHash,
        claimType: 8,
        confidenceTier: 5,
        lastSeenTimestamp: 1,
        dormancySeconds: 500000,
        rewardAmount: ZK_REWARD,
        campaignId: 0,
        ...overrides,
      };
    }

    async function proveFor(recipient, ds = DS, cur = CUR, th = TH) {
      const pv = await sp1Verifier.expectedPublicValues(BITCOIN, WALLET, ds, cur, th, recipient);
      await groth16.setValidProof(PROGRAM_ID, pv, PROOF);
      return pv;
    }

    it("mints the fixed reward to the recipient committed in the proof", async function () {
      const pv = await proveFor(user.address);
      await expect(registry.connect(attacker).submitZkDormancyClaim(PROOF, pv, WALLET, DS, CUR, TH, zkClaim()))
        .to.emit(registry, "ClaimMinted");
      expect(await token.balanceOf(user.address)).to.equal(ZK_REWARD);
    });

    it("rejects a proof redirected to another recipient", async function () {
      const pv = await proveFor(user.address);
      await expect(registry.connect(attacker).submitZkDormancyClaim(
        PROOF, pv, WALLET, DS, CUR, TH, zkClaim({ evmWallet: attacker.address }),
      )).to.be.revertedWithCustomError(sp1Verifier, "SP1DormancyVerifier_PublicValuesMismatch");
    });

    it("rejects public values that a valid proof does not cover", async function () {
      // Public values encoded for the attacker, but no valid proof exists for them
      const pv = await sp1Verifier.expectedPublicValues(BITCOIN, WALLET, DS, CUR, TH, attacker.address);
      await proveFor(user.address);
      await expect(registry.connect(attacker).submitZkDormancyClaim(
        PROOF, pv, WALLET, DS, CUR, TH, zkClaim({ evmWallet: attacker.address }),
      )).to.be.revertedWithCustomError(sp1Verifier, "SP1DormancyVerifier_InvalidProof");
    });

    it("rejects claim parameters that differ from the proven ones", async function () {
      const pv = await proveFor(user.address);
      const altCur = CUR + 1n;
      const claim = zkClaim({
        proofHash: ethers.solidityPackedKeccak256(
          ["bytes32", "string", "uint64", "uint64", "uint64"], [BITCOIN, WALLET, DS, altCur, TH],
        ),
      });
      await expect(registry.connect(user).submitZkDormancyClaim(PROOF, pv, WALLET, DS, altCur, TH, claim))
        .to.be.revertedWithCustomError(sp1Verifier, "SP1DormancyVerifier_PublicValuesMismatch");
    });

    it("rewards each source wallet once, whatever block range is proven", async function () {
      const pv = await proveFor(user.address);
      await registry.connect(user).submitZkDormancyClaim(PROOF, pv, WALLET, DS, CUR, TH, zkClaim());

      const cur2 = CUR + 10n;
      const pv2 = await proveFor(user.address, DS, cur2, TH);
      const claim2 = zkClaim({
        proofHash: ethers.solidityPackedKeccak256(
          ["bytes32", "string", "uint64", "uint64", "uint64"], [BITCOIN, WALLET, DS, cur2, TH],
        ),
      });
      await expect(registry.connect(user).submitZkDormancyClaim(PROOF, pv2, WALLET, DS, cur2, TH, claim2))
        .to.be.revertedWithCustomError(controller, "DormancyRewardController_WalletAlreadyClaimed");
      expect(await token.balanceOf(user.address)).to.equal(ZK_REWARD);
      expect(await controller.isWalletClaimed(BITCOIN, WALLET)).to.be.true;
    });

    it("counts zk claims toward the policy's per-epoch cap", async function () {
      await registry.connect(timelock).setDefaultPolicy({
        enabled: true, transferToVaultEnabled: true, burnProofEnabled: true, lockProofEnabled: true,
        signatureProofEnabled: true, rpcEvidenceEnabled: true, explorerEvidenceEnabled: true, zkProofEnabled: true,
        minDormancySeconds: 100, minHistoricalBalance: 0,
        maxRewardPerClaim: ethers.parseEther("10000"),
        maxRewardPerEpoch: ZK_REWARD - 1n,
        minConfidenceTier: 0,
      });
      const pv = await proveFor(user.address);
      await expect(registry.connect(user).submitZkDormancyClaim(PROOF, pv, WALLET, DS, CUR, TH, zkClaim()))
        .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_RewardCapExceeded");
      expect(await token.balanceOf(user.address)).to.equal(0n);
    });

    it("rejects a zk claim naming a source transaction already used", async function () {
      const txHash = ethers.id("zk-source-tx");
      await registry.connect(oracle).submitLegacyClaim(transferClaim({ sourceTxHash: txHash }), "0x");
      const pv = await proveFor(user.address);
      await expect(registry.connect(user).submitZkDormancyClaim(
        PROOF, pv, WALLET, DS, CUR, TH, zkClaim({ sourceTxHash: txHash }),
      )).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_SourceTxAlreadyConsumed");
    });

    it("records a zk claim's source transaction as used", async function () {
      const txHash = ethers.id("zk-source-tx-2");
      const pv = await proveFor(user.address);
      await registry.connect(user).submitZkDormancyClaim(PROOF, pv, WALLET, DS, CUR, TH, zkClaim({ sourceTxHash: txHash }));
      expect(await registry.consumedSourceTxHashes(txHash)).to.equal(true);
    });

    it("rejects a claimant-chosen reward", async function () {
      const pv = await proveFor(user.address);
      await expect(registry.connect(user).submitZkDormancyClaim(
        PROOF, pv, WALLET, DS, CUR, TH, zkClaim({ rewardAmount: ethers.parseEther("10000") }),
      )).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_RewardAmountMismatch");
    });

    it("rejects claims not typed as zk claims", async function () {
      const pv = await proveFor(user.address);
      await expect(registry.connect(user).submitZkDormancyClaim(
        PROOF, pv, WALLET, DS, CUR, TH, zkClaim({ claimType: 4 }),
      )).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_PolicyValidationFailed");
    });

    it("rejects chains with no zk reward configured", async function () {
      // Pin the chain to v1 so the version gate does not mask the missing-reward check.
      await registry.connect(timelock).setZkProofVersion(DOGE, 1);
      await expect(registry.connect(user).submitZkDormancyClaim(
        PROOF, "0x01", WALLET, DS, CUR, TH, zkClaim({ sourceChainId: DOGE }),
      )).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ZkRewardNotSet");
    });

    it("rejects a dormancy window below the chain minimum", async function () {
      const th = MIN_THRESHOLD - 1n;
      const pv = await proveFor(user.address, DS, CUR, th);
      const claim = zkClaim({
        proofHash: ethers.solidityPackedKeccak256(
          ["bytes32", "string", "uint64", "uint64", "uint64"], [BITCOIN, WALLET, DS, CUR, th],
        ),
      });
      await expect(registry.connect(user).submitZkDormancyClaim(PROOF, pv, WALLET, DS, CUR, th, claim))
        .to.be.revertedWithCustomError(sp1Verifier, "SP1DormancyVerifier_ThresholdTooLow");
    });

    it("only authorized contracts can consume proofs on the verifier", async function () {
      const pv = await proveFor(user.address);
      await expect(sp1Verifier.connect(attacker).verifyDormancyProof(PROOF, pv, BITCOIN, WALLET, DS, CUR, TH, user.address))
        .to.be.revertedWithCustomError(sp1Verifier, "SP1DormancyVerifier_UnauthorizedCaller");
      expect(await controller.isWalletClaimed(BITCOIN, WALLET)).to.be.false;
    });

    it("RewardDistributor.verifyAndMint requires SP1_VERIFIER_ROLE", async function () {
      const pv = await proveFor(attacker.address);
      await expect(distributor.connect(attacker).verifyAndMint(PROOF, pv, BITCOIN, WALLET, DS, CUR, TH, attacker.address))
        .to.be.revertedWithCustomError(distributor, "RewardDistributor_UnauthorizedSP1Caller");
    });

    it("RewardDistributor.verifyAndMint mints for a role holder with a bound proof", async function () {
      await distributor.connect(timelock).grantRole(await distributor.SP1_VERIFIER_ROLE(), relayer.address);
      await distributor.connect(timelock).setSP1RewardAmount(ethers.parseEther("10"));
      const pv = await proveFor(user.address);
      await distributor.connect(relayer).verifyAndMint(PROOF, pv, BITCOIN, WALLET, DS, CUR, TH, user.address);
      expect(await token.balanceOf(user.address)).to.equal(ethers.parseEther("10"));
      expect(await distributor.isWalletClaimed(BITCOIN, WALLET)).to.be.true;

      // A different block range for the same wallet is still refused by the distributor.
      const cur2 = CUR + 10n;
      const pv2 = await proveFor(user.address, DS, cur2, TH);
      await expect(distributor.connect(relayer).verifyAndMint(PROOF, pv2, BITCOIN, WALLET, DS, cur2, TH, user.address))
        .to.be.revertedWithCustomError(distributor, "RewardDistributor_WalletAlreadyClaimed");
    });
  });

  // ── Relay minting ───────────────────────────────────────────────────────

  describe("relay minting", function () {
    const SRC = 80002n;
    let sender;

    beforeEach(async function () {
      sender = ethers.Wallet.createRandom().address;
      await distributor.connect(timelock).grantRole(await distributor.RELAY_MINTER_ROLE(), relayer.address);
    });

    it("fails closed until limits are set", async function () {
      await distributor.connect(timelock).setRelaySender(SRC, sender, true);
      await expect(distributor.connect(relayer).mintForRelay(user.address, 1n, SRC, sender, 0n))
        .to.be.revertedWithCustomError(distributor, "RewardDistributor_RelayLimitsNotSet");
    });

    describe("with limits set", function () {
      const PER_TX = ethers.parseEther("100");
      const PER_PERIOD = ethers.parseEther("250");
      const PERIOD = 86400n;

      beforeEach(async function () {
        await distributor.connect(timelock).setRelayLimits(PER_TX, PER_PERIOD, PERIOD);
        await distributor.connect(timelock).setRelaySender(SRC, sender, true);
      });

      it("mints for an approved sender within limits", async function () {
        await distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 0n);
        expect(await token.balanceOf(user.address)).to.equal(PER_TX);
      });

      it("rejects an unapproved sender", async function () {
        const other = ethers.Wallet.createRandom().address;
        await expect(distributor.connect(relayer).mintForRelay(user.address, 1n, SRC, other, 0n))
          .to.be.revertedWithCustomError(distributor, "RewardDistributor_UnauthorizedRelaySender");
        // Approval is per source chain
        await expect(distributor.connect(relayer).mintForRelay(user.address, 1n, 84532n, sender, 0n))
          .to.be.revertedWithCustomError(distributor, "RewardDistributor_UnauthorizedRelaySender");
      });

      it("rejects an amount over the per-transaction cap", async function () {
        await expect(distributor.connect(relayer).mintForRelay(user.address, PER_TX + 1n, SRC, sender, 0n))
          .to.be.revertedWithCustomError(distributor, "RewardDistributor_RelayCapExceeded");
      });

      it("rejects minting over the per-period cap and resets next period", async function () {
        await distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 0n);
        await distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 1n);
        await expect(distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 2n))
          .to.be.revertedWithCustomError(distributor, "RewardDistributor_RelayCapExceeded");

        await time.increase(Number(PERIOD));
        await distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 2n);
        expect(await token.balanceOf(user.address)).to.equal(PER_TX * 3n);
      });

      it("restarts the relay period clock but keeps spent budget when the limits change", async function () {
        await distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 0n);
        await distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 1n);
        expect(await distributor.relayMintedInPeriod()).to.equal(PER_TX * 2n);

        // Shortening the period must not make the next mint pass the rollover test, and the
        // limit change itself must not refund what was already minted in the period.
        await distributor.connect(timelock).setRelayLimits(PER_TX, PER_PERIOD, PERIOD / 2n);
        expect(await distributor.relayMintedInPeriod()).to.equal(PER_TX * 2n);
        expect(await distributor.relayPeriodStart()).to.equal(BigInt(await time.latest()));

        await expect(distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 2n))
          .to.be.revertedWithCustomError(distributor, "RewardDistributor_RelayCapExceeded");

        // Once the new, shorter period has run out, the budget is available again.
        await time.increase(Number(PERIOD / 2n));
        await distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 2n);
        expect(await distributor.relayMintedInPeriod()).to.equal(PER_TX);
      });

      it("does not hand the relayer a fresh budget when the same limits are set again", async function () {
        const mintsPerPeriod = PER_PERIOD / PER_TX;
        for (let i = 0n; i < mintsPerPeriod; i++) {
          await distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 100n + i);
        }
        await distributor.connect(timelock).setRelayLimits(PER_TX, PER_PERIOD, PERIOD);
        await expect(distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 999n))
          .to.be.revertedWithCustomError(distributor, "RewardDistributor_RelayCapExceeded");

        // The spent amount clears only once the restarted period has run out.
        await time.increase(Number(PERIOD));
        await distributor.connect(relayer).mintForRelay(user.address, PER_TX, SRC, sender, 1000n);
        expect(await distributor.relayMintedInPeriod()).to.equal(PER_TX);
      });

      it("rejects invalid limit settings and non-timelock callers", async function () {
        await expect(distributor.connect(timelock).setRelayLimits(PER_PERIOD + 1n, PER_PERIOD, PERIOD))
          .to.be.revertedWithCustomError(distributor, "RewardDistributor_InvalidRelayLimits");
        await expect(distributor.connect(timelock).setRelayLimits(PER_TX, PER_PERIOD, 31n * 86400n))
          .to.be.revertedWithCustomError(distributor, "RewardDistributor_InvalidRelayLimits");
        await expect(distributor.connect(attacker).setRelayLimits(PER_TX, PER_PERIOD, PERIOD))
          .to.be.revertedWithCustomError(distributor, "AccessControlUnauthorizedAccount");
        await expect(distributor.connect(attacker).setRelaySender(SRC, attacker.address, true))
          .to.be.revertedWithCustomError(distributor, "AccessControlUnauthorizedAccount");
      });
    });
  });
});
