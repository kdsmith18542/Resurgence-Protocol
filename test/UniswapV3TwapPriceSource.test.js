const { expect } = require("chai");
const { ethers } = require("hardhat");

// UniswapV3TwapPriceSource: the buyback's manipulation-resistant price, from Uniswap v3
// time-weighted averages of the same pools UniswapV3SwapAdapter trades through.
// Spec: docs/superpowers/specs/2026-12-14-exit-desk-price-source-design.md

describe("TWAP maths (copied from Uniswap v4-core)", function () {
  let math;

  before(async function () {
    math = await (await ethers.getContractFactory("MockTwapMath")).deploy();
  });

  it("matches Uniswap's sqrt price at tick 0 and at both ends of the range", async function () {
    expect(await math.getSqrtPriceAtTick(0)).to.equal(2n ** 96n);
    expect(await math.getSqrtPriceAtTick(-887272)).to.equal(4295128739n);
    expect(await math.getSqrtPriceAtTick(887272)).to.equal(1461446703485210103287273052203988822378723970342n);
  });

  it("refuses ticks outside the range", async function () {
    await expect(math.getSqrtPriceAtTick(887273)).to.be.revertedWithCustomError(math, "TickMath_InvalidTick");
    await expect(math.getSqrtPriceAtTick(-887273)).to.be.revertedWithCustomError(math, "TickMath_InvalidTick");
  });

  it("multiplies and divides past 256 bits without losing precision", async function () {
    expect(await math.mulDiv(2n ** 200n, 2n ** 100n, 2n ** 150n)).to.equal(2n ** 150n);
    expect(await math.mulDiv(7n, 9n, 2n)).to.equal(31n);
  });
});

