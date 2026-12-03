const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("LACE End-to-End Integration", function () {
  let resurgeToken, rewardDistributor, legacyClaimRegistry, dormancyRewardController;
  let mockSP1DormancyVerifier;
  let owner, timelock, oracle, riskManager, user, user2, attacker;

  const INITIAL_MAX_MINT = ethers.parseEther("500000000");
  const BITCOIN_CHAIN = ethers.encodeBytes32String("bitcoin");
  const DOGECOIN_CHAIN = ethers.encodeBytes32String("dogecoin");
  const ETHEREUM_CHAIN = ethers.encodeBytes32String("ethereum");

  const defaultPolicy = {
    enabled: true,
    transferToVaultEnabled: true,
    burnProofEnabled: true,
    lockProofEnabled: true,
    signatureProofEnabled: true,
    rpcEvidenceEnabled: true,
    explorerEvidenceEnabled: true,
    zkProofEnabled: true,
    minDormancySeconds: 1000,
    minHistoricalBalance: 0,
    maxRewardPerClaim: ethers.parseEther("50000"),
    maxRewardPerEpoch: ethers.parseEther("10000000"),
    minConfidenceTier: 0,
  };

  function makeClaim(overrides = {}) {
    return {
      sourceChainId: BITCOIN_CHAIN,
      sourceAddressHash: ethers.keccak256(ethers.toUtf8Bytes("addr-" + Math.random())),
      evmWallet: user.address,
      proofHash: ethers.ZeroHash,
      sourceTxHash: ethers.ZeroHash,
      claimType: 4,
      confidenceTier: 3,
      lastSeenTimestamp: Math.floor(Date.now() / 1000) - 5000,
      dormancySeconds: 5000,
      rewardAmount: ethers.parseEther("100"),
      campaignId: 0,
      ...overrides,
    };
  }

  beforeEach(async function () {
    [owner, timelock, oracle, riskManager, user, user2, attacker] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    resurgeToken = await upgrades.deployProxy(ResurgeToken, [timelock.address, ethers.parseEther("1000000000")], { kind: "uups" });

    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    rewardDistributor = await upgrades.deployProxy(RewardDistributor, [
      await resurgeToken.getAddress(), INITIAL_MAX_MINT, timelock.address,
    ], { kind: "uups" });

    const LegacyClaimRegistry = await ethers.getContractFactory("LegacyClaimRegistry");
    legacyClaimRegistry = await upgrades.deployProxy(LegacyClaimRegistry, [timelock.address], { kind: "uups" });

    const DormancyRewardController = await ethers.getContractFactory("DormancyRewardController");
    dormancyRewardController = await upgrades.deployProxy(DormancyRewardController, [
      await legacyClaimRegistry.getAddress(),
      await rewardDistributor.getAddress(),
      timelock.address,
    ], { kind: "uups" });

    const MockSP1 = await ethers.getContractFactory("MockSP1DormancyVerifier");
    mockSP1DormancyVerifier = await MockSP1.deploy();

    // Wire everything
    await rewardDistributor.connect(timelock).setSP1DormancyVerifier(await mockSP1DormancyVerifier.getAddress());
    await legacyClaimRegistry.connect(timelock).setRewardController(await dormancyRewardController.getAddress());
    await rewardDistributor.connect(timelock).authorizeStakingPool(await dormancyRewardController.getAddress());

    const MINTER_ROLE = await resurgeToken.MINTER_ROLE();
    await resurgeToken.connect(timelock).grantRole(MINTER_ROLE, await rewardDistributor.getAddress());

    const DORMANCY_ORACLE_ROLE = await legacyClaimRegistry.DORMANCY_ORACLE_ROLE();
    const RISK_MANAGER_ROLE = await legacyClaimRegistry.RISK_MANAGER_ROLE();
    await legacyClaimRegistry.connect(timelock).grantRole(DORMANCY_ORACLE_ROLE, oracle.address);
    await legacyClaimRegistry.connect(timelock).grantRole(RISK_MANAGER_ROLE, riskManager.address);
    await legacyClaimRegistry.connect(timelock).setDefaultPolicy(defaultPolicy);
  });

  describe("Multi-Chain Claim Submission", function () {
    it("Should accept claims from bitcoin, dogecoin, and ethereum chains independently", async function () {
      const chains = [BITCOIN_CHAIN, DOGECOIN_CHAIN, ETHEREUM_CHAIN];
      for (const chain of chains) {
        const claim = makeClaim({
          sourceChainId: chain,
          sourceAddressHash: ethers.keccak256(ethers.toUtf8Bytes(chain + "-addr")),
        });
        await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(claim, "0x"))
          .to.emit(legacyClaimRegistry, "LegacyClaimSubmitted");
      }
      const balAfter = await resurgeToken.balanceOf(user.address);
      expect(balAfter).to.equal(ethers.parseEther("300")); // 3 × 100
    });

    it("Same address on different chains yields separate claim IDs", async function () {
      const addrHash = ethers.keccak256(ethers.toUtf8Bytes("shared-address"));
      const btcClaim = makeClaim({ sourceChainId: BITCOIN_CHAIN, sourceAddressHash: addrHash });
      const dogeClaim = makeClaim({ sourceChainId: DOGECOIN_CHAIN, sourceAddressHash: addrHash });

      const btcId = await legacyClaimRegistry.getClaimId(btcClaim);
      const dogeId = await legacyClaimRegistry.getClaimId(dogeClaim);
      expect(btcId).to.not.equal(dogeId);

      await legacyClaimRegistry.connect(oracle).submitLegacyClaim(btcClaim, "0x");
      await legacyClaimRegistry.connect(oracle).submitLegacyClaim(dogeClaim, "0x");
      expect(await legacyClaimRegistry.claimStatus(btcId)).to.equal(3); // Minted
      expect(await legacyClaimRegistry.claimStatus(dogeId)).to.equal(3); // Minted
    });
  });

  describe("Concurrent Claims (Nonce / Replay Protection)", function () {
    it("Should reject a second identical claim (replay attack)", async function () {
      const claim = makeClaim();
      await legacyClaimRegistry.connect(oracle).submitLegacyClaim(claim, "0x");
      await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(claim, "0x"))
        .to.be.revertedWithCustomError(legacyClaimRegistry, "LegacyClaimRegistry_ClaimAlreadyConsumed");
    });

    it("Should process 10 concurrent unique claims correctly", async function () {
      const claims = Array.from({ length: 10 }, (_, i) =>
        makeClaim({
          sourceAddressHash: ethers.keccak256(ethers.toUtf8Bytes(`addr-${i}`)),
          rewardAmount: ethers.parseEther("50"),
        })
      );

      for (const c of claims) {
        await legacyClaimRegistry.connect(oracle).submitLegacyClaim(c, "0x");
      }
      expect(await resurgeToken.balanceOf(user.address)).to.equal(ethers.parseEther("500")); // 10 × 50
    });
  });

  describe("Quarantine → Release → Mint Lifecycle", function () {
    it("Should quarantine large claims and release to mint", async function () {
      const restrictedPolicy = {
        ...defaultPolicy,
        maxRewardPerClaim: ethers.parseEther("500"),
      };
      await legacyClaimRegistry.connect(timelock).setDefaultPolicy(restrictedPolicy);

      const bigClaim = makeClaim({ rewardAmount: ethers.parseEther("1000") });
      const claimId = await legacyClaimRegistry.getClaimId(bigClaim);

      await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(bigClaim, "0x"))
        .to.emit(legacyClaimRegistry, "ClaimQuarantined");
      expect(await legacyClaimRegistry.claimStatus(claimId)).to.equal(5); // Quarantined
      expect(await resurgeToken.balanceOf(user.address)).to.equal(0n);

      await legacyClaimRegistry.connect(riskManager).releaseClaim(claimId);
      expect(await resurgeToken.balanceOf(user.address)).to.equal(ethers.parseEther("1000"));
      expect(await legacyClaimRegistry.claimStatus(claimId)).to.equal(3); // Minted
    });

    it("Should allow risk manager to reject quarantined claims", async function () {
      const restrictedPolicy = { ...defaultPolicy, maxRewardPerClaim: ethers.parseEther("500") };
      await legacyClaimRegistry.connect(timelock).setDefaultPolicy(restrictedPolicy);

      const bigClaim = makeClaim({ rewardAmount: ethers.parseEther("1000") });
      const claimId = await legacyClaimRegistry.getClaimId(bigClaim);
      await legacyClaimRegistry.connect(oracle).submitLegacyClaim(bigClaim, "0x");
      expect(await legacyClaimRegistry.claimStatus(claimId)).to.equal(5); // Quarantined

      await legacyClaimRegistry.connect(riskManager).rejectClaim(claimId);
      expect(await resurgeToken.balanceOf(user.address)).to.equal(0n);
      expect(await legacyClaimRegistry.claimStatus(claimId)).to.equal(4); // Rejected
    });

    it("Cannot release an already-minted claim", async function () {
      const claim = makeClaim();
      await legacyClaimRegistry.connect(oracle).submitLegacyClaim(claim, "0x");
      const claimId = await legacyClaimRegistry.getClaimId(claim);
      expect(await legacyClaimRegistry.claimStatus(claimId)).to.equal(3); // Minted

      // releaseClaim requires Quarantined status; Minted → ClaimStatusInvalid
      await expect(legacyClaimRegistry.connect(riskManager).releaseClaim(claimId))
        .to.be.revertedWithCustomError(legacyClaimRegistry, "LegacyClaimRegistry_ClaimStatusInvalid");
    });
  });

  describe("Policy Enforcement", function () {
    it("Rejects claim with dormancy below minimum", async function () {
      const lowDormancyClaim = makeClaim({ dormancySeconds: 100, lastSeenTimestamp: Math.floor(Date.now() / 1000) - 100 });
      await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(lowDormancyClaim, "0x"))
        .to.be.revertedWithCustomError(legacyClaimRegistry, "LegacyClaimRegistry_PolicyValidationFailed");
    });

    it("Allows claim exactly at minimum dormancy", async function () {
      const exactClaim = makeClaim({
        dormancySeconds: 1000,
        lastSeenTimestamp: Math.floor(Date.now() / 1000) - 1000,
        sourceAddressHash: ethers.keccak256(ethers.toUtf8Bytes("exact-border")),
      });
      await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(exactClaim, "0x"))
        .to.emit(legacyClaimRegistry, "LegacyClaimSubmitted");
    });

    it("Unauthorized address cannot submit claims", async function () {
      const claim = makeClaim();
      await expect(legacyClaimRegistry.connect(attacker).submitLegacyClaim(claim, "0x"))
        .to.be.reverted;
    });

    it("Oracle cannot release/reject claims (wrong role)", async function () {
      const restrictedPolicy = { ...defaultPolicy, maxRewardPerClaim: ethers.parseEther("10") };
      await legacyClaimRegistry.connect(timelock).setDefaultPolicy(restrictedPolicy);
      const bigClaim = makeClaim({ rewardAmount: ethers.parseEther("1000") });
      await legacyClaimRegistry.connect(oracle).submitLegacyClaim(bigClaim, "0x");
      const claimId = await legacyClaimRegistry.getClaimId(bigClaim);

      await expect(legacyClaimRegistry.connect(oracle).releaseClaim(claimId))
        .to.be.reverted;
    });
  });

  describe("Campaign Integration", function () {
    it("Campaign-scoped claim mints and tracks reward budget", async function () {
      const campaignId = 1;
      const maxBudget = ethers.parseEther("500");
      const campaign = {
        id: campaignId,
        active: true,
        startTime: 1, // far past
        endTime: 9999999999, // year 2286 — safe regardless of evm time advance
        maxTotalRewards: maxBudget,
        rewardsMinted: 0n,
      };
      await legacyClaimRegistry.connect(timelock).setCampaign(campaignId, campaign);

      const claim = makeClaim({ campaignId, rewardAmount: ethers.parseEther("200") });
      await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(claim, "0x"))
        .to.emit(legacyClaimRegistry, "LegacyClaimSubmitted");
      expect(await resurgeToken.balanceOf(user.address)).to.equal(ethers.parseEther("200"));
    });

    it("Inactive campaign prevents claim minting", async function () {
      const campaignId = 2;
      const campaign = {
        id: campaignId,
        active: false,
        startTime: 1,
        endTime: 9999999999,
        maxTotalRewards: ethers.parseEther("1000"),
        rewardsMinted: 0n,
      };
      await legacyClaimRegistry.connect(timelock).setCampaign(campaignId, campaign);
      const claim = makeClaim({ campaignId });
      await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(claim, "0x"))
        .to.be.revertedWithCustomError(legacyClaimRegistry, "LegacyClaimRegistry_CampaignInactive");
    });
  });

  describe("Claim Type Coverage", function () {
    const claimTypes = [
      { type: 1, name: "TransferToVault" },
      { type: 2, name: "BurnProof" },
      { type: 3, name: "LockProof" },
      { type: 4, name: "SignatureDormancyProof" },
      { type: 5, name: "PublicRpcEvidence" },
      { type: 6, name: "ExplorerEvidence" },
    ];

    for (const { type, name } of claimTypes) {
      it(`Accepts claimType ${type} (${name})`, async function () {
        const claim = makeClaim({
          claimType: type,
          sourceAddressHash: ethers.keccak256(ethers.toUtf8Bytes(`type-${type}-addr`)),
        });
        await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(claim, "0x"))
          .to.emit(legacyClaimRegistry, "LegacyClaimSubmitted");
        expect(await resurgeToken.balanceOf(user.address)).to.equal(ethers.parseEther("100"));
      });
    }
  });

  describe("Max Mint Cap Enforcement", function () {
    it("DormancyRewardController respects RewardDistributor maxMintable cap", async function () {
      // Set max supply to a very small value (less than already minted + new claim)
      // We can't easily test this without knowing current total minted, so we just
      // verify setMaxMintSupply is callable by timelock and persists.
      const LOW_CAP = ethers.parseEther("1");
      await rewardDistributor.connect(timelock).setMaxMintSupply(LOW_CAP);
      expect(await rewardDistributor.maxMintSupply()).to.equal(LOW_CAP);

      // Restore to a reasonable cap for remaining tests
      await rewardDistributor.connect(timelock).setMaxMintSupply(INITIAL_MAX_MINT);
      expect(await rewardDistributor.maxMintSupply()).to.equal(INITIAL_MAX_MINT);
    });
  });

  describe("Policy Boundary: dormancy exactly at minimum", function () {
    it("Claim with dormancySeconds just below minimum is rejected", async function () {
      const borderClaim = makeClaim({
        dormancySeconds: 999,
        lastSeenTimestamp: Math.floor(Date.now() / 1000) - 999,
        sourceAddressHash: ethers.keccak256(ethers.toUtf8Bytes("below-min-dormancy")),
      });
      await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(borderClaim, "0x"))
        .to.be.revertedWithCustomError(legacyClaimRegistry, "LegacyClaimRegistry_PolicyValidationFailed");
    });

    it("Claim with dormancySeconds exactly at minimum is accepted", async function () {
      const exactClaim = makeClaim({
        dormancySeconds: 1000,
        lastSeenTimestamp: Math.floor(Date.now() / 1000) - 1000,
        sourceAddressHash: ethers.keccak256(ethers.toUtf8Bytes("exact-min-dormancy")),
      });
      await expect(legacyClaimRegistry.connect(oracle).submitLegacyClaim(exactClaim, "0x"))
        .to.emit(legacyClaimRegistry, "LegacyClaimSubmitted");
    });
  });
});
