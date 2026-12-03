const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");

// Verifies that UUPS proxy upgrades preserve all storage state.
describe("Upgrade Preservation (UUPS)", function () {
  let owner, timelock, user;

  beforeEach(async function () {
    [owner, timelock, user] = await ethers.getSigners();
  });

  describe("ResurgeToken", function () {
    let token;
    const INITIAL_SUPPLY = ethers.parseEther("1000000000");
    const MINT_AMOUNT = ethers.parseEther("1000");

    beforeEach(async function () {
      const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
      token = await upgrades.deployProxy(ResurgeToken, [timelock.address, INITIAL_SUPPLY], { kind: "uups" });
      await token.waitForDeployment();
    });

    it("Preserves balances, roles, and supply cap after upgrade", async function () {
      // Set up pre-upgrade state
      await token.connect(timelock).grantRole(await token.MINTER_ROLE(), owner.address);
      await token.connect(owner).mint(user.address, MINT_AMOUNT);

      const balBefore = await token.balanceOf(user.address);
      const supplyBefore = await token.totalSupply();
      const hasMinterBefore = await token.hasRole(await token.MINTER_ROLE(), owner.address);

      // Upgrade to the same implementation (no-op but validates upgrade path)
      const ResurgeTokenV2 = await ethers.getContractFactory("ResurgeToken");
      const upgraded = await upgrades.upgradeProxy(await token.getAddress(), ResurgeTokenV2, {
        call: { fn: "upgradeTo", args: [] },
      }).catch(async () => {
        // If upgradeProxy call signature differs, do it manually
        const newImpl = await ResurgeTokenV2.deploy();
        await newImpl.waitForDeployment();
        await token.connect(timelock).upgradeToAndCall(await newImpl.getAddress(), "0x");
        return token;
      });

      const tokenAfter = await ethers.getContractAt("ResurgeToken", await token.getAddress());

      expect(await tokenAfter.balanceOf(user.address)).to.equal(balBefore);
      expect(await tokenAfter.totalSupply()).to.equal(supplyBefore);
      expect(await tokenAfter.hasRole(await tokenAfter.MINTER_ROLE(), owner.address)).to.equal(hasMinterBefore);
    });
  });

  describe("RewardDistributor", function () {
    let token, distributor;

    beforeEach(async function () {
      const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
      token = await upgrades.deployProxy(ResurgeToken, [timelock.address, ethers.parseEther("1000000000")], { kind: "uups" });

      const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
      distributor = await upgrades.deployProxy(RewardDistributor, [
        await token.getAddress(),
        ethers.parseEther("500000000"),
        timelock.address,
      ], { kind: "uups" });
    });

    it("Preserves max mint supply setting after upgrade", async function () {
      const newCap = ethers.parseEther("123456789");
      await distributor.connect(timelock).setMaxMintSupply(newCap);
      expect(await distributor.maxMintSupply()).to.equal(newCap);

      const NewImpl = await ethers.getContractFactory("RewardDistributor");
      const newImpl = await NewImpl.deploy();
      await newImpl.waitForDeployment();
      await distributor.connect(timelock).upgradeToAndCall(await newImpl.getAddress(), "0x");

      const after = await ethers.getContractAt("RewardDistributor", await distributor.getAddress());
      expect(await after.maxMintSupply()).to.equal(newCap);
      expect(await after.resurgenceToken()).to.equal(await token.getAddress());
    });

    it("Preserves authorized staking pools after upgrade", async function () {
      const fakePool = ethers.Wallet.createRandom().address;
      await distributor.connect(timelock).authorizeStakingPool(fakePool);
      expect(await distributor.authorizedStakingPools(fakePool)).to.be.true;

      const NewImpl = await ethers.getContractFactory("RewardDistributor");
      const newImpl = await NewImpl.deploy();
      await distributor.connect(timelock).upgradeToAndCall(await newImpl.getAddress(), "0x");

      const after = await ethers.getContractAt("RewardDistributor", await distributor.getAddress());
      expect(await after.authorizedStakingPools(fakePool)).to.be.true;
    });
  });

  describe("LegacyClaimRegistry", function () {
    let registry;

    beforeEach(async function () {
      const LegacyClaimRegistry = await ethers.getContractFactory("LegacyClaimRegistry");
      registry = await upgrades.deployProxy(LegacyClaimRegistry, [timelock.address], { kind: "uups" });
    });

    it("Preserves oracle role assignments after upgrade", async function () {
      const ORACLE_ROLE = await registry.DORMANCY_ORACLE_ROLE();
      await registry.connect(timelock).grantRole(ORACLE_ROLE, user.address);
      expect(await registry.hasRole(ORACLE_ROLE, user.address)).to.be.true;

      const NewImpl = await ethers.getContractFactory("LegacyClaimRegistry");
      const newImpl = await NewImpl.deploy();
      await registry.connect(timelock).upgradeToAndCall(await newImpl.getAddress(), "0x");

      const after = await ethers.getContractAt("LegacyClaimRegistry", await registry.getAddress());
      expect(await after.hasRole(ORACLE_ROLE, user.address)).to.be.true;
    });

    it("Only TIMELOCK_ROLE can authorize upgrades", async function () {
      const NewImpl = await ethers.getContractFactory("LegacyClaimRegistry");
      const newImpl = await NewImpl.deploy();
      await newImpl.waitForDeployment();

      await expect(
        registry.connect(user).upgradeToAndCall(await newImpl.getAddress(), "0x")
      ).to.be.reverted;

      await expect(
        registry.connect(user).upgradeToAndCall(await newImpl.getAddress(), "0x")
      ).to.be.reverted;
    });
  });

  describe("StakingPoolManager", function () {
    let token, distributor, poolImpl, manager;

    beforeEach(async function () {
      const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
      token = await upgrades.deployProxy(ResurgeToken, [timelock.address, ethers.parseEther("1000000000")], { kind: "uups" });

      const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
      distributor = await upgrades.deployProxy(RewardDistributor, [
        await token.getAddress(), ethers.parseEther("500000000"), timelock.address,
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
    });

    it("Preserves pool registry mapping after upgrade", async function () {
      const MockERC20 = await ethers.getContractFactory("ERC20Mock");
      const deadCoin = await MockERC20.deploy("Dead", "DEAD", ethers.parseEther("1000000"));
      await distributor.connect(timelock).grantRole(await distributor.TIMELOCK_ROLE(), await manager.getAddress());

      const tx = await manager.connect(timelock).addStakingPool(
        await deadCoin.getAddress(),
        ethers.parseEther("1"),
        timelock.address,
        timelock.address,
      );
      const receipt = await tx.wait();
      const poolAddr = await manager.deadCoinToPoolAddress(await deadCoin.getAddress());
      expect(poolAddr).to.not.equal(ethers.ZeroAddress);

      const NewManagerImpl = await ethers.getContractFactory("StakingPoolManager");
      const newImpl = await NewManagerImpl.deploy();
      await manager.connect(timelock).upgradeToAndCall(await newImpl.getAddress(), "0x");

      const after = await ethers.getContractAt("StakingPoolManager", await manager.getAddress());
      expect(await after.deadCoinToPoolAddress(await deadCoin.getAddress())).to.equal(poolAddr);
    });
  });
});
