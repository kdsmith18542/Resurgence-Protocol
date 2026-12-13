const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

// BuybackBurner and UniswapV3SwapAdapter: the buy-and-burn half of exit desk fees.
// A mock SwapRouter02 stands in for Uniswap and a mock price source for the TWAP source,
// which will be written once a RESURGE market exists. Numbers are test placeholders.
describe("Buyback and burn", function () {
  const ETH = ethers.ZeroAddress;
  const HOUR = 60 * 60;
  const E = (n) => ethers.parseEther(String(n));

  let deployer, timelock, guardian, treasury, keeper, other;
  let resurge, rewardDistributor, usdc, weth, router, adapter, priceSource, buyback;
  let usdcPath, ethPath;

  beforeEach(async function () {
    [deployer, timelock, guardian, treasury, keeper, other] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    resurge = await upgrades.deployProxy(ResurgeToken, [timelock.address, E(1000000000)], { kind: "uups" });
    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    rewardDistributor = await upgrades.deployProxy(
      RewardDistributor,
      [await resurge.getAddress(), E(500000000), timelock.address],
      { kind: "uups" }
    );

    const ERC20Mock = await ethers.getContractFactory("ERC20Mock");
    usdc = await ERC20Mock.deploy("USD Coin (mock)", "USDC", 0);
    weth = await ERC20Mock.deploy("Wrapped Ether (mock)", "WETH", 0);

    const Router = await ethers.getContractFactory("MockSwapRouter02");
    router = await Router.deploy(await resurge.getAddress());
    // Test setup only: give the mock market RESURGE to sell.
    await resurge.connect(timelock).mint(await router.getAddress(), E(10000000));

    const r = await resurge.getAddress();
    usdcPath = ethers.solidityPacked(
      ["address", "uint24", "address", "uint24", "address"],
      [await usdc.getAddress(), 500, await weth.getAddress(), 3000, r]
    );
    ethPath = ethers.solidityPacked(["address", "uint24", "address"], [await weth.getAddress(), 3000, r]);
    const Adapter = await ethers.getContractFactory("UniswapV3SwapAdapter");
    adapter = await Adapter.deploy(
      await router.getAddress(),
      await weth.getAddress(),
      r,
      [await usdc.getAddress(), ETH],
      [usdcPath, ethPath]
    );

    const Source = await ethers.getContractFactory("MockBuybackPriceSource");
    priceSource = await Source.deploy();

    const Buyback = await ethers.getContractFactory("BuybackBurner");
    buyback = await upgrades.deployProxy(Buyback, [timelock.address, guardian.address, r, treasury.address], {
      kind: "uups",
    });

    // Fees waiting to be spent.
    await usdc.mint(await buyback.getAddress(), E(120));
    await other.sendTransaction({ to: await buyback.getAddress(), value: E(1) });
  });

  // Fair price 10 RESURGE per USDC; the market fills 0.5% worse (pool fees). Slippage allowed: 1%.
  async function turnOn() {
    const u = await usdc.getAddress();
    await priceSource.setRate(u, E(10));
    await priceSource.setRate(ETH, E(20000));
    await router.setRate(u, E(9.95));
    await router.setRate(await weth.getAddress(), E(19900));
    await buyback.connect(timelock).configureAsset(u, true, E(50), HOUR, 100, 0);
    await buyback.connect(timelock).configureAsset(ETH, true, E(0.4), HOUR, 100, 0);
    await buyback.connect(timelock).setSwapAdapter(await adapter.getAddress());
    await buyback.connect(timelock).setPriceSource(await priceSource.getAddress());
  }

  describe("before a market exists", function () {
    it("keeps the fees and buys nothing until the timelock approves a route and a price source", async function () {
      const u = await usdc.getAddress();
      await expect(buyback.connect(keeper).buyAndBurn(u)).to.be.revertedWithCustomError(buyback, "Buyback_NotReady");
      await expect(buyback.previewBuy(ETH)).to.be.revertedWithCustomError(buyback, "Buyback_NotReady");
      expect(await buyback.pending(u)).to.equal(E(120));
      expect(await buyback.pending(ETH)).to.equal(E(1));
    });

    it("still refuses an asset the timelock hasn't enabled", async function () {
      await buyback.connect(timelock).setSwapAdapter(await adapter.getAddress());
      await buyback.connect(timelock).setPriceSource(await priceSource.getAddress());
      await expect(buyback.buyAndBurn(await usdc.getAddress()))
        .to.be.revertedWithCustomError(buyback, "Buyback_AssetNotEnabled");
    });
  });

  describe("buying and burning", function () {
    beforeEach(turnOn);

    it("spends at most the per-buy cap of USDC, burns all it bought, and waits for the interval", async function () {
      const u = await usdc.getAddress();
      const supplyBefore = await resurge.totalSupply();
      const [amountIn, minOut] = await buyback.previewBuy(u);
      expect(amountIn).to.equal(E(50));
      expect(minOut).to.equal(E(495)); // 500 fair value minus 1%

      await expect(buyback.connect(keeper).buyAndBurn(u))
        .to.emit(buyback, "BoughtAndBurned")
        .withArgs(keeper.address, u, E(50), E(495), E(497.5), E(497.5));

      expect(await resurge.totalSupply()).to.equal(supplyBefore - E(497.5));
      expect(await resurge.balanceOf(await buyback.getAddress())).to.equal(0);
      expect(await buyback.pending(u)).to.equal(E(70));
      expect(await buyback.totalBurned()).to.equal(E(497.5));
      expect(await router.lastPath()).to.equal(usdcPath);
      expect(await usdc.allowance(await buyback.getAddress(), await adapter.getAddress())).to.equal(0);
      expect(await usdc.balanceOf(await adapter.getAddress())).to.equal(0);

      await expect(buyback.buyAndBurn(u)).to.be.revertedWithCustomError(buyback, "Buyback_TooSoon");
      await time.increase(HOUR);
      await buyback.buyAndBurn(u);
      await time.increase(HOUR);
      await buyback.buyAndBurn(u); // last 20 USDC
      expect(await buyback.pending(u)).to.equal(0);
      await time.increase(HOUR);
      await expect(buyback.buyAndBurn(u)).to.be.revertedWithCustomError(buyback, "Buyback_NothingToBuy");
    });

    it("buys with ETH too", async function () {
      const supplyBefore = await resurge.totalSupply();
      await expect(buyback.buyAndBurn(ETH)).to.changeEtherBalance(buyback, -E(0.4));
      expect(await resurge.totalSupply()).to.equal(supplyBefore - E(7960)); // 0.4 * 19,900
      expect(await router.lastPath()).to.equal(ethPath);
    });

    it("refuses a fill worse than the allowed slippage (a sandwiched or moved market)", async function () {
      const u = await usdc.getAddress();
      await router.setRate(u, E(9.8)); // 2% below fair value
      await expect(buyback.buyAndBurn(u)).to.be.revertedWith("Too little received");
      expect(await buyback.pending(u)).to.equal(E(120));
    });

    it("checks what actually arrived, not what the adapter claims", async function () {
      const u = await usdc.getAddress();
      const Bad = await ethers.getContractFactory("MockBadSwapAdapter");
      const bad = await Bad.deploy(await resurge.getAddress());
      await resurge.connect(timelock).mint(await bad.getAddress(), E(1000000));
      await bad.setBehaviour(E(10), 5000, 0); // pays half
      await buyback.connect(timelock).setSwapAdapter(await bad.getAddress());
      await expect(buyback.buyAndBurn(u)).to.be.revertedWithCustomError(buyback, "Buyback_TooLittleOut");

      await bad.setBehaviour(E(10), 10000, 1n); // tries to take one unit more than allowed
      await expect(buyback.buyAndBurn(u)).to.be.reverted;
      expect(await buyback.pending(u)).to.equal(E(120));
    });

    it("never accepts less than the timelock's floor price", async function () {
      const u = await usdc.getAddress();
      // Floor of 11 RESURGE per USDC, above the price source's 10: the floor sets the minimum.
      await buyback.connect(timelock).configureAsset(u, true, E(50), HOUR, 100, E(11));
      const [, minOut] = await buyback.previewBuy(u);
      expect(minOut).to.equal(E(550));
      await expect(buyback.buyAndBurn(u)).to.be.revertedWith("Too little received");
    });

    it("burns RESURGE that anyone sends to it", async function () {
      await resurge.connect(timelock).mint(other.address, E(5));
      await resurge.connect(other).transfer(await buyback.getAddress(), E(5));
      const supplyBefore = await resurge.totalSupply();
      await expect(buyback.connect(keeper).burnHeld()).to.emit(buyback, "HeldResurgeBurned").withArgs(keeper.address, E(5));
      expect(await resurge.totalSupply()).to.equal(supplyBefore - E(5));
    });

    it("stops when paused; only the timelock unpauses", async function () {
      await buyback.connect(guardian).pause();
      await expect(buyback.buyAndBurn(await usdc.getAddress())).to.be.revertedWithCustomError(buyback, "EnforcedPause");
      await expect(buyback.connect(guardian).unpause()).to.be.reverted;
      await buyback.connect(timelock).unpause();
      await buyback.buyAndBurn(await usdc.getAddress());
    });

    it("stops all buys when the timelock removes the route or the price source", async function () {
      await buyback.connect(timelock).setPriceSource(ethers.ZeroAddress);
      await expect(buyback.buyAndBurn(ETH)).to.be.revertedWithCustomError(buyback, "Buyback_NotReady");
    });
  });

  describe("governance limits", function () {
    it("only the timelock sets limits, routes and price sources, within hard caps", async function () {
      const u = await usdc.getAddress();
      await expect(buyback.connect(other).configureAsset(u, true, E(1), HOUR, 100, 0)).to.be.reverted;
      await expect(buyback.connect(guardian).setSwapAdapter(other.address)).to.be.reverted;
      await expect(buyback.connect(other).setPriceSource(other.address)).to.be.reverted;
      await expect(buyback.connect(timelock).configureAsset(u, true, E(1), HOUR, 501, 0))
        .to.be.revertedWithCustomError(buyback, "Buyback_SlippageTooHigh");
      await expect(buyback.connect(timelock).configureAsset(await resurge.getAddress(), true, E(1), HOUR, 100, 0))
        .to.be.revertedWithCustomError(buyback, "Buyback_ForbiddenAsset");
    });

    it("returns waiting fees only to the treasury, only through the timelock, and never RESURGE", async function () {
      const u = await usdc.getAddress();
      await expect(buyback.connect(other).returnToTreasury(u, E(1))).to.be.reverted;
      await expect(buyback.connect(timelock).returnToTreasury(u, E(121)))
        .to.be.revertedWithCustomError(buyback, "Buyback_AmountTooHigh");
      await buyback.connect(timelock).returnToTreasury(u, E(20));
      expect(await usdc.balanceOf(treasury.address)).to.equal(E(20));
      await expect(buyback.connect(timelock).returnToTreasury(ETH, E(1))).to.changeEtherBalance(treasury, E(1));
      await expect(buyback.connect(timelock).returnToTreasury(await resurge.getAddress(), 0n))
        .to.be.revertedWithCustomError(buyback, "Buyback_ForbiddenAsset");
    });

    it("gives the deployer no role and the burner no minting power", async function () {
      expect(await buyback.hasRole(await buyback.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(false);
      expect(await buyback.hasRole(await buyback.TIMELOCK_ROLE(), deployer.address)).to.equal(false);
      const addr = await buyback.getAddress();
      expect(await resurge.hasRole(await resurge.MINTER_ROLE(), addr)).to.equal(false);
      for (const role of [
        await rewardDistributor.DEFAULT_ADMIN_ROLE(),
        await rewardDistributor.TIMELOCK_ROLE(),
        await rewardDistributor.RELAY_MINTER_ROLE(),
      ]) {
        expect(await rewardDistributor.hasRole(role, addr)).to.equal(false);
      }
    });
  });

  describe("UniswapV3SwapAdapter", function () {
    async function deployWith(assets, paths) {
      const Adapter = await ethers.getContractFactory("UniswapV3SwapAdapter");
      return Adapter.deploy(await router.getAddress(), await weth.getAddress(), await resurge.getAddress(), assets, paths);
    }

    it("only accepts routes that start at the asset and end at RESURGE", async function () {
      const u = await usdc.getAddress();
      const r = await resurge.getAddress();
      const Adapter = await ethers.getContractFactory("UniswapV3SwapAdapter");
      const wrongEnd = ethers.solidityPacked(["address", "uint24", "address"], [u, 500, await weth.getAddress()]);
      await expect(deployWith([u], [wrongEnd])).to.be.revertedWithCustomError(Adapter, "SwapAdapter_BadPath");
      const wrongStart = ethers.solidityPacked(["address", "uint24", "address"], [await weth.getAddress(), 500, r]);
      await expect(deployWith([u], [wrongStart])).to.be.revertedWithCustomError(Adapter, "SwapAdapter_BadPath");
      const truncated = ethers.dataSlice(usdcPath, 0, 60);
      await expect(deployWith([u], [truncated])).to.be.revertedWithCustomError(Adapter, "SwapAdapter_BadPath");
      await expect(deployWith([u, u], [usdcPath, usdcPath])).to.be.revertedWithCustomError(Adapter, "SwapAdapter_BadPath");
      await expect(deployWith([u], [])).to.be.revertedWithCustomError(Adapter, "SwapAdapter_BadLength");
      // ETH routes start at WETH.
      await deployWith([ETH], [ethPath]);
    });

    it("refuses assets it has no route for and wrong ETH amounts", async function () {
      await expect(adapter.swapExactIn(await weth.getAddress(), 1n, 0n, other.address))
        .to.be.revertedWithCustomError(adapter, "SwapAdapter_NoPath");
      await expect(adapter.swapExactIn(ETH, 2n, 0n, other.address, { value: 1n }))
        .to.be.revertedWithCustomError(adapter, "SwapAdapter_WrongEthValue");
    });
  });
});
