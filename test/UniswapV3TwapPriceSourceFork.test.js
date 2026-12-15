const { expect } = require("chai");
const hre = require("hardhat");

/**
 * Fork test: the TWAP price source against a real Uniswap v3 pool on Arbitrum One.
 *
 * Skipped by default so CI stays offline. Run with:
 *   FORK_ARBITRUM=true npx hardhat test test/UniswapV3TwapPriceSourceFork.test.js
 *   FORK_RPC_URL=<url> to use a private endpoint instead of the public one.
 *
 * There is no RESURGE pool yet, so WETH stands in for RESURGE and the route is the real
 * USDC -> WETH 0.05% pool. This proves what the mocks cannot: that the source finds the pool
 * through the real SwapRouter02 -> factory, that the real pool's `observe` answers for a
 * 30-minute window, and that the maths agrees with the pool's own price.
 */
const ENABLED = process.env.FORK_ARBITRUM === "true";
const RPC = process.env.FORK_RPC_URL || process.env.ARBITRUM_RPC_URL || "https://arb1.arbitrum.io/rpc";

const SWAP_ROUTER02 = "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45";
const USDC = "0xaf88d065e77c8cC2239327C5EDb3A432268e5831"; // Circle native USDC
const WETH = "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1";

(ENABLED ? describe : describe.skip)("TWAP price source on an Arbitrum One fork", function () {
  this.timeout(300_000);
  const { ethers } = hre;

  before(async function () {
    await hre.network.provider.request({ method: "hardhat_reset", params: [{ forking: { jsonRpcUrl: RPC } }] });
    expect(await ethers.provider.getCode(USDC), "the fork did not load Arbitrum One state").to.not.equal("0x");
  });

  after(async function () {
    await hre.network.provider.request({ method: "hardhat_reset", params: [] });
  });

  it("quotes the real USDC/WETH pool within 2% of its current price", async function () {
    const path = ethers.solidityPacked(["address", "uint24", "address"], [USDC, 500, WETH]);
    const Adapter = await ethers.getContractFactory("UniswapV3SwapAdapter");
    // RESURGE stand-in: WETH. Only the USDC route is configured.
    const adapter = await Adapter.deploy(SWAP_ROUTER02, WETH, WETH, [USDC], [path]);

    const router = await ethers.getContractAt(["function factory() view returns (address)"], SWAP_ROUTER02);
    const factory = await ethers.getContractAt(
      ["function getPool(address,address,uint24) view returns (address)"],
      await router.factory()
    );
    const poolAddress = await factory.getPool(USDC, WETH, 500);
    expect(poolAddress).to.not.equal(ethers.ZeroAddress);

    const Source = await ethers.getContractFactory("UniswapV3TwapPriceSource");
    const source = await Source.deploy(await adapter.getAddress(), [USDC], 1800, [poolAddress], [1n]);
    expect((await source.routeHop(USDC, 0)).pool).to.equal(poolAddress);

    const amount = 1_000_000_000n; // 1,000 USDC
    const twapOut = await source.quoteResurgeOut(USDC, amount);

    // The pool's current price, read here in the test only (the source never reads slot0).
    const pool = await ethers.getContractAt(
      ["function slot0() view returns (uint160,int24,uint16,uint16,uint16,uint8,bool)", "function token0() view returns (address)"],
      poolAddress
    );
    const [sqrtP] = await pool.slot0();
    const usdcIsToken0 = (await pool.token0()).toLowerCase() === USDC.toLowerCase();
    const q192 = 2n ** 192n;
    const spotOut = usdcIsToken0 ? (amount * sqrtP * sqrtP) / q192 : (amount * q192) / (sqrtP * sqrtP);

    const diff = Number(twapOut > spotOut ? twapOut - spotOut : spotOut - twapOut) / Number(spotOut);
    expect(diff, `TWAP ${twapOut} vs spot ${spotOut}`).to.be.lessThan(0.02);
    // Sanity: 1,000 USDC buys a fraction of an ETH to a few ETH, not dust or thousands.
    expect(twapOut).to.be.gt(ethers.parseEther("0.01"));
    expect(twapOut).to.be.lt(ethers.parseEther("100"));
  });
});
