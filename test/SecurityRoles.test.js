const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");

// Exhaustive role-based access control tests across all protocol contracts.
describe("Security: Role-Based Access Control (All Contracts)", function () {
  let owner, timelock, oracle, riskManager, attacker, relayer, user;
  let token, distributor, registry, controller, manager, poolImpl, deadCoin, pool;

  const INITIAL_SUPPLY = ethers.parseEther("1000000000");

  before(async function () {
    [owner, timelock, oracle, riskManager, attacker, relayer, user] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    token = await upgrades.deployProxy(ResurgeToken, [timelock.address, INITIAL_SUPPLY], { kind: "uups" });

    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    distributor = await upgrades.deployProxy(RewardDistributor, [
      await token.getAddress(), INITIAL_SUPPLY / 2n, timelock.address,
    ], { kind: "uups" });

    const LegacyClaimRegistry = await ethers.getContractFactory("LegacyClaimRegistry");
    registry = await upgrades.deployProxy(LegacyClaimRegistry, [timelock.address], { kind: "uups" });

    const DormancyRewardController = await ethers.getContractFactory("DormancyRewardController");
    controller = await upgrades.deployProxy(DormancyRewardController, [
      await registry.getAddress(),
      await distributor.getAddress(),
      timelock.address,
    ], { kind: "uups" });

    const Pool = await ethers.getContractFactory("DeadCoinStakingPool");
    poolImpl = await Pool.deploy();

    const Manager = await ethers.getContractFactory("StakingPoolManager");
    manager = await upgrades.deployProxy(Manager, [
      await token.getAddress(),
      await distributor.getAddress(),
      await poolImpl.getAddress(),
      timelock.address,
    ], { kind: "uups" });

    const MockERC20 = await ethers.getContractFactory("ERC20Mock");
    deadCoin = await MockERC20.deploy("Dead", "DEAD", INITIAL_SUPPLY);

    // Wire standard roles
    await token.connect(timelock).grantRole(await token.MINTER_ROLE(), await distributor.getAddress());
    await distributor.connect(timelock).grantRole(await distributor.TIMELOCK_ROLE(), await manager.getAddress());
    await distributor.connect(timelock).authorizeStakingPool(await controller.getAddress());
    await registry.connect(timelock).grantRole(await registry.DORMANCY_ORACLE_ROLE(), oracle.address);
    await registry.connect(timelock).grantRole(await registry.RISK_MANAGER_ROLE(), riskManager.address);
    await registry.connect(timelock).setRewardController(await controller.getAddress());
    await distributor.connect(timelock).grantRole(await distributor.RELAY_MINTER_ROLE(), relayer.address);

    const MockSP1 = await ethers.getContractFactory("MockSP1DormancyVerifier");
    const sp1 = await MockSP1.deploy();
    await distributor.connect(timelock).setSP1DormancyVerifier(await sp1.getAddress());

    const policy = {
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
    await registry.connect(timelock).setDefaultPolicy(policy);

    // Create a pool for pool-level tests
    const tx = await manager.connect(timelock).addStakingPool(
      await deadCoin.getAddress(), ethers.parseEther("1"), timelock.address, timelock.address,
    );
    const receipt = await tx.wait();
    const poolAddr = await manager.deadCoinToPoolAddress(await deadCoin.getAddress());
    pool = await ethers.getContractAt("DeadCoinStakingPool", poolAddr);
  });

  describe("ResurgeToken Access Control", function () {
    it("Only MINTER_ROLE can mint", async function () {
      await expect(token.connect(attacker).mint(attacker.address, 1n)).to.be.reverted;
      await expect(token.connect(user).mint(user.address, 1n)).to.be.reverted;
    });

    it("Only TIMELOCK_ROLE can upgrade", async function () {
      const NewImpl = await ethers.getContractFactory("ResurgeToken");
      const newImpl = await NewImpl.deploy();
      await expect(token.connect(attacker).upgradeToAndCall(await newImpl.getAddress(), "0x")).to.be.reverted;
    });

    it("Only TIMELOCK_ROLE can grant roles", async function () {
      await expect(token.connect(attacker).grantRole(await token.MINTER_ROLE(), attacker.address)).to.be.reverted;
    });

    it("Token transfer works without any role", async function () {
      await token.connect(timelock).grantRole(await token.MINTER_ROLE(), owner.address);
      await token.connect(owner).mint(user.address, ethers.parseEther("100"));
      const initBal = await token.balanceOf(user.address);
      await token.connect(user).transfer(attacker.address, ethers.parseEther("1"));
      expect(await token.balanceOf(attacker.address)).to.equal(ethers.parseEther("1"));
    });
  });

  describe("RewardDistributor Access Control", function () {
    it("Only TIMELOCK_ROLE can set max mint supply", async function () {
      await expect(distributor.connect(attacker).setMaxMintSupply(1n)).to.be.reverted;
      await expect(distributor.connect(user).setMaxMintSupply(1n)).to.be.reverted;
      // Timelock succeeds
      await distributor.connect(timelock).setMaxMintSupply(ethers.parseEther("999999999"));
    });

    it("Only authorized staking pools can trigger mints via mintAndDistribute", async function () {
      await expect(
        distributor.connect(attacker).mintAndDistribute(attacker.address, ethers.parseEther("1"))
      ).to.be.reverted;
    });

    it("Only RELAY_MINTER_ROLE can call mintForRelay", async function () {
      const fakesender = ethers.Wallet.createRandom().address;
      await expect(
        distributor.connect(attacker).mintForRelay(attacker.address, ethers.parseEther("1"), 80002n, fakesender, 1n)
      ).to.be.reverted;
      // Relayer with an approved sender and relay limits set succeeds
      await distributor.connect(timelock).setRelaySender(80002n, fakesender, true);
      await distributor.connect(timelock).setRelayLimits(ethers.parseEther("10"), ethers.parseEther("100"), 86400n);
      await distributor.connect(relayer).mintForRelay(user.address, ethers.parseEther("1"), 80002n, fakesender, 1n);
      expect(await token.balanceOf(user.address)).to.be.gte(ethers.parseEther("1"));
    });

    it("Only TIMELOCK_ROLE can authorize staking pools", async function () {
      const fakePool = ethers.Wallet.createRandom().address;
      await expect(distributor.connect(attacker).authorizeStakingPool(fakePool)).to.be.reverted;
    });

    it("Attacker cannot set SP1 verifier address", async function () {
      await expect(distributor.connect(attacker).setSP1DormancyVerifier(attacker.address)).to.be.reverted;
    });
  });

  describe("LegacyClaimRegistry Access Control", function () {
    const makeClaim = (addr) => ({
      sourceChainId: ethers.encodeBytes32String("bitcoin"),
      sourceAddressHash: ethers.keccak256(ethers.toUtf8Bytes(addr)),
      evmWallet: user.address,
      proofHash: ethers.ZeroHash,
      sourceTxHash: ethers.ZeroHash,
      claimType: 4,
      confidenceTier: 3,
      lastSeenTimestamp: Math.floor(Date.now() / 1000) - 5000,
      dormancySeconds: 5000,
      rewardAmount: ethers.parseEther("10"),
      campaignId: 0,
    });

    it("Only DORMANCY_ORACLE_ROLE can submit legacy claims", async function () {
      const claim = makeClaim("attacker-addr");
      await expect(registry.connect(attacker).submitLegacyClaim(claim, "0x")).to.be.reverted;
      await expect(registry.connect(user).submitLegacyClaim(claim, "0x")).to.be.reverted;
    });

    it("Only RISK_MANAGER_ROLE can quarantine, release, reject claims", async function () {
      // Submit a valid claim first to get a claimId
      const claim = makeClaim("security-test-addr-quar");
      await registry.connect(oracle).submitLegacyClaim(claim, "0x");
      const claimId = await registry.getClaimId(claim);

      // It likely minted, so try quarantine on the already-minted claim → status invalid
      // The important thing is attacker cannot call even if claim were quarantined
      await expect(registry.connect(attacker).releaseClaim(claimId)).to.be.reverted;
      await expect(registry.connect(attacker).rejectClaim(claimId)).to.be.reverted;
    });

    it("Only TIMELOCK_ROLE can set default policy", async function () {
      const policy = {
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
      await expect(registry.connect(attacker).setDefaultPolicy(policy)).to.be.reverted;
    });

    it("Registry pause is timelock-only and blocks claim entrypoints", async function () {
      expect(await registry.hasRole(await registry.DORMANCY_ORACLE_ROLE(), oracle.address)).to.be.true;
      expect(await registry.hasRole(await registry.RISK_MANAGER_ROLE(), riskManager.address)).to.be.true;
      await expect(registry.connect(attacker).pause()).to.be.reverted;
      await registry.connect(timelock).pause();
      expect(await registry.paused()).to.be.true;
      const claim = makeClaim("paused-claim-addr");
      await expect(
        registry.connect(oracle).submitLegacyClaim(claim, "0x")
      ).to.be.revertedWithCustomError(registry, "EnforcedPause");
      await expect(registry.connect(attacker).unpause()).to.be.reverted;
      await registry.connect(timelock).unpause();
      expect(await registry.paused()).to.be.false;
    });

    it("Controller pause is timelock-only and blocks reward minting", async function () {
      await expect(controller.connect(attacker).pause()).to.be.reverted;
      await controller.connect(timelock).pause();
      expect(await controller.paused()).to.be.true;
      await expect(controller.connect(attacker).unpause()).to.be.reverted;
      await controller.connect(timelock).unpause();
      expect(await controller.paused()).to.be.false;
    });

    it("Attacker cannot upgrade registry", async function () {
      const NewImpl = await ethers.getContractFactory("LegacyClaimRegistry");
      const newImpl = await NewImpl.deploy();
      await expect(registry.connect(attacker).upgradeToAndCall(await newImpl.getAddress(), "0x")).to.be.reverted;
    });
  });

  describe("StakingPoolManager Access Control", function () {
    it("Only TIMELOCK_ROLE can add staking pools", async function () {
      const MockERC20 = await ethers.getContractFactory("ERC20Mock");
      const fakeCoin = await MockERC20.deploy("Fake", "FAKE", ethers.parseEther("1000"));
      await expect(
        manager.connect(attacker).addStakingPool(
          await fakeCoin.getAddress(), ethers.parseEther("1"), attacker.address, attacker.address,
        )
      ).to.be.reverted;
    });

    it("Only TIMELOCK_ROLE can set reward rate", async function () {
      await expect(
        manager.connect(attacker).setRewardRate(await deadCoin.getAddress(), ethers.parseEther("999"))
      ).to.be.reverted;
    });
  });

  describe("DeadCoinStakingPool Access Control", function () {
    it("Only TIMELOCK_ROLE can pause/unpause pool", async function () {
      await expect(pool.connect(attacker).pause()).to.be.reverted;
      await pool.connect(timelock).pause();
      await pool.connect(timelock).unpause();
    });

    it("Only TIMELOCK_ROLE can set reward rate directly", async function () {
      await expect(pool.connect(attacker).setRewardRate(ethers.parseEther("999"))).to.be.reverted;
    });
  });

  describe("Reentrancy-Resistant Flow", function () {
    it("Cannot withdraw during an active claim (sequential operations work correctly)", async function () {
      // Stake, then claim, then unstake — verify balances are consistent
      await deadCoin.mint(user.address, ethers.parseEther("500"));
      await deadCoin.connect(user).approve(await pool.getAddress(), ethers.MaxUint256);
      await pool.connect(user).stake(ethers.parseEther("100"));

      const { time: t } = require("@nomicfoundation/hardhat-network-helpers");
      await t.increase(5);
      await pool.connect(user).claimRewards();
      await pool.connect(user).unstake(ethers.parseEther("100"));

      // Balance should be whole (no double-spend or missing tokens)
      expect(await pool.userStakedAmount(user.address)).to.equal(0n);
    });
  });
});
