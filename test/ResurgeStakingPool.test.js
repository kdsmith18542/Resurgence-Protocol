const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time, mine } = require("@nomicfoundation/hardhat-network-helpers");

describe("ResurgeStakingPool (Upgradeable)", function () {
  let resurgeToken, rewardDistributor, resurgePool, timelock;
  let owner, user1, user2;
  let poolAddress;

  const INITIAL_SUPPLY = ethers.parseEther("1000000000");
  const MAX_MINT = ethers.parseEther("500000000");
  const REWARD_RATE = ethers.parseEther("1");
  const STAKE_AMOUNT = ethers.parseEther("1000");

  beforeEach(async function () {
    [owner, timelock, user1, user2] = await ethers.getSigners();

    // 1. Deploy ResurgeToken (Proxy)
    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    resurgeToken = await upgrades.deployProxy(ResurgeToken, [timelock.address, INITIAL_SUPPLY], { kind: 'uups' });
    await resurgeToken.waitForDeployment();

    // 2. Deploy RewardDistributor (Proxy)
    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    rewardDistributor = await upgrades.deployProxy(RewardDistributor, [
      await resurgeToken.getAddress(), MAX_MINT, timelock.address
    ], { kind: 'uups' });
    await rewardDistributor.waitForDeployment();

    // 3. Deploy ResurgeStakingPool (Proxy)
    const ResurgeStakingPool = await ethers.getContractFactory("ResurgeStakingPool");
    resurgePool = await upgrades.deployProxy(ResurgeStakingPool, [
      await resurgeToken.getAddress(),
      await rewardDistributor.getAddress(),
      timelock.address,
      REWARD_RATE
    ], { kind: 'uups' });
    await resurgePool.waitForDeployment();
    poolAddress = await resurgePool.getAddress();

    // 4. Grant roles
    const MINTER_ROLE = await resurgeToken.MINTER_ROLE();
    await resurgeToken.connect(timelock).grantRole(MINTER_ROLE, await rewardDistributor.getAddress());
    await rewardDistributor.connect(timelock).authorizeStakingPool(poolAddress);

    // 5. Fund users with RESURGE
    await resurgeToken.connect(timelock).mint(user1.address, ethers.parseEther("1000000"));
    await resurgeToken.connect(timelock).mint(user2.address, ethers.parseEther("1000000"));
    await resurgeToken.connect(user1).approve(poolAddress, ethers.parseEther("1000000"));
    await resurgeToken.connect(user2).approve(poolAddress, ethers.parseEther("1000000"));
  });

  describe("Staking", function () {
    it("should stake RESURGE tokens", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      expect(await resurgePool.userStakedAmount(user1.address)).to.equal(STAKE_AMOUNT);
      expect(await resurgePool.totalStakedSupply()).to.equal(STAKE_AMOUNT);
    });

    it("should set delegation on stake", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user2.address);
      expect(await resurgePool.userDelegation(user1.address)).to.equal(user2.address);
    });

    it("should allow delegation to zero address", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, ethers.ZeroAddress);
      expect(await resurgePool.userStakedAmount(user1.address)).to.equal(STAKE_AMOUNT);
    });

    it("should revert staking zero amount", async function () {
      await expect(resurgePool.connect(user1).stake(0, user1.address))
        .to.be.revertedWithCustomError(resurgePool, "ResurgeStaking_InvalidAmount");
    });

    it("should update stakedAt timestamp on stake", async function () {
      const tx = await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      const receipt = await tx.wait();
      const block = await ethers.provider.getBlock(receipt.blockNumber);
      expect(await resurgePool.userStakedAt(user1.address)).to.equal(block.timestamp);
    });

    it("should track voting power", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      expect(await resurgePool.getVotingPower(user1.address)).to.equal(STAKE_AMOUNT);
    });
  });

  describe("Unstaking", function () {
    beforeEach(async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
    });

    it("should unstake full amount", async function () {
      await resurgePool.connect(user1).unstake(STAKE_AMOUNT);
      expect(await resurgePool.userStakedAmount(user1.address)).to.equal(0n);
      expect(await resurgePool.totalStakedSupply()).to.equal(0n);
      // 5% penalty = token balance is 999000 + 950 = 999950
      expect(await resurgeToken.balanceOf(user1.address)).to.equal(
        ethers.parseEther("1000000") - ethers.parseEther("50")
      );
    });

    it("should partial unstake", async function () {
      const partial = ethers.parseEther("400");
      await resurgePool.connect(user1).unstake(partial);
      expect(await resurgePool.userStakedAmount(user1.address)).to.equal(STAKE_AMOUNT - partial);
      expect(await resurgePool.totalStakedSupply()).to.equal(STAKE_AMOUNT - partial);
    });

    it("should apply early unstake penalty", async function () {
      // minStakeDuration is 7 days by default, unstaking immediately should trigger penalty
      await resurgePool.connect(user1).unstake(STAKE_AMOUNT);
      // 5% penalty = 50 tokens burned, 950 returned
      expect(await resurgeToken.balanceOf(user1.address)).to.equal(
        ethers.parseEther("1000000") - ethers.parseEther("50")
      );
    });

    it("should not apply penalty after minStakeDuration", async function () {
      await time.increase(7 * 86400 + 1);
      await mine();
      await resurgePool.connect(user1).unstake(STAKE_AMOUNT);
      // Full amount returned
      expect(await resurgeToken.balanceOf(user1.address)).to.equal(ethers.parseEther("1000000"));
    });

    it("should revert unstaking more than staked", async function () {
      await expect(resurgePool.connect(user1).unstake(STAKE_AMOUNT + 1n))
        .to.be.revertedWithCustomError(resurgePool, "ResurgeStaking_InsufficientBalance");
    });

    it("should revert unstaking zero amount", async function () {
      await expect(resurgePool.connect(user1).unstake(0))
        .to.be.revertedWithCustomError(resurgePool, "ResurgeStaking_InvalidAmount");
    });

    it("should burn penalty tokens", async function () {
      const totalBefore = await resurgeToken.totalSupply();
      await resurgePool.connect(user1).unstake(STAKE_AMOUNT);
      const totalAfter = await resurgeToken.totalSupply();
      // 5% of 1000 = 50 burned
      expect(totalBefore - totalAfter).to.equal(ethers.parseEther("50"));
    });
  });

  describe("Rewards", function () {
    beforeEach(async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
    });

    it("should accrue rewards over time", async function () {
      await time.increase(100);
      await mine();
      const earned = await resurgePool.earned(user1.address);
      expect(earned).to.be.closeTo(REWARD_RATE * 100n, ethers.parseEther("2"));
    });

    it("should return zero for non-stakers", async function () {
      expect(await resurgePool.earned(user2.address)).to.equal(0n);
    });

    it("should claim rewards", async function () {
      await time.increase(100);
      await mine();
      const balanceBefore = await resurgeToken.balanceOf(user1.address);
      await resurgePool.connect(user1).claimRewards();
      const balanceAfter = await resurgeToken.balanceOf(user1.address);
      expect(balanceAfter - balanceBefore).to.be.closeTo(REWARD_RATE * 100n, ethers.parseEther("3"));
      expect(await resurgePool.userRewards(user1.address)).to.equal(0n);
    });

    it("should not revert when claiming zero rewards", async function () {
      await resurgePool.connect(user1).claimRewards();
    });

    it("should distribute rewards proportionally with multiple stakers", async function () {
      await resurgePool.connect(user2).stake(STAKE_AMOUNT, user2.address);
      await time.increase(100);
      await mine();
      const earned1 = await resurgePool.earned(user1.address);
      const earned2 = await resurgePool.earned(user2.address);
      // Both staked same amount at different times, rewards should be close
      expect(earned1).to.be.gt(earned2); // user1 staked earlier
      expect(earned1 + earned2).to.be.closeTo(REWARD_RATE * 100n, ethers.parseEther("5"));
    });
  });

  describe("Compounding", function () {
    beforeEach(async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
    });

    it("should compound rewards into stake", async function () {
      await time.increase(100);
      await mine();
      const earned = await resurgePool.earned(user1.address);
      expect(earned).to.be.gt(0n);

      const stakedBefore = await resurgePool.userStakedAmount(user1.address);
      await resurgePool.connect(user1).claimAndRestake();
      const stakedAfter = await resurgePool.userStakedAmount(user1.address);

      expect(stakedAfter - stakedBefore).to.be.closeTo(earned, ethers.parseEther("3"));
      expect(await resurgePool.userRewards(user1.address)).to.equal(0n);
      expect(await resurgePool.totalStakedSupply()).to.equal(stakedAfter);
    });

    it("should earn rewards on compounded stake", async function () {
      await time.increase(100);
      await mine();
      await resurgePool.connect(user1).claimAndRestake();

      await time.increase(100);
      await mine();
      const earnedAfterCompound = await resurgePool.earned(user1.address);
      expect(earnedAfterCompound).to.be.gt(0n);
    });
  });

  describe("Access Control", function () {
    it("should allow RATE_SETTER to set reward rate", async function () {
      const newRate = ethers.parseEther("2");
      await resurgePool.connect(timelock).setRewardRate(newRate);
      expect(await resurgePool.rewardRatePerSecond()).to.equal(newRate);
    });

    it("should prevent non-RATE_SETTER from setting reward rate", async function () {
      await expect(resurgePool.connect(user1).setRewardRate(ethers.parseEther("2")))
        .to.be.reverted;
    });

    it("should refuse a reward rate above MAX_REWARD_RATE", async function () {
      const max = await resurgePool.MAX_REWARD_RATE();
      expect(max).to.equal(ethers.parseEther("1000000000"));

      await expect(resurgePool.connect(timelock).setRewardRate(max + 1n))
        .to.be.revertedWithCustomError(resurgePool, "ResurgeStaking_RewardRateTooHigh");

      await resurgePool.connect(timelock).setRewardRate(max);
      expect(await resurgePool.rewardRatePerSecond()).to.equal(max);
    });

    it("should allow TIMELOCK to set user boost", async function () {
      await resurgePool.connect(timelock).setUserBoost(user1.address, 20000);
      expect(await resurgePool.userBoostBps(user1.address)).to.equal(20000);
    });

    it("should refuse a max boost above the ceiling", async function () {
      const ceiling = await resurgePool.MAX_BOOST_BPS_CEILING();
      expect(ceiling).to.equal(100000n);

      await expect(resurgePool.connect(timelock).setMaxBoost(ceiling + 1n))
        .to.be.revertedWith("Max boost exceeds ceiling");

      await resurgePool.connect(timelock).setMaxBoost(ceiling);
      expect(await resurgePool.maxBoostBps()).to.equal(ceiling);
    });

    it("should prevent boost below 1x", async function () {
      await expect(resurgePool.connect(timelock).setUserBoost(user1.address, 5000))
        .to.be.revertedWith("Boost must be >= 1x");
    });

    it("should allow TIMELOCK to set min stake duration", async function () {
      await resurgePool.connect(timelock).setMinStakeDuration(14 * 86400);
      expect(await resurgePool.minStakeDuration()).to.equal(14 * 86400);
    });

    it("should allow TIMELOCK to set early unstake penalty", async function () {
      await resurgePool.connect(timelock).setEarlyUnstakePenalty(1000); // 10%
      expect(await resurgePool.earlyUnstakePenaltyBps()).to.equal(1000);
    });

    it("should reject a lock longer than a year, which would overflow the lock comparison", async function () {
      // userStakedAt + minStakeDuration must never overflow: an overflow panics every unstake
      // and traps principal with no alternate exit.
      const tooLong = 366 * 86400;
      await expect(resurgePool.connect(timelock).setMinStakeDuration(tooLong))
        .to.be.revertedWith("Duration exceeds maximum");
      expect(await resurgePool.minStakeDuration()).to.equal(7 * 86400);

      await resurgePool.connect(timelock).setMinStakeDuration(365 * 86400);
      expect(await resurgePool.minStakeDuration()).to.equal(365 * 86400);
    });

    it("should let a paused pool have its rate zeroed so it can be retired", async function () {
      await resurgePool.connect(timelock).setRewardRate(REWARD_RATE);
      await resurgePool.connect(timelock).pause();

      // Previously reverted with EnforcedPause, which made a paused pool impossible to retire
      // because StakingPoolManager.deauthorizeRetiredPool requires a zero rate.
      await expect(resurgePool.connect(timelock).setRewardRate(0n)).to.not.be.reverted;
      expect(await resurgePool.rewardRatePerSecond()).to.equal(0n);
    });

    it("should prevent penalty above 25%", async function () {
      await expect(resurgePool.connect(timelock).setEarlyUnstakePenalty(3000))
        .to.be.revertedWith("Max 25% penalty");
    });

    it("should allow EMERGENCY_PAUSER to pause", async function () {
      await resurgePool.connect(timelock).pause();
      expect(await resurgePool.paused()).to.be.true;
    });

    it("should prevent operations when paused", async function () {
      await resurgePool.connect(timelock).pause();
      await expect(resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address))
        .to.be.reverted;
    });

    it("should allow DEFAULT_ADMIN to unpause", async function () {
      await resurgePool.connect(timelock).pause();
      await resurgePool.connect(timelock).unpause();
      expect(await resurgePool.paused()).to.be.false;
    });

    it("should still block staking while paused", async function () {
      await resurgePool.connect(timelock).pause();
      await expect(resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address))
        .to.be.revertedWithCustomError(resurgePool, "EnforcedPause");
    });

    it("should allow unstaking while paused so principal is never frozen", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      await time.increase(8 * 86400); // past the default 7-day lock: no penalty
      await resurgePool.connect(timelock).pause();

      await expect(resurgePool.connect(user1).unstake(STAKE_AMOUNT))
        .to.emit(resurgePool, "Unstaked")
        .withArgs(user1.address, STAKE_AMOUNT, 0n);

      expect(await resurgePool.userStakedAmount(user1.address)).to.equal(0n);
      expect(await resurgePool.totalStakedSupply()).to.equal(0n);
    });
  });

  describe("Lock Timing", function () {
    it("should not re-lock an existing position when compounding a small reward", async function () {
      // Small rate so the compounded reward is tiny next to the principal.
      await resurgePool.connect(timelock).setRewardRate(1000n); // 1000 wei/s
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);

      const stakedAt = await resurgePool.userStakedAt(user1.address);
      await time.increase(6 * 86400); // six days into the seven-day lock
      const nowTs = BigInt(await time.latest());
      const earnedBefore = await resurgePool.earned(user1.address);
      expect(earnedBefore).to.be.gt(0n);

      await resurgePool.connect(user1).claimAndRestake();

      const after = await resurgePool.userStakedAt(user1.address);
      // The old principal keeps its original lock; only the compounded amount could
      // shift it. With a reward this small the stake-weighted average barely moves.
      expect(after).to.be.gte(stakedAt);
      expect(after - stakedAt).to.be.lt(60n);
      // And it is nowhere near a full re-lock to "now".
      expect(nowTs - after).to.be.gt(6 * 86400 - 3600);
    });

    it("should reset the lock when a position is opened after a full withdrawal", async function () {
      await resurgePool.connect(timelock).setRewardRate(0n);
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      await time.increase(8 * 86400);
      await resurgePool.connect(user1).unstake(STAKE_AMOUNT);

      expect(await resurgePool.userStakedAt(user1.address)).to.equal(0n);

      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      const reopened = await resurgePool.userStakedAt(user1.address);
      expect(reopened).to.be.gt(0n);
      expect(reopened).to.equal(BigInt(await time.latest()));
    });

    it("should blend the lock on a large top-up so it cannot inherit an expired lock", async function () {
      await resurgePool.connect(timelock).setRewardRate(0n);

      // Seed a dust position and let its seven-day lock expire.
      await resurgePool.connect(user1).stake(1n, user1.address);
      await time.increase(8 * 86400);
      const smallLock = await resurgePool.userStakedAt(user1.address);
      const nowTs = BigInt(await time.latest());

      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      const blended = await resurgePool.userStakedAt(user1.address);

      // Amount-weighted average of the dust lock and the top-up timestamp.
      const expected = (smallLock * 1n + nowTs * STAKE_AMOUNT) / (1n + STAKE_AMOUNT);
      expect(blended).to.be.closeTo(expected, 2n);
      // The top-up is still inside the lock, so the whole position pays the penalty.
      expect(nowTs - blended).to.be.lt(60n);

      const total = STAKE_AMOUNT + 1n;
      await expect(resurgePool.connect(user1).unstake(total))
        .to.emit(resurgePool, "Unstaked")
        .withArgs(user1.address, total, (total * 500n) / 10000n);
    });
  });

  describe("Boost Mechanism", function () {
    beforeEach(async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
    });

    it("should apply 2x boost to rewards", async function () {
      await resurgePool.connect(timelock).setUserBoost(user1.address, 20000); // 200% of base = 2x
      await time.increase(100);
      await mine();
      const earned = await resurgePool.earned(user1.address);
      // 1 RESURGE/s * 100s * 2x = 200 (with tolerance)
      expect(earned).to.be.closeTo(REWARD_RATE * 100n * 20000n / 10000n, ethers.parseEther("5"));
    });

    it("should use base boost when user boost not set", async function () {
      await time.increase(100);
      await mine();
      const earned = await resurgePool.earned(user1.address);
      expect(earned).to.be.closeTo(REWARD_RATE * 100n, ethers.parseEther("3")); // baseBoostBps = 10000 = 1x
    });

    it("should settle past rewards at the old boost and not reprice them", async function () {
      await time.increase(100);
      const beforeBoost = await resurgePool.earned(user1.address);
      expect(beforeBoost).to.be.closeTo(REWARD_RATE * 100n, ethers.parseEther("3"));

      // Settle the 100 seconds already accrued at 1x, then apply 2x to future accrual.
      await resurgePool.connect(timelock).setUserBoost(user1.address, 20000);
      const afterChange = await resurgePool.earned(user1.address);
      expect(afterChange).to.be.closeTo(beforeBoost, ethers.parseEther("1"));

      await time.increase(100);
      const later = await resurgePool.earned(user1.address);
      // 100 settled at 1x + 100 seconds compounded at 2x.
      expect(later).to.be.closeTo(beforeBoost + REWARD_RATE * 100n * 2n, ethers.parseEther("6"));
      expect(await resurgePool.userSettledRewards(user1.address)).to.be.closeTo(
        beforeBoost, ethers.parseEther("1")
      );
    });

    it("should pay settled rewards at the old boost when claimed later", async function () {
      await time.increase(100);
      const settled = await resurgePool.earned(user1.address);
      await resurgePool.connect(timelock).setUserBoost(user1.address, 30000);

      const balanceBefore = await resurgeToken.balanceOf(user1.address);
      await time.increase(100);
      await expect(resurgePool.connect(user1).claimRewards())
        .to.emit(resurgePool, "RewardsClaimed");

      const gained = (await resurgeToken.balanceOf(user1.address)) - balanceBefore;
      // settled at 1x plus the next 100 seconds at 3x — never 3x on the past rewards.
      expect(gained).to.be.closeTo(
        settled + REWARD_RATE * 100n * 3n, ethers.parseEther("8")
      );
      expect(await resurgePool.userSettledRewards(user1.address)).to.equal(0n);
      expect(await resurgePool.earned(user1.address)).to.be.lt(ethers.parseEther("1"));
    });
  });

  describe("Delegation", function () {
    it("should set delegation after staking", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      await resurgePool.connect(user1).setDelegate(user2.address);
      expect(await resurgePool.userDelegation(user1.address)).to.equal(user2.address);
    });
  });

  describe("Upgradeability", function () {
    it("should preserve state after upgrade", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);

      // Grant TIMELOCK_ROLE to owner for upgrade authorization
      await resurgePool.connect(timelock).grantRole(
        await resurgePool.TIMELOCK_ROLE(), owner.address
      );

      const V2 = await ethers.getContractFactory("ResurgeStakingPool");
      await upgrades.upgradeProxy(poolAddress, V2);

      expect(await resurgePool.userStakedAmount(user1.address)).to.equal(STAKE_AMOUNT);
      expect(await resurgePool.totalStakedSupply()).to.equal(STAKE_AMOUNT);
    });
  });

  describe("Staked vote checkpoints", function () {
    it("counts a stake as self-delegated weight", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      expect(await resurgePool.getStakedVotes(user1.address)).to.equal(STAKE_AMOUNT);
    });

    it("moves the weight when staked votes are delegated", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      await resurgePool.connect(user1).delegateStakedVotes(user2.address);

      expect(await resurgePool.getStakedVotes(user1.address)).to.equal(0n);
      expect(await resurgePool.getStakedVotes(user2.address)).to.equal(STAKE_AMOUNT);
    });

    it("aggregates weight from several delegators", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      await resurgePool.connect(user2).stake(STAKE_AMOUNT, user2.address);
      await resurgePool.connect(user2).delegateStakedVotes(user1.address);

      expect(await resurgePool.getStakedVotes(user1.address)).to.equal(STAKE_AMOUNT * 2n);
      expect(await resurgePool.getStakedVotes(user2.address)).to.equal(0n);
    });

    it("removes weight on unstake and answers for a past block", async function () {
      await resurgePool.connect(user1).stake(STAKE_AMOUNT, user1.address);
      const stakeBlock = await ethers.provider.getBlockNumber();
      await mine(5);

      await resurgePool.connect(user1).unstake(STAKE_AMOUNT);

      // Current state reflects the withdrawal...
      expect(await resurgePool.getStakedVotes(user1.address)).to.equal(0n);
      expect(await resurgePool.totalStakedSupply()).to.equal(0n);

      // ...while the historical lookup still reports the weight as it stood then.
      expect(await resurgePool.getPastStakedVotes(user1.address, stakeBlock)).to.equal(STAKE_AMOUNT);
      expect(await resurgePool.getPastTotalStakedSupply(stakeBlock)).to.equal(STAKE_AMOUNT);
    });
  });
});
