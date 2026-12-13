const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");

// Checks that the launch values in scripts/exitDesk/params.arbitrum.js are accepted by the
// contracts and behave as documented in docs/exit-desk-launch-values.md. Addresses that are
// deploy-time inputs are replaced by test signers here.
const params = require("../scripts/exitDesk/params.arbitrum.js");

describe("Exit desk launch values", function () {
  const ETH = ethers.ZeroAddress;
  const EVIDENCE = ethers.keccak256(ethers.toUtf8Bytes("listing evidence bundle"));

  let timelock, guardian, treasury, seller, funder;
  let resurge, usdc, dead, registry, vault, buyback, desk;

  beforeEach(async function () {
    [, timelock, guardian, treasury, seller, funder] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    resurge = await upgrades.deployProxy(ResurgeToken, [timelock.address, ethers.parseEther("1000000000")], { kind: "uups" });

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
    const Buyback = await ethers.getContractFactory("BuybackBurner");
    buyback = await upgrades.deployProxy(
      Buyback,
      [timelock.address, guardian.address, await resurge.getAddress(), treasury.address],
      { kind: "uups" }
    );
    const b = params.buyback;
    for (const [asset, c] of [[await usdc.getAddress(), b.usdc], [ETH, b.eth]]) {
      await buyback
        .connect(timelock)
        .configureAsset(asset, true, c.maxAmountPerBuy, c.minInterval, c.maxSlippageBps, c.minResurgePerUnit);
    }
    const Desk = await ethers.getContractFactory("ExitDesk");
    desk = await upgrades.deployProxy(
      Desk,
      [
        {
          timelock: timelock.address,
          emergencyPauser: guardian.address,
          registry: await registry.getAddress(),
          vault: await vault.getAddress(),
          buyback: await buyback.getAddress(),
          treasury: treasury.address,
          priceToken: await usdc.getAddress(),
          pricePerLot: params.pricePerLot,
          maxPricePerLot: params.maxPricePerLot,
          burnBps: params.burnBps,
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
    expect(await desk.burnBps()).to.equal(5000n);
    expect(await desk.maxItemsPerSale()).to.equal(params.maxItemsPerSale);
    expect(await desk.maxLotsPerTokenPerDay()).to.equal(params.maxLotsPerTokenPerDay);
  });

  it("charges $3 for one token, $1 for each further one, $27 for a full sale", async function () {
    const usdcAddr = await usdc.getAddress();
    expect(await desk.quoteFee(usdcAddr, 1)).to.equal(3_000_000n);
    expect(await desk.quoteFee(usdcAddr, 3)).to.equal(5_000_000n);
    expect(await desk.quoteFee(usdcAddr, params.maxItemsPerSale)).to.equal(27_000_000n);
  });

  it("refills the float by the price paid, splits the rest of the fee half and half, and pays one cent per token", async function () {
    const usdcAddr = await usdc.getAddress();
    const tokens = await Promise.all(dead.map((t) => t.getAddress()));
    const amounts = tokens.map(() => ethers.parseEther("10"));
    const before = await usdc.balanceOf(seller.address);

    await desk.connect(seller).sell(tokens, amounts, usdcAddr);

    // Seller paid a $5 fee and was paid 3 cents.
    expect(before - (await usdc.balanceOf(seller.address))).to.equal(5_000_000n - 30_000n);
    // $5 fee: 3 cents go back into the float, $4.97 is split in half.
    expect(await desk.floatBalance(usdcAddr)).to.equal(params.initialFloat);
    expect(await desk.burnOwed(usdcAddr)).to.equal(2_485_000n);
    expect(await desk.treasuryOwed(usdcAddr)).to.equal(2_485_000n);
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

  it("splits an ETH fee half and half, since it can't refill the USDC float", async function () {
    const fee = params.fees.eth.firstTokenFee;
    await desk.connect(seller).sell([await dead[0].getAddress()], [1n], ETH, { value: fee });
    expect(await desk.burnOwed(ETH)).to.equal(fee / 2n);
    expect(await desk.treasuryOwed(ETH)).to.equal(fee - fee / 2n);
    expect(await desk.floatBalance(await usdc.getAddress())).to.equal(params.initialFloat - params.pricePerLot);
  });

  it("stores the buyback limits, which wait for a route and a price source before any buy", async function () {
    const usdcAddr = await usdc.getAddress();
    const c = await buyback.assetConfig(usdcAddr);
    expect(c.maxAmountPerBuy).to.equal(params.buyback.usdc.maxAmountPerBuy);
    expect(c.minInterval).to.equal(params.buyback.usdc.minInterval);
    expect(c.maxSlippageBps).to.equal(params.buyback.usdc.maxSlippageBps);
    await expect(buyback.buyAndBurn(usdcAddr)).to.be.revertedWithCustomError(buyback, "Buyback_NotReady");
  });
});