describe("UniswapV3TwapPriceSource", function () {
  const ETH = ethers.ZeroAddress;
  const W = 1800; // 30-minute window
  const Q128 = 2n ** 128n;
  const LIQ = 10n ** 18n; // healthy liquidity
  const FLOOR = 10n ** 15n; // deploy-time floor for both pools
  const E = (n) => ethers.parseEther(String(n));

  let usdc, weth, resurge, router, factory, adapter, poolUW, poolWR, Source;

  // Writes observations so the pool's 30-minute mean tick is `tick` and its harmonic-mean
  // liquidity is `liq`. `delta` overrides the tick-cumulative difference when set.
  async function setTwap(pool, tick, liq = LIQ, { history = W, delta } = {}) {
    const base = 1_000_000n;
    const d = delta !== undefined ? BigInt(delta) : BigInt(tick) * BigInt(W);
    const spl = liq === 0n ? 0n : (BigInt(W) * Q128) / liq;
    await pool.setObservations(base, base + d, 7n, 7n + spl, history);
  }

  // Independent float model of Uniswap's price: token1 per token0 = 1.0001^tick.
  async function hopOut(pool, tokenIn, amount, tick) {
    const p = Math.pow(1.0001, tick);
    const in0 = (await pool.token0()).toLowerCase() === tokenIn.toLowerCase();
    return Number(amount) * (in0 ? p : 1 / p);
  }

  function near(actual, expected, rel = 1e-9) {
    const a = Number(actual);
    expect(Math.abs(a - expected) / expected, `${a} vs ${expected}`).to.be.lessThan(rel);
  }

  async function deploySource(overrides = {}) {
    const o = {
      adapter: await adapter.getAddress(),
      assets: [await usdc.getAddress(), ETH],
      window: W,
      pools: [await poolUW.getAddress(), await poolWR.getAddress()],
      floors: [FLOOR, FLOOR],
      ...overrides,
    };
    return Source.deploy(o.adapter, o.assets, o.window, o.pools, o.floors);
  }

  beforeEach(async function () {
    // WETH gets the lowest address, so the USDC route's first hop runs token1 -> token0 and the
    // WETH -> RESURGE hop runs token0 -> token1: both token orders are exercised.
    const ERC20Mock = await ethers.getContractFactory("ERC20Mock");
    const toks = [];
    for (const s of ["A", "B", "C"]) toks.push(await ERC20Mock.deploy(s, s, 0));
    const addrs = await Promise.all(toks.map((t) => t.getAddress()));
    const order = [0, 1, 2].sort((a, b) => (BigInt(addrs[a]) < BigInt(addrs[b]) ? -1 : 1));
    [weth, usdc, resurge] = order.map((i) => toks[i]);

    const Router = await ethers.getContractFactory("MockSwapRouter02");
    router = await Router.deploy(await resurge.getAddress());
    factory = await (await ethers.getContractFactory("MockUniswapV3Factory")).deploy();
    await router.setFactory(await factory.getAddress());

    const Pool = await ethers.getContractFactory("MockUniswapV3Pool");
    poolUW = await Pool.deploy(await usdc.getAddress(), await weth.getAddress());
    poolWR = await Pool.deploy(await weth.getAddress(), await resurge.getAddress());
    await factory.setPool(await usdc.getAddress(), await weth.getAddress(), 500, await poolUW.getAddress());
    await factory.setPool(await weth.getAddress(), await resurge.getAddress(), 3000, await poolWR.getAddress());

    const [u, w, r] = await Promise.all([usdc, weth, resurge].map((t) => t.getAddress()));
    const usdcPath = ethers.solidityPacked(["address", "uint24", "address", "uint24", "address"], [u, 500, w, 3000, r]);
    const ethPath = ethers.solidityPacked(["address", "uint24", "address"], [w, 3000, r]);
    adapter = await (await ethers.getContractFactory("UniswapV3SwapAdapter")).deploy(
      await router.getAddress(), w, r, [u, ETH], [usdcPath, ethPath]
    );

    Source = await ethers.getContractFactory("UniswapV3TwapPriceSource");
    await setTwap(poolUW, 0);
    await setTwap(poolWR, 0);
  });

  describe("quoting", function () {
    let source;
    beforeEach(async function () {
      source = await deploySource();
    });

    it("reads the adapter's routes through the factory", async function () {
      expect(await source.twapWindow()).to.equal(W);
      expect(await source.factory()).to.equal(await factory.getAddress());
      expect(await source.routeLength(await usdc.getAddress())).to.equal(2);
      expect(await source.routeLength(ETH)).to.equal(1);
      const hop0 = await source.routeHop(await usdc.getAddress(), 0);
      expect(hop0.pool).to.equal(await poolUW.getAddress());
      expect(hop0.tokenIn).to.equal(await usdc.getAddress());
      expect(hop0.tokenOut).to.equal(await weth.getAddress());
      const ethHop = await source.routeHop(ETH, 0);
      expect(ethHop.pool).to.equal(await poolWR.getAddress());
      expect(ethHop.tokenIn).to.equal(await weth.getAddress());
      expect(await source.minLiquidity(await poolWR.getAddress())).to.equal(FLOOR);
    });

    it("quotes exactly 1:1 at tick 0", async function () {
      expect(await source.quoteResurgeOut(ETH, E(1))).to.equal(E(1));
      expect(await source.quoteResurgeOut(await usdc.getAddress(), E(3))).to.equal(E(3));
    });

    it("prices both token orders", async function () {
      // ETH route: WETH is token0, so RESURGE out = in * 1.0001^tick.
      await setTwap(poolWR, 6931);
      near(await source.quoteResurgeOut(ETH, E(1)), await hopOut(poolWR, await weth.getAddress(), E(1), 6931));
      expect(Number(await source.quoteResurgeOut(ETH, E(1))) / 1e18).to.be.closeTo(2, 0.001);
      // USDC route, first hop: USDC is token1, so WETH out = in / 1.0001^tick.
      await setTwap(poolWR, 0);
      await setTwap(poolUW, 6931);
      near(
        await source.quoteResurgeOut(await usdc.getAddress(), E(1)),
        await hopOut(poolUW, await usdc.getAddress(), E(1), 6931)
      );
      expect(Number(await source.quoteResurgeOut(await usdc.getAddress(), E(1))) / 1e18).to.be.closeTo(0.5, 0.001);
    });

    it("chains the two-hop USDC route", async function () {
      await setTwap(poolUW, -201000); // USDC (6 decimals) per WETH-ish magnitude
      await setTwap(poolWR, 52000);
      const amount = 50_000_000n; // 50 USDC
      const mid = await hopOut(poolUW, await usdc.getAddress(), amount, -201000);
      const expected = await hopOut(poolWR, await weth.getAddress(), BigInt(Math.floor(mid)), 52000);
      near(await source.quoteResurgeOut(await usdc.getAddress(), amount), expected, 1e-6);
    });

    it("rounds a negative mean tick down", async function () {
      await setTwap(poolWR, 0, LIQ, { delta: -(W * 10) - 1 });
      near(await source.quoteResurgeOut(ETH, E(1)), await hopOut(poolWR, await weth.getAddress(), E(1), -11));
    });

    it("refuses a mean tick outside Uniswap's range instead of truncating it", async function () {
      await setTwap(poolWR, 0, LIQ, { delta: 887273 * W });
      await expect(source.quoteResurgeOut(ETH, E(1)))
        .to.be.revertedWithCustomError(source, "PriceSource_BadTick")
        .withArgs(await poolWR.getAddress());
    });

    it("refuses a pool without 30 minutes of history", async function () {
      await setTwap(poolWR, 0, LIQ, { history: W - 1 });
      await expect(source.quoteResurgeOut(ETH, E(1)))
        .to.be.revertedWithCustomError(source, "PriceSource_NotEnoughHistory")
        .withArgs(await poolWR.getAddress());
    });

    it("refuses low liquidity over the window", async function () {
      const low = FLOOR - 1n;
      await setTwap(poolUW, 0, low);
      const have = (BigInt(W) * Q128) / ((BigInt(W) * Q128) / low);
      await expect(source.quoteResurgeOut(await usdc.getAddress(), E(1)))
        .to.be.revertedWithCustomError(source, "PriceSource_LowLiquidity")
        .withArgs(await poolUW.getAddress(), have, FLOOR);
      // No liquidity recorded at all.
      await setTwap(poolUW, 0, 0n);
      await expect(source.quoteResurgeOut(await usdc.getAddress(), E(1)))
        .to.be.revertedWithCustomError(source, "PriceSource_LowLiquidity")
        .withArgs(await poolUW.getAddress(), 0, FLOOR);
    });

    it("checks the shared pool's floor on both routes", async function () {
      await setTwap(poolWR, 0, FLOOR / 2n);
      for (const asset of [ETH, await usdc.getAddress()]) {
        await expect(source.quoteResurgeOut(asset, E(1))).to.be.revertedWithCustomError(source, "PriceSource_LowLiquidity");
      }
    });

    it("refuses unknown assets, zero and oversized amounts, and zero quotes", async function () {
      await expect(source.quoteResurgeOut(await weth.getAddress(), E(1)))
        .to.be.revertedWithCustomError(source, "PriceSource_UnknownAsset")
        .withArgs(await weth.getAddress());
      await expect(source.quoteResurgeOut(ETH, 0)).to.be.revertedWithCustomError(source, "PriceSource_ZeroAmount");
      await expect(source.quoteResurgeOut(ETH, 2n ** 128n)).to.be.revertedWithCustomError(
        source,
        "PriceSource_AmountTooLarge"
      );
      await setTwap(poolWR, -100000);
      await expect(source.quoteResurgeOut(ETH, 1)).to.be.revertedWithCustomError(source, "PriceSource_ZeroQuote");
    });

    it("refuses an intermediate amount above uint128", async function () {
      // First hop multiplies by ~1.0001^800000; the WETH amount into hop two no longer fits.
      await setTwap(poolUW, -800000);
      await expect(source.quoteResurgeOut(await usdc.getAddress(), 2n ** 100n)).to.be.revertedWithCustomError(
        source,
        "PriceSource_AmountTooLarge"
      );
    });

    it("has no owner and no setters", async function () {
      const writes = source.interface.fragments.filter(
        (f) => f.type === "function" && !["view", "pure"].includes(f.stateMutability)
      );
      expect(writes.map((f) => f.name)).to.deep.equal([]);
    });
  });

  describe("deployment checks", function () {
    it("refuses a window outside 30 minutes to 24 hours", async function () {
      for (const w of [W - 1, 86401]) {
        await expect(deploySource({ window: w })).to.be.revertedWithCustomError(Source, "PriceSource_BadWindow").withArgs(w);
      }
      await deploySource({ window: 86400 });
    });

    it("refuses a missing adapter, empty or mismatched lists", async function () {
      await expect(deploySource({ adapter: ETH })).to.be.revertedWithCustomError(Source, "PriceSource_ZeroAddress");
      await expect(deploySource({ assets: [] })).to.be.revertedWithCustomError(Source, "PriceSource_BadLength");
      await expect(deploySource({ floors: [FLOOR] })).to.be.revertedWithCustomError(Source, "PriceSource_BadLength");
    });

    it("refuses assets the adapter has no route for, and duplicates", async function () {
      await expect(deploySource({ assets: [await weth.getAddress()] }))
        .to.be.revertedWithCustomError(Source, "PriceSource_NoRoute")
        .withArgs(await weth.getAddress());
      await expect(deploySource({ assets: [ETH, ETH] }))
        .to.be.revertedWithCustomError(Source, "PriceSource_DuplicateAsset")
        .withArgs(ETH);
    });

    it("refuses a route hop with no factory pool", async function () {
      await factory.setPool(await weth.getAddress(), await resurge.getAddress(), 3000, ETH);
      await expect(deploySource())
        .to.be.revertedWithCustomError(Source, "PriceSource_PoolMissing")
        .withArgs(await weth.getAddress(), await resurge.getAddress(), 3000);
    });

    it("needs exactly one non-zero floor for every route pool", async function () {
      const [uw, wr] = [await poolUW.getAddress(), await poolWR.getAddress()];
      await expect(deploySource({ pools: [uw], floors: [FLOOR] }))
        .to.be.revertedWithCustomError(Source, "PriceSource_MissingFloor")
        .withArgs(wr);
      const stray = await (await ethers.getContractFactory("MockUniswapV3Pool")).deploy(uw, wr);
      await expect(deploySource({ pools: [uw, wr, await stray.getAddress()], floors: [FLOOR, FLOOR, FLOOR] }))
        .to.be.revertedWithCustomError(Source, "PriceSource_UnusedFloor")
        .withArgs(await stray.getAddress());
      await expect(deploySource({ floors: [0, FLOOR] }))
        .to.be.revertedWithCustomError(Source, "PriceSource_ZeroFloor")
        .withArgs(uw);
      await expect(deploySource({ pools: [uw, uw, wr], floors: [FLOOR, FLOOR, FLOOR] }))
        .to.be.revertedWithCustomError(Source, "PriceSource_DuplicateFloor")
        .withArgs(uw);
    });
  });
});

