const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");

// Checks that the launch values in scripts/exitDesk/params.arbitrum.js are accepted by the
// contracts and behave as documented in docs/exit-desk-launch-values.md. Addresses that are
// deploy-time inputs are replaced by test signers here.
const params = require("../scripts/exitDesk/params.arbitrum.js");

describe("Exit desk launch values", function () {
  const ETH = ethers.ZeroAddress;
  const EVIDENCE = ethers.keccak256(ethers.toUtf8Bytes("listing evidence bundle"));

  let timelock, guardian, treasury, seller, staker, funder;
  let resurge, pool, usdc, dead, registry, vault, feeRewards, desk;

  beforeEach(async function () {
    [, timelock, guardian, treasury, seller, staker, funder] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    resurge = await upgrades.deployProxy(ResurgeToken, [timelock.address, ethers.parseEther("1000000000")], { kind: "uups" });
    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    const rewardDistributor = await upgrades.deployProxy(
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
    await resurge.connect(timelock).mint(staker.address, ethers.parseEther("1000"));
    await resurge.connect(staker).approve(await pool.getAddress(), ethers.MaxUint256);
    await pool.connect(staker).stake(ethers.parseEther("1000"), staker.address);

    const ERC20Mock = await ethers.getContractFactory("ERC20Mock");
    usdc = await ERC20Mock.deploy("USD Coin (mock)", "USDC", 0);
    dead = [];
    for (let i = 0; i < 3; i++) dead.push(await ERC20Mock.deploy(`Dead ${i}`, `DEAD${i}`, 0));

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
      [
        timelock.address,
        guardian.address,
        await pool.getAddress(),
        [ETH, await usdc.getAddress()],
        params.periodLength,
        params.claimWindowPeriods,
      ],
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
          pricePerLot: params.pricePerLot,
          maxPricePerLot: params.maxPricePerLot,
          treasuryBps: params.treasuryBps,
          floatBps: params.floatBps,
          maxItemsPerSale: params.maxItemsPerSale,
          maxLotsPerTokenPerDay: params.maxLotsPerTokenPerDay,
        },
      ],
      { kind: "uups" }
    );
    const u = params.fees.usdc;
    const e = params.fees.eth;
    await desk.connect(timelock).configureFeeAsset(await usdc.getAddress(), true, u.firstTokenFee, u.extraTokenFee, u.maxFee);
    await desk.connect(timelock).configureFeeAsset(ETH, true, e.firstTokenFee, e.extraTokenFee, e.maxFee);

    const deskAddr = await desk.getAddress();
    await usdc.mint(funder.address, params.initialFloat);
    await usdc.connect(funder).approve(deskAddr, ethers.MaxUint256);
    await desk.connect(funder).fundFloat(params.initialFloat);

    await usdc.mint(seller.address, 100_000_000n);
    await usdc.connect(seller).approve(deskAddr, ethers.MaxUint256);
    for (const t of dead) {
      await t.mint(seller.address, ethers.parseEther("1000"));
      await t.connect(seller).approve(deskAddr, ethers.MaxUint256);
      await registry.connect(timelock).listToken(await t.getAddress(), EVIDENCE);
    }
  });

  it("deploy inputs are required", function () {
    expect(() => params.requireInputs({ timelock: "0x1", guardian: undefined })).to.throw(/guardian/);
  });

  it("stores the launch values", async function () {
    expect(await desk.pricePerLot()).to.equal(params.pricePerLot);
    expect(await desk.maxPricePerLot()).to.equal(params.maxPricePerLot);
    expect(await desk.treasuryBps()).to.equal(params.treasuryBps);
    expect(await desk.floatBps()).to.equal(params.floatBps);
    expect(await desk.maxItemsPerSale()).to.equal(params.maxItemsPerSale);
    expect(await desk.maxLotsPerTokenPerDay()).to.equal(params.maxLotsPerTokenPerDay);
  });

  it("charges $3 for one token, $1 for each further one, $27 for a full sale", async function () {
    const usdcAddr = await usdc.getAddress();
    expect(await desk.quoteFee(usdcAddr, 1)).to.equal(3_000_000n);
    expect(await desk.quoteFee(usdcAddr, 3)).to.equal(5_000_000n);
    expect(await desk.quoteFee(usdcAddr, params.maxItemsPerSale)).to.equal(27_000_000n);
  });

  it("splits a sale's fee 70/20/10 and pays the seller one cent per token", async function () {
    const usdcAddr = await usdc.getAddress();
    const tokens = await Promise.all(dead.map((t) => t.getAddress()));
    const amounts = tokens.map(() => ethers.parseEther("10"));
    const before = await usdc.balanceOf(seller.address);

    await desk.connect(seller).sell(tokens, amounts, usdcAddr);

    // Seller paid a $5 fee and was paid 3 cents.
    expect(before - (await usdc.balanceOf(seller.address))).to.equal(5_000_000n - 30_000n);
    expect(await desk.stakerOwed(usdcAddr)).to.equal(3_500_000n);
    expect(await desk.treasuryOwed(usdcAddr)).to.equal(1_000_000n);
    expect(await desk.floatBalance(usdcAddr)).to.equal(params.initialFloat - 30_000n + 500_000n);
  });

  it("never lets governance raise a fee above its cap or the price above its cap", async function () {
    const usdcAddr = await usdc.getAddress();
    const u = params.fees.usdc;
    await expect(
      desk.connect(timelock).configureFeeAsset(usdcAddr, true, u.maxFee + 1n, u.extraTokenFee, 0)
    ).to.be.revertedWithCustomError(desk, "ExitDesk_AboveHardCap");
    await expect(
      desk.connect(timelock).configureFeeAsset(usdcAddr, true, u.firstTokenFee, u.extraTokenFee, u.maxFee + 1n)
    ).to.be.revertedWithCustomError(desk, "ExitDesk_FeeCapLocked");
    await expect(desk.connect(timelock).setPricePerLot(params.maxPricePerLot + 1n)).to.be.reverted;
  });
});
