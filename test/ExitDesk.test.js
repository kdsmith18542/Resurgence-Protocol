const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

// Exit desk (phase 1): DeadTokenRegistry, ExitDesk, DeskVault, FeeRewardDistributor,
// plus the per-user stake checkpoints added to ResurgeStakingPool.
// All numbers below are placeholders for tests, not proposed production values.
describe("Exit desk", function () {
  const WEEK = 7 * 24 * 60 * 60;
  const DAY = 24 * 60 * 60;
  const EVIDENCE = ethers.keccak256(ethers.toUtf8Bytes("listing evidence bundle"));
  const PRICE = ethers.parseUnits("0.01", 18); // price per lot, in the mock "USDC"
  const MAX_PRICE = ethers.parseUnits("1", 18);
  const USDC_FIRST = ethers.parseUnits("3", 18);
  const USDC_EXTRA = ethers.parseUnits("1", 18);
  const USDC_CAP = ethers.parseUnits("25", 18);
  const ETH_FIRST = ethers.parseEther("0.001");
  const ETH_EXTRA = ethers.parseEther("0.0003");
  const ETH_CAP = ethers.parseEther("0.01");
  const ETH = ethers.ZeroAddress;

  let deployer, timelock, guardian, treasury, seller, staker1, staker2, staker3, other;
  let resurge, rewardDistributor, pool, usdc, deadA, deadB, deadC;
  let registry, vault, feeRewards, desk;

  async function deployCore() {
    [deployer, timelock, guardian, treasury, seller, staker1, staker2, staker3, other] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    resurge = await upgrades.deployProxy(ResurgeToken, [timelock.address, ethers.parseEther("1000000000")], { kind: "uups" });
    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    rewardDistributor = await upgrades.deployProxy(
      RewardDistributor,
      [await resurge.getAddress(), ethers.parseEther("500000000"), timelock.address],
      { kind: "uups" }
    );
    const Pool = await ethers.getContractFactory("ResurgeStakingPool");
    pool = await upgrades.deployProxy(
      Pool,
      [await resurge.getAddress(), await rewardDistributor.getAddress(), timelock.address, 0],
      { kind: "uups" }
    );
    const poolAddr = await pool.getAddress();

    for (const s of [staker1, staker2, staker3]) {
      await resurge.connect(timelock).mint(s.address, ethers.parseEther("1000000"));
      await resurge.connect(s).approve(poolAddr, ethers.MaxUint256);
    }

    const ERC20Mock = await ethers.getContractFactory("ERC20Mock");
    usdc = await ERC20Mock.deploy("USD Coin (mock)", "USDC", 0);
    deadA = await ERC20Mock.deploy("Dead A", "DEADA", 0);
    deadB = await ERC20Mock.deploy("Dead B", "DEADB", 0);
    deadC = await ERC20Mock.deploy("Dead C", "DEADC", 0);
  }

  async function deployDesk() {
    const Registry = await ethers.getContractFactory("DeadTokenRegistry");
    registry = await upgrades.deployProxy(
      Registry,
      [timelock.address, guardian.address, [await resurge.getAddress(), await usdc.getAddress()]],
      { kind: "uups" }
    );
    const Vault = await ethers.getContractFactory("DeskVault");
    vault = await upgrades.deployProxy(Vault, [timelock.address], { kind: "uups" });
    const FeeRewards = await ethers.getContractFactory("FeeRewardDistributor");
    feeRewards = await upgrades.deployProxy(
      FeeRewards,
      [timelock.address, guardian.address, await pool.getAddress(), [ETH, await usdc.getAddress()], WEEK, 26],
      { kind: "uups" }
    );
    const Desk = await ethers.getContractFactory("ExitDesk");
    desk = await upgrades.deployProxy(
      Desk,
      [
        {
          timelock: timelock.address,
          emergencyPauser: guardian.address,
          registry: await registry.getAddress(),
          vault: await vault.getAddress(),
          feeDistributor: await feeRewards.getAddress(),
          treasury: treasury.address,
          priceToken: await usdc.getAddress(),
          pricePerLot: PRICE,
          maxPricePerLot: MAX_PRICE,
          treasuryBps: 2000,
          floatBps: 1000,
          maxItemsPerSale: 25,
          maxLotsPerTokenPerDay: 2,
        },
      ],
      { kind: "uups" }
    );
    const deskAddr = await desk.getAddress();
    await desk.connect(timelock).configureFeeAsset(await usdc.getAddress(), true, USDC_FIRST, USDC_EXTRA, USDC_CAP);
    await desk.connect(timelock).configureFeeAsset(ETH, true, ETH_FIRST, ETH_EXTRA, ETH_CAP);

    // Fund the float and the seller.
    await usdc.mint(other.address, ethers.parseUnits("100", 18));
    await usdc.connect(other).approve(deskAddr, ethers.MaxUint256);
    await desk.connect(other).fundFloat(ethers.parseUnits("1", 18));

    await usdc.mint(seller.address, ethers.parseUnits("100", 18));
    await usdc.connect(seller).approve(deskAddr, ethers.MaxUint256);
    for (const t of [deadA, deadB, deadC]) {
      await t.mint(seller.address, ethers.parseEther("5000000"));
      await t.connect(seller).approve(deskAddr, ethers.MaxUint256);
    }
    await registry.connect(timelock).listToken(await deadA.getAddress(), EVIDENCE);
    await registry.connect(timelock).listToken(await deadB.getAddress(), EVIDENCE);
  }

  beforeEach(async function () {
    await deployCore();
    // Stakers 1 and 2 stake 3:1 before the fee distributor opens its first period.
    await pool.connect(staker1).stake(ethers.parseEther("3000"), staker1.address);
    await pool.connect(staker2).stake(ethers.parseEther("1000"), staker1.address); // delegates votes away
    await deployDesk();
  });

  describe("DeadTokenRegistry", function () {
    it("lists only through the timelock, with evidence", async function () {
      const c = await deadC.getAddress();
      await expect(registry.connect(other).listToken(c, EVIDENCE)).to.be.reverted;
      await expect(registry.connect(guardian).listToken(c, EVIDENCE)).to.be.reverted;
      await expect(registry.connect(timelock).listToken(c, ethers.ZeroHash))
        .to.be.revertedWithCustomError(registry, "DeadTokenRegistry_MissingEvidence");
      await expect(registry.connect(timelock).listToken(c, EVIDENCE)).to.emit(registry, "TokenListed");
      expect(await registry.isEligible(c)).to.equal(true);
      expect((await registry.getListing(c)).evidenceHash).to.equal(EVIDENCE);
    });

    it("never lists RESURGE or the price token", async function () {
      await expect(registry.connect(timelock).listToken(await resurge.getAddress(), EVIDENCE))
        .to.be.revertedWithCustomError(registry, "DeadTokenRegistry_ForbiddenToken");
      await expect(registry.connect(timelock).listToken(await usdc.getAddress(), EVIDENCE))
        .to.be.revertedWithCustomError(registry, "DeadTokenRegistry_ForbiddenToken");
    });

    it("lets the guardian pause and delist, but only the timelock unpause", async function () {
      const a = await deadA.getAddress();
      await registry.connect(guardian).pauseToken(a);
      expect(await registry.isEligible(a)).to.equal(false);
      await expect(registry.connect(guardian).unpauseToken(a)).to.be.reverted;
      await registry.connect(timelock).unpauseToken(a);
      expect(await registry.isEligible(a)).to.equal(true);
      await registry.connect(guardian).delistToken(a, EVIDENCE);
      expect(await registry.isEligible(a)).to.equal(false);
    });
  });

  describe("ExitDesk selling", function () {
    it("buys one token: tokens to the vault, price to the seller, fee split", async function () {
      const a = await deadA.getAddress();
      const amount = ethers.parseEther("1234567");
      const usdcBefore = await usdc.balanceOf(seller.address);

      await expect(desk.connect(seller).sell([a], [amount], await usdc.getAddress()))
        .to.emit(desk, "Sale")
        .withArgs(0, seller.address, a, amount, await usdc.getAddress(), PRICE, await usdc.getAddress(), USDC_FIRST);

      expect(await deadA.balanceOf(await vault.getAddress())).to.equal(amount);
      expect(await deadA.balanceOf(await desk.getAddress())).to.equal(0);
      expect(await usdc.balanceOf(seller.address)).to.equal(usdcBefore - USDC_FIRST + PRICE);

      const u = await usdc.getAddress();
      expect(await desk.treasuryOwed(u)).to.equal((USDC_FIRST * 2000n) / 10000n);
      expect(await desk.stakerOwed(u)).to.equal((USDC_FIRST * 7000n) / 10000n);
      // float = funded 1.0 - price + 10% of fee
      expect(await desk.floatBalance(u)).to.equal(ethers.parseUnits("1", 18) - PRICE + (USDC_FIRST * 1000n) / 10000n);
    });

    it("charges first + extra fee for several tokens, paid in ETH", async function () {
      const tokens = [await deadA.getAddress(), await deadB.getAddress()];
      const fee = ETH_FIRST + ETH_EXTRA;
      expect(await desk.quoteFee(ETH, 2)).to.equal(fee);
      await expect(desk.connect(seller).sell(tokens, [1n, 2n], ETH, { value: fee - 1n }))
        .to.be.revertedWithCustomError(desk, "ExitDesk_WrongEthValue");
      await expect(desk.connect(seller).sell(tokens, [1n, 2n], ETH, { value: fee }))
        .to.emit(desk, "Sale").withArgs(1, seller.address, tokens[1], 2n, await usdc.getAddress(), PRICE, ETH, ETH_EXTRA);
      expect(await desk.stakerOwed(ETH)).to.equal(fee - (fee * 2000n) / 10000n - (fee * 1000n) / 10000n);
      expect(await desk.nextSaleId()).to.equal(2);
    });

    it("rejects ETH sent with an ERC-20 fee", async function () {
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], await usdc.getAddress(), { value: 1n }))
        .to.be.revertedWithCustomError(desk, "ExitDesk_WrongEthValue");
    });

    it("rejects unlisted, paused, duplicate, zero-amount and too many tokens", async function () {
      const a = await deadA.getAddress();
      const c = await deadC.getAddress();
      const u = await usdc.getAddress();
      await expect(desk.connect(seller).sell([c], [1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_TokenNotEligible");
      await expect(desk.connect(seller).sell([a, a], [1n, 1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_DuplicateToken");
      await expect(desk.connect(seller).sell([a], [0n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_ZeroAmount");
      await expect(desk.connect(seller).sell([], [], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_BadLength");
      await expect(desk.connect(seller).sell([a], [1n, 2n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_BadLength");
      await desk.connect(timelock).setLimits(1, 2);
      await expect(desk.connect(seller).sell([a, await deadB.getAddress()], [1n, 1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_TooManyItems");
      await registry.connect(guardian).pauseToken(a);
      await expect(desk.connect(seller).sell([a], [1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_TokenNotEligible");
    });

    it("rejects an unaccepted fee asset", async function () {
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], await deadB.getAddress()))
        .to.be.revertedWithCustomError(desk, "ExitDesk_FeeAssetNotAccepted");
    });

    it("rejects tokens that take a transfer fee", async function () {
      const Fot = await ethers.getContractFactory("MockFeeOnTransferToken");
      const fot = await Fot.deploy();
      await fot.mint(seller.address, 1000n);
      await fot.connect(seller).approve(await desk.getAddress(), ethers.MaxUint256);
      await registry.connect(timelock).listToken(await fot.getAddress(), EVIDENCE);
      await expect(desk.connect(seller).sell([await fot.getAddress()], [1000n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ExitDesk_AmountMismatch");
    });

    it("blocks a token that calls back into the desk", async function () {
      const R = await ethers.getContractFactory("MockReentrantToken");
      const evil = await R.deploy();
      const evilAddr = await evil.getAddress();
      await evil.mint(seller.address, 1000n);
      await evil.connect(seller).approve(await desk.getAddress(), ethers.MaxUint256);
      await registry.connect(timelock).listToken(evilAddr, EVIDENCE);
      const payload = desk.interface.encodeFunctionData("sell", [[evilAddr], [1n], await usdc.getAddress()]);
      await evil.setAttack(await desk.getAddress(), payload);
      await expect(desk.connect(seller).sell([evilAddr], [10n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ReentrancyGuardReentrantCall");
      const drain = desk.interface.encodeFunctionData("forwardStakerFees", [await usdc.getAddress()]);
      await evil.setAttack(await desk.getAddress(), drain);
      await expect(desk.connect(seller).sell([evilAddr], [10n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ReentrancyGuardReentrantCall");
    });

    it("enforces the per-token daily lot cap", async function () {
      const a = await deadA.getAddress();
      const u = await usdc.getAddress();
      await desk.connect(seller).sell([a], [1n], u);
      await desk.connect(seller).sell([a], [1n], u);
      await expect(desk.connect(seller).sell([a], [1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_DailyCapReached");
      await time.increase(DAY);
      await desk.connect(seller).sell([a], [1n], u);
    });

    it("refuses to sell when the float can't pay the price", async function () {
      await desk.connect(timelock).withdrawFloat(await usdc.getAddress(), other.address, await desk.floatBalance(await usdc.getAddress()));
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], ETH, { value: ETH_FIRST }))
        .to.be.revertedWithCustomError(desk, "ExitDesk_FloatTooLow");
    });

    it("screens sellers when a sanctions list is set", async function () {
      const S = await ethers.getContractFactory("MockSanctionsList");
      const list = await S.deploy();
      await desk.connect(timelock).setSanctionsList(await list.getAddress());
      await list.setSanctioned(seller.address, true);
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ExitDesk_SellerSanctioned");
    });

    it("pauses on the emergency role and only the timelock unpauses", async function () {
      await desk.connect(guardian).pause();
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "EnforcedPause");
      await expect(desk.connect(guardian).unpause()).to.be.reverted;
      await desk.connect(timelock).unpause();
    });

    it("refuses to buy its own price or fee assets even if the registry allowed them", async function () {
      // Registry forbids USDC already; this checks the desk's own guard with a fresh registry entry.
      await desk.connect(timelock).configureFeeAsset(await deadC.getAddress(), true, 1n, 1n, 10n);
      await registry.connect(timelock).listToken(await deadC.getAddress(), EVIDENCE);
      await expect(desk.connect(seller).sell([await deadC.getAddress()], [1n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ExitDesk_ForbiddenAsset");
    });
  });

  describe("ExitDesk limits on governance", function () {
    it("keeps fees, price and split under their hard caps", async function () {
      const u = await usdc.getAddress();
      await expect(desk.connect(timelock).configureFeeAsset(u, true, USDC_CAP + 1n, 0, 0))
        .to.be.revertedWithCustomError(desk, "ExitDesk_AboveHardCap");
      await expect(desk.connect(timelock).configureFeeAsset(u, true, 1n, 1n, USDC_CAP + 1n))
        .to.be.revertedWithCustomError(desk, "ExitDesk_FeeCapLocked");
      await desk.connect(timelock).configureFeeAsset(u, true, 1n, 1n, 5n); // lowering is fine
      expect((await desk.feeConfig(u)).maxFee).to.equal(5n);
      await expect(desk.connect(timelock).setPricePerLot(MAX_PRICE + 1n))
        .to.be.revertedWithCustomError(desk, "ExitDesk_AboveHardCap");
      await expect(desk.connect(timelock).setFeeSplit(3001, 0)).to.be.revertedWithCustomError(desk, "ExitDesk_BadSplit");
      await expect(desk.connect(timelock).setFeeSplit(0, 3001)).to.be.revertedWithCustomError(desk, "ExitDesk_BadSplit");
      await expect(desk.connect(timelock).setLimits(51, 1)).to.be.revertedWithCustomError(desk, "ExitDesk_TooManyItems");
      await expect(desk.connect(other).setPricePerLot(0)).to.be.reverted;
    });

    it("gives the deployer no role on any desk contract", async function () {
      for (const c of [registry, vault, feeRewards, desk]) {
        expect(await c.hasRole(await c.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(false);
        expect(await c.hasRole(await c.TIMELOCK_ROLE(), deployer.address)).to.equal(false);
      }
    });

    it("gives no desk contract any minting power", async function () {
      const MINTER_ROLE = await resurge.MINTER_ROLE();
      const roles = [
        await rewardDistributor.DEFAULT_ADMIN_ROLE(),
        await rewardDistributor.TIMELOCK_ROLE(),
        await rewardDistributor.RELAY_MINTER_ROLE(),
        await rewardDistributor.SP1_VERIFIER_ROLE(),
        await rewardDistributor.DORMANCY_ORACLE_ROLE(),
        await rewardDistributor.ORACLE_MANAGER_ROLE(),
      ];
      for (const c of [registry, vault, feeRewards, desk]) {
        const addr = await c.getAddress();
        expect(await resurge.hasRole(MINTER_ROLE, addr)).to.equal(false);
        for (const r of roles) expect(await rewardDistributor.hasRole(r, addr)).to.equal(false);
        expect(await rewardDistributor.authorizedStakingPools(addr)).to.equal(false);
      }
      const supplyBefore = await resurge.totalSupply();
      await desk.connect(seller).sell([await deadA.getAddress()], [1n], await usdc.getAddress());
      expect(await resurge.totalSupply()).to.equal(supplyBefore);
    });
  });

  describe("Fees out", function () {
    it("pays the treasury and forwards the stakers' share", async function () {
      const u = await usdc.getAddress();
      await desk.connect(seller).sell([await deadA.getAddress()], [1n], u);
      const staker = await desk.stakerOwed(u);
      const treas = await desk.treasuryOwed(u);
      await desk.connect(other).payTreasury(u);
      expect(await usdc.balanceOf(treasury.address)).to.equal(treas);
      await desk.connect(other).forwardStakerFees(u);
      expect(await desk.stakerOwed(u)).to.equal(0);
      expect(await feeRewards.periodFees(0, u)).to.equal(staker);
      expect(await usdc.allowance(await desk.getAddress(), await feeRewards.getAddress())).to.equal(0);
    });
  });

  describe("DeskVault", function () {
    it("burns only through the timelock, with evidence", async function () {
      const a = await deadA.getAddress();
      await desk.connect(seller).sell([a], [1000n], await usdc.getAddress());
      await expect(vault.connect(other).burn(a, 10n, EVIDENCE)).to.be.reverted;
      await expect(vault.connect(timelock).burn(a, 10n, ethers.ZeroHash))
        .to.be.revertedWithCustomError(vault, "DeskVault_MissingEvidence");
      await expect(vault.connect(timelock).burn(a, 400n, EVIDENCE)).to.emit(vault, "Burned");
      expect(await vault.holdings(a)).to.equal(600n);
      expect(await deadA.balanceOf("0x000000000000000000000000000000000000dEaD")).to.equal(400n);
    });

    it("does not accept ETH", async function () {
      await expect(other.sendTransaction({ to: await vault.getAddress(), value: 1n })).to.be.reverted;
    });
  });

  describe("FeeRewardDistributor", function () {
    async function sellAndForward(feeAsset, value) {
      const opts = value ? { value } : {};
      await desk.connect(seller).sell([await deadA.getAddress()], [1n], feeAsset, opts);
      await desk.forwardStakerFees(feeAsset);
    }

    it("splits a period's fees by own stake (not delegated votes), in both assets", async function () {
      const u = await usdc.getAddress();
      await sellAndForward(u);
      await sellAndForward(ETH, ETH_FIRST);
      const usdcFees = await feeRewards.periodFees(0, u);
      const ethFees = await feeRewards.periodFees(0, ETH);
      await expect(feeRewards.finalizePeriod()).to.be.revertedWithCustomError(feeRewards, "FeeRewards_PeriodNotOver");
      await time.increase(WEEK);
      await feeRewards.finalizePeriod();

      // staker2 delegated its votes to staker1, but fee shares follow each wallet's own stake: 3:1.
      expect(await feeRewards.claimable(0, staker1.address, u)).to.equal((usdcFees * 3n) / 4n);
      expect(await feeRewards.claimable(0, staker2.address, u)).to.equal(usdcFees / 4n);

      const before = await usdc.balanceOf(staker2.address);
      await expect(feeRewards.connect(staker2).claim([0])).to.changeEtherBalance(staker2, ethFees / 4n);
      expect(await usdc.balanceOf(staker2.address)).to.equal(before + usdcFees / 4n);
      await expect(feeRewards.connect(staker2).claim([0]))
        .to.be.revertedWithCustomError(feeRewards, "FeeRewards_AlreadyClaimed");
      await feeRewards.connect(staker1).claim([0]);
      expect(await feeRewards.periodClaimed(0, u)).to.be.lte(usdcFees);
    });

    it("pays nothing for stake added during the period or removed before its end", async function () {
      const u = await usdc.getAddress();
      await pool.connect(staker3).stake(ethers.parseEther("100000"), staker3.address); // joins late
      await sellAndForward(u);
      await pool.connect(staker2).unstake(ethers.parseEther("1000")); // leaves early
      await time.increase(WEEK);
      await feeRewards.finalizePeriod();
      expect(await feeRewards.claimable(0, staker3.address, u)).to.equal(0);
      expect(await feeRewards.claimable(0, staker2.address, u)).to.equal(0);
      const fees = await feeRewards.periodFees(0, u);
      expect(await feeRewards.claimable(0, staker1.address, u)).to.equal((fees * 3n) / 4n);
    });

    it("can't be claimed before the period is finalized", async function () {
      await expect(feeRewards.connect(staker1).claim([0]))
        .to.be.revertedWithCustomError(feeRewards, "FeeRewards_PeriodNotFinalized");
    });

    it("rolls fees forward when nobody was staked at the start", async function () {
      await pool.connect(staker1).unstake(ethers.parseEther("3000"));
      await pool.connect(staker2).unstake(ethers.parseEther("1000"));
      await time.increase(WEEK);
      await feeRewards.finalizePeriod(); // period 0 had stake at start, now closed
      const u = await usdc.getAddress();
      await sellAndForward(u); // lands in period 1, which started with zero stake
      const fees = await feeRewards.periodFees(1, u);
      await time.increase(WEEK);
      await expect(feeRewards.finalizePeriod()).to.emit(feeRewards, "RolledOver").withArgs(1, 2, u, fees);
      expect(await feeRewards.periodFees(2, u)).to.equal(fees);
    });

    it("sweeps what nobody claimed after the claim window", async function () {
      const u = await usdc.getAddress();
      await sellAndForward(u);
      await time.increase(WEEK);
      await feeRewards.finalizePeriod();
      await feeRewards.connect(staker1).claim([0]);
      await expect(feeRewards.sweepExpired(0)).to.be.revertedWithCustomError(feeRewards, "FeeRewards_PeriodNotExpired");
      for (let i = 0; i < 26; i++) {
        await time.increase(WEEK);
        await feeRewards.finalizePeriod();
      }
      const left = (await feeRewards.periodFees(0, u)) - (await feeRewards.periodClaimed(0, u));
      const cur = await feeRewards.currentPeriod();
      await feeRewards.sweepExpired(0);
      expect(await feeRewards.periodFees(cur, u)).to.equal(left);
      await expect(feeRewards.connect(staker2).claim([0]))
        .to.be.revertedWithCustomError(feeRewards, "FeeRewards_PeriodExpired");
    });

    it("accepts only reward assets, with matching ETH value", async function () {
      await expect(feeRewards.depositFees(await deadA.getAddress(), 1n))
        .to.be.revertedWithCustomError(feeRewards, "FeeRewards_AssetNotAccepted");
      await expect(feeRewards.depositFees(ETH, 2n, { value: 1n }))
        .to.be.revertedWithCustomError(feeRewards, "FeeRewards_WrongEthValue");
    });
  });

  describe("ResurgeStakingPool stake history", function () {
    it("tracks each wallet's own stake, separate from delegated votes", async function () {
      const blk = await ethers.provider.getBlockNumber();
      await time.increase(1);
      await ethers.provider.send("evm_mine", []);
      expect(await pool.getPastUserStake(staker2.address, blk)).to.equal(ethers.parseEther("1000"));
      expect(await pool.getPastStakedVotes(staker2.address, blk)).to.equal(0);
      expect(await pool.getPastStakedVotes(staker1.address, blk)).to.equal(ethers.parseEther("4000"));
    });

    it("syncStakeCheckpoint records the current balance", async function () {
      await pool.syncStakeCheckpoint(staker1.address);
      const blk = await ethers.provider.getBlockNumber();
      await ethers.provider.send("evm_mine", []);
      expect(await pool.getPastUserStake(staker1.address, blk)).to.equal(ethers.parseEther("3000"));
      expect(await pool.getPastTotalStakedSupply(blk)).to.equal(ethers.parseEther("4000"));
    });
  });
});
