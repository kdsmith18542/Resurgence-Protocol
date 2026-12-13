const { expect } = require("chai");
const {
  MIN_MAINNET_DELAY_SECONDS,
  isMainnetChain,
  resolveTimelockDelay,
} = require("../scripts/lib/timelockDelay");

describe("timelockDelay helper", function () {
  it("treats the hub and other production chains as mainnet", function () {
    for (const chainId of [1, 10, 56, 137, 8453, 42161, 43114]) {
      expect(isMainnetChain(chainId)).to.equal(true, `chain ${chainId}`);
    }
  });

  it("treats testnets and local chains as non-mainnet", function () {
    for (const chainId of [31337, 421614, 80002, 84532, 11155420, 97, 5]) {
      expect(isMainnetChain(chainId)).to.equal(false, `chain ${chainId}`);
    }
  });

  it("defaults mainnet to at least two days", function () {
    const { delay, adjusted } = resolveTimelockDelay({ chainId: 42161 });
    expect(delay).to.equal(MIN_MAINNET_DELAY_SECONDS);
    expect(delay).to.be.gte(2 * 24 * 60 * 60);
    expect(adjusted).to.equal(false);
  });

  it("raises a too-short mainnet delay to the floor instead of shipping it", function () {
    const { delay, adjusted, requested } = resolveTimelockDelay({
      chainId: 42161,
      networkName: "arbitrum",
      requestedDelay: "3600",
    });
    expect(requested).to.equal(3600);
    expect(adjusted).to.equal(true);
    expect(delay).to.equal(MIN_MAINNET_DELAY_SECONDS);
  });

  it("keeps a mainnet delay that already meets the floor", function () {
    const requested = 3 * 24 * 60 * 60;
    const { delay, adjusted } = resolveTimelockDelay({ chainId: 1, requestedDelay: requested });
    expect(delay).to.equal(requested);
    expect(adjusted).to.equal(false);
  });

  it("keeps testnets short by default so the governance cycle stays usable", function () {
    const { delay, adjusted } = resolveTimelockDelay({ chainId: 421614 });
    expect(delay).to.equal(3600);
    expect(adjusted).to.equal(false);
  });

  it("honours an explicit short testnet delay", function () {
    const { delay } = resolveTimelockDelay({ chainId: 80002, requestedDelay: "60" });
    expect(delay).to.equal(60);
  });

  it("rejects a non-numeric or negative delay", function () {
    expect(() => resolveTimelockDelay({ chainId: 42161, requestedDelay: "soon" })).to.throw(/TIMELOCK_MIN_DELAY/);
    expect(() => resolveTimelockDelay({ chainId: 42161, requestedDelay: "-5" })).to.throw(/TIMELOCK_MIN_DELAY/);
  });
});