describe("UniswapV3TwapPriceSource with BuybackBurner", function () {
  const { upgrades } = require("hardhat");
  const ETH = ethers.ZeroAddress;
  const W = 1800;
  const HOUR = 3600;
  const Q128 = 2n ** 128n;
  const E = (n) => ethers.parseEther(String(n));

  let timelock, guardian, treasury, keeper;
  let resurge, usdc, weth, router, factory, poolUW, poolWR, adapter, source, buyback;

  async function setTwap(pool, tick, liq, history = W) {
    await pool.setObservations(0, BigInt(tick) * BigInt(W), 0, (BigInt(W) * Q128) / liq, history);
  }

  beforeEach(async function () {
    [, timelock, guardian, treasury, keeper] = await ethers.getSigners();
    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    resurge = await upgrades.deployProxy(ResurgeToken, [timelock.address, E(1000000000)], { kind: "uups" });
    const ERC20Mock = await ethers.getContractFactory("ERC20Mock");
    usdc = await ERC20Mock.deploy("USD Coin (mock)", "USDC", 0);
    weth = await ERC20Mock.deploy("Wrapped Ether (mock)", "WETH", 0);
    const [u, w, r] = await Promise.all([usdc, weth, resurge].map((t) => t.getAddress()));

    router = await (await ethers.getContractFactory("MockSwapRouter02")).deploy(r);
    await resurge.connect(timelock).mint(await router.getAddress(), E(1000000)); // test setup only
    await router.setRate(u, E(1)); // the market fills at the fair price
    factory = await (await ethers.getContractFactory("MockUniswapV3Factory")).deploy();
    await router.setFactory(await factory.getAddress());

    const Pool = await ethers.getContractFactory("MockUniswapV3Pool");
    poolUW = await Pool.deploy(u, w);
    poolWR = await Pool.deploy(w, r);
    await factory.setPool(u, w, 500, await poolUW.getAddress());
    await factory.setPool(w, r, 3000, await poolWR.getAddress());
    await setTwap(poolUW, 0, 10n ** 18n);
    await setTwap(poolWR, 0, 10n ** 18n);

    const usdcPath = ethers.solidityPacked(["address", "uint24", "address", "uint24", "address"], [u, 500, w, 3000, r]);
    const ethPath = ethers.solidityPacked(["address", "uint24", "address"], [w, 3000, r]);
    adapter = await (await ethers.getContractFactory("UniswapV3SwapAdapter")).deploy(
      await router.getAddress(), w, r, [u, ETH], [usdcPath, ethPath]
    );
    source = await (await ethers.getContractFactory("UniswapV3TwapPriceSource")).deploy(
      await adapter.getAddress(), [u, ETH], W, [await poolUW.getAddress(), await poolWR.getAddress()], [1n, 1n]
    );

    buyback = await upgrades.deployProxy(
      await ethers.getContractFactory("BuybackBurner"),
      [timelock.address, guardian.address, r, treasury.address],
      { kind: "uups" }
    );
    await usdc.mint(await buyback.getAddress(), E(120));
    await buyback.connect(timelock).configureAsset(u, true, E(50), HOUR, 100, 0);
    await buyback.connect(timelock).setSwapAdapter(await adapter.getAddress());
    await buyback.connect(timelock).setPriceSource(await source.getAddress());
  });

  it("sets the buy's minimum from the TWAP quote less the allowed slippage, then buys and burns", async function () {
    const u = await usdc.getAddress();
    const quote = await source.quoteResurgeOut(u, E(50));
    expect(quote).to.equal(E(50));
    const [amountIn, minOut] = await buyback.previewBuy(u);
    expect(amountIn).to.equal(E(50));
    expect(minOut).to.equal((quote * 9900n) / 10000n);

    const supplyBefore = await resurge.totalSupply();
    await expect(buyback.connect(keeper).buyAndBurn(u))
      .to.emit(buyback, "BoughtAndBurned")
      .withArgs(keeper.address, u, E(50), minOut, E(50), E(50));
    expect(await resurge.totalSupply()).to.equal(supplyBefore - E(50));
  });

  it("stops buys while a route pool lacks history, and resumes once it has it", async function () {
    const u = await usdc.getAddress();
    await setTwap(poolWR, 0, 10n ** 18n, W - 1);
    await expect(buyback.previewBuy(u)).to.be.revertedWithCustomError(source, "PriceSource_NotEnoughHistory");
    await expect(buyback.connect(keeper).buyAndBurn(u)).to.be.revertedWithCustomError(
      source,
      "PriceSource_NotEnoughHistory"
    );
    await setTwap(poolWR, 0, 10n ** 18n);
    await buyback.connect(keeper).buyAndBurn(u);
  });

  it("refuses a fill worse than the TWAP allows (a moved market)", async function () {
    const u = await usdc.getAddress();
    await router.setRate(u, E(0.98)); // 2% worse than the TWAP, slippage allowed is 1%
    await expect(buyback.connect(keeper).buyAndBurn(u)).to.be.revertedWith("Too little received");
  });
});
