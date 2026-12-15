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
