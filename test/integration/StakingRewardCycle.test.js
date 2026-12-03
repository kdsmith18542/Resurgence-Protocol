const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time, mine, loadFixture } = require("@nomicfoundation/hardhat-network-helpers");

describe("Staking Reward Full Cycle Integration", function () {
  const INITIAL_SUPPLY = ethers.parseEther("1000000000");
  const REWARD_RATE = ethers.parseEther("10"); // 10 RESURGE/sec
  const STAKE_AMOUNT = ethers.parseEther("1000");

  async function deployFixture() {
    const [owner, timelock, user1, user2, user3] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    const token = await upgrades.deployProxy(ResurgeToken, [timelock.address, INITIAL_SUPPLY], { kind: "uups" });

    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    const distributor = await upgrades.deployProxy(RewardDistributor, [
      await token.getAddress(), INITIAL_SUPPLY / 2n, timelock.address,
    ], { kind: "uups" });

    const Pool = await ethers.getContractFactory("DeadCoinStakingPool");
    const poolImpl = await Pool.deploy();

    const Manager = await ethers.getContractFactory("StakingPoolManager");
    const manager = await upgrades.deployProxy(Manager, [
      await token.getAddress(),
      await distributor.getAddress(),
      await poolImpl.getAddress(),
      timelock.address,
    ], { kind: "uups" });

    const MockERC20 = await ethers.getContractFactory("ERC20Mock");
    const deadCoin = await MockERC20.deploy("Dead Coin", "DEAD", INITIAL_SUPPLY);

    await token.connect(timelock).grantRole(await token.MINTER_ROLE(), await distributor.getAddress());
    await distributor.connect(timelock).grantRole(await distributor.TIMELOCK_ROLE(), await manager.getAddress());

    const tx = await manager.connect(timelock).addStakingPool(
      await deadCoin.getAddress(), REWARD_RATE, timelock.address, timelock.address,
    );
    const receipt = await tx.wait();
    const poolAddr = await manager.deadCoinToPoolAddress(await deadCoin.getAddress());
    const pool = await ethers.getContractAt("DeadCoinStakingPool", poolAddr);

    for (const user of [user1, user2, user3]) {
      await deadCoin.mint(user.address, STAKE_AMOUNT * 10n);
      await deadCoin.connect(user).approve(poolAddr, ethers.MaxUint256);
    }

    return { token, distributor, manager, pool, deadCoin, owner, timelock, user1, user2, user3 };
  }

  describe("Single User Lifecycle", function () {
    it("Stakes, earns proportional rewards, claims, then unstakes cleanly", async function () {
      const { pool, token, user1 } = await loadFixture(deployFixture);

      await pool.connect(user1).stake(STAKE_AMOUNT);
      expect(await pool.userStakedAmount(user1.address)).to.equal(STAKE_AMOUNT);

      const DURATION = 60;
      await time.increase(DURATION);
      await mine();

      const earned = await pool.earned(user1.address);
      const expected = REWARD_RATE * BigInt(DURATION);
      expect(earned).to.be.closeTo(expected, REWARD_RATE * 2n);

      const balBefore = await token.balanceOf(user1.address);
      await pool.connect(user1).claimRewards();
      const balAfter = await token.balanceOf(user1.address);
      const received = balAfter - balBefore;
      // Should receive a meaningful reward (within 10% of expected)
      expect(received).to.be.gt(expected / 2n);
      expect(received).to.be.closeTo(expected, expected / 5n);
      expect(await pool.earned(user1.address)).to.equal(0n);

      await pool.connect(user1).unstake(STAKE_AMOUNT);
      expect(await pool.userStakedAmount(user1.address)).to.equal(0n);
    });

    it("Reward accumulation is zero when nothing is staked", async function () {
      const { pool } = await loadFixture(deployFixture);
      // Use a random address that has never interacted with the pool
      const stranger = ethers.Wallet.createRandom().address;
      expect(await pool.earned(stranger)).to.equal(0n);
      expect(await pool.totalStakedSupply()).to.equal(0n);
      await time.increase(100);
      await mine();
      // Total supply is still 0, no one staked, so stranger earns nothing
      expect(await pool.earned(stranger)).to.equal(0n);
    });
  });

  describe("Multi-User Proportional Rewards", function () {
    it("Two stakers split rewards proportionally to stake size", async function () {
      const { pool, user1, user2 } = await loadFixture(deployFixture);

      await pool.connect(user1).stake(STAKE_AMOUNT);
      await pool.connect(user2).stake(STAKE_AMOUNT * 3n); // 3× larger

      await time.increase(100);
      await mine();

      const earned1 = await pool.earned(user1.address);
      const earned2 = await pool.earned(user2.address);

      // user2 should earn ~3× more
      expect(earned2).to.be.closeTo(earned1 * 3n, earned1 / 4n);

      await pool.connect(user1).claimRewards();
      await pool.connect(user2).claimRewards();
      await pool.connect(user1).unstake(STAKE_AMOUNT);
      await pool.connect(user2).unstake(STAKE_AMOUNT * 3n);
    });

    it("Late entrant only earns from stake time, not retroactively", async function () {
      const { pool, user1, user2 } = await loadFixture(deployFixture);

      await pool.connect(user1).stake(STAKE_AMOUNT);
      await time.increase(30);
      await mine();

      const earnedUser1BeforeUser2 = await pool.earned(user1.address);

      await pool.connect(user2).stake(STAKE_AMOUNT);
      expect(await pool.earned(user2.address)).to.equal(0n);

      await time.increase(30);
      await mine();

      const earned2 = await pool.earned(user2.address);
      expect(earned2).to.be.gt(0n);
      // user2 joined mid-way; their 30s < user1's total 60s (with dilution)
      expect(earned2).to.be.lt(earnedUser1BeforeUser2);

      await pool.connect(user1).unstake(STAKE_AMOUNT);
      await pool.connect(user2).unstake(STAKE_AMOUNT);
    });
  });

  describe("Re-stake After Full Withdrawal", function () {
    it("User earns 0 immediately after re-stake, then accrues again", async function () {
      const { pool, user3 } = await loadFixture(deployFixture);

      await pool.connect(user3).stake(STAKE_AMOUNT);
      await time.increase(20);
      await pool.connect(user3).claimRewards();
      await pool.connect(user3).unstake(STAKE_AMOUNT);
      // Drain any dust rewards accrued between claimRewards and unstake
      if ((await pool.earned(user3.address)) > 0n) {
        await pool.connect(user3).claimRewards();
      }

      expect(await pool.userStakedAmount(user3.address)).to.equal(0n);
      expect(await pool.earned(user3.address)).to.equal(0n);

      await pool.connect(user3).stake(STAKE_AMOUNT / 2n);
      expect(await pool.userStakedAmount(user3.address)).to.equal(STAKE_AMOUNT / 2n);
      // Immediately after stake: earned should be 0 (staked at current reward checkpoint)
      expect(await pool.earned(user3.address)).to.equal(0n);

      await time.increase(10);
      await mine();
      expect(await pool.earned(user3.address)).to.be.gt(0n);

      await pool.connect(user3).unstake(STAKE_AMOUNT / 2n);
    });
  });

  describe("Reward Rate Changes", function () {
    it("Rate change affects future accrual without retroactive modification", async function () {
      const { pool, manager, deadCoin, timelock, user1 } = await loadFixture(deployFixture);

      await pool.connect(user1).stake(STAKE_AMOUNT);
      await time.increase(10);
      await mine();

      const earnedBefore = await pool.earned(user1.address);
      expect(earnedBefore).to.be.closeTo(REWARD_RATE * 10n, REWARD_RATE * 2n);

      // Snapshot earned before rate change, then update rate
      await manager.connect(timelock).setRewardRate(await deadCoin.getAddress(), REWARD_RATE * 2n);
      expect(await pool.rewardRatePerSecond()).to.equal(REWARD_RATE * 2n);

      await time.increase(10);
      await mine();

      const earnedAfter = await pool.earned(user1.address);
      // New accrual over 10s at 2× rate ≈ 2× the first 10s
      const delta = earnedAfter - earnedBefore;
      expect(delta).to.be.closeTo(REWARD_RATE * 2n * 10n, REWARD_RATE * 4n);

      await pool.connect(user1).claimRewards();
      await pool.connect(user1).unstake(STAKE_AMOUNT);
    });
  });

  describe("Emergency Pause", function () {
    it("Staking blocked when pool is paused; resumes after unpause", async function () {
      const { pool, timelock, user1 } = await loadFixture(deployFixture);

      await pool.connect(timelock).pause();
      expect(await pool.paused()).to.be.true;

      await expect(pool.connect(user1).stake(STAKE_AMOUNT)).to.be.reverted;

      await pool.connect(timelock).unpause();
      await pool.connect(user1).stake(STAKE_AMOUNT);
      await pool.connect(user1).unstake(STAKE_AMOUNT);
    });
  });

  describe("Overflow / Underflow Guards", function () {
    it("Cannot unstake more than staked — reverts with InsufficientBalance", async function () {
      const { pool, user1 } = await loadFixture(deployFixture);

      await pool.connect(user1).stake(STAKE_AMOUNT);
      await expect(pool.connect(user1).unstake(STAKE_AMOUNT * 2n))
        .to.be.revertedWithCustomError(pool, "InsufficientBalance");
      await pool.connect(user1).unstake(STAKE_AMOUNT);
    });

    it("Cannot stake 0 — reverts with InvalidAmount", async function () {
      const { pool, user1 } = await loadFixture(deployFixture);
      await expect(pool.connect(user1).stake(0n))
        .to.be.revertedWithCustomError(pool, "InvalidAmount");
    });

    it("Cannot unstake 0 — reverts with InvalidAmount", async function () {
      const { pool, user1 } = await loadFixture(deployFixture);
      await pool.connect(user1).stake(STAKE_AMOUNT);
      await expect(pool.connect(user1).unstake(0n))
        .to.be.revertedWithCustomError(pool, "InvalidAmount");
      await pool.connect(user1).unstake(STAKE_AMOUNT);
    });
  });

  describe("Total Supply Tracking", function () {
    it("totalStaked increases on stake and decreases on unstake", async function () {
      const { pool, user1, user2 } = await loadFixture(deployFixture);

      expect(await pool.totalStakedSupply()).to.equal(0n);

      await pool.connect(user1).stake(STAKE_AMOUNT);
      expect(await pool.totalStakedSupply()).to.equal(STAKE_AMOUNT);

      await pool.connect(user2).stake(STAKE_AMOUNT * 2n);
      expect(await pool.totalStakedSupply()).to.equal(STAKE_AMOUNT * 3n);

      await pool.connect(user1).unstake(STAKE_AMOUNT);
      expect(await pool.totalStakedSupply()).to.equal(STAKE_AMOUNT * 2n);

      await pool.connect(user2).unstake(STAKE_AMOUNT * 2n);
      expect(await pool.totalStakedSupply()).to.equal(0n);
    });
  });
});
