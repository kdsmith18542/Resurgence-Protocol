const { expect } = require("chai");
const {
  BLOCK_TIME_SECONDS,
  DEFAULT_VOTING_DELAY_SECONDS,
  DEFAULT_VOTING_PERIOD_SECONDS,
  resolveGovernanceTiming,
  formatGovernanceTiming,
} = require("../scripts/lib/governanceTiming");

describe("governanceTiming helper", function () {
  it("converts the intended windows to Arbitrum L1 block counts", function () {
    const timing = resolveGovernanceTiming({ chainId: 42161, networkName: "arbitrum" });

    // Arbitrum's block.number is the L1 block number, so it advances every ~12s.
    expect(timing.blockTimeSeconds).to.equal(12);
    expect(timing.votingDelayBlocks).to.equal(7_200);
    expect(timing.votingPeriodBlocks).to.equal(50_400);
    expect(timing.votingDelaySeconds).to.equal(DEFAULT_VOTING_DELAY_SECONDS);
    expect(timing.votingPeriodSeconds).to.equal(DEFAULT_VOTING_PERIOD_SECONDS);
    expect(timing.source).to.equal("duration");
    expect(timing.mainnet).to.equal(true);
  });

  it("reproduces the old defaults on Ethereum, which is where they came from", function () {
    const timing = resolveGovernanceTiming({ chainId: 1 });
    expect(timing.votingDelayBlocks).to.equal(7_200);
    expect(timing.votingPeriodBlocks).to.equal(50_400);
  });

  it("scales with the real block time on other L2s", function () {
    const optimism = resolveGovernanceTiming({ chainId: 10 });
    expect(optimism.blockTimeSeconds).to.equal(2);
    expect(optimism.votingPeriodBlocks).to.equal(302_400); // 7 days / 2s
  });

  it("honours explicit block overrides for the fast testnet cycle", function () {
    const timing = resolveGovernanceTiming({ chainId: 421614, votingDelayBlocks: "2", votingPeriodBlocks: "50" });
    expect(timing.votingDelayBlocks).to.equal(2);
    expect(timing.votingPeriodBlocks).to.equal(50);
    expect(timing.source).to.equal("explicit-blocks");
  });

  it("honours duration overrides", function () {
    const timing = resolveGovernanceTiming({ chainId: 42161, votingPeriodSeconds: 3 * 86400 });
    expect(timing.votingPeriodBlocks).to.equal(21_600); // 3 days / 12s
  });

  it("refuses a mainnet voting period that is obviously a leftover block count", function () {
    // 7,200 blocks is only one day at Arbitrum's L1 block cadence.
    expect(() =>
      resolveGovernanceTiming({ chainId: 42161, networkName: "arbitrum", votingPeriodBlocks: "7200" })
    ).to.throw(/at least 2 days/i);
    // 50,400 blocks is exactly one week, so it must be accepted.
    const week = resolveGovernanceTiming({ chainId: 42161, votingPeriodBlocks: "50400" });
    expect(week.votingPeriodSeconds).to.equal(7 * 86400);
  });

  it("still allows a short window on a testnet", function () {
    const timing = resolveGovernanceTiming({ chainId: 421614, votingPeriodBlocks: "50" });
    expect(timing.votingPeriodBlocks).to.equal(50);
    expect(timing.mainnet).to.equal(false);
  });

  it("refuses to guess a block time for an unknown chain", function () {
    expect(() => resolveGovernanceTiming({ chainId: 999999, networkName: "mystery" }))
      .to.throw(/BLOCK_TIME_SECONDS/);
  });

  it("accepts an explicit block time for an unknown chain", function () {
    const timing = resolveGovernanceTiming({ chainId: 999999, blockTimeSeconds: "0.5" });
    expect(timing.blockTimeSeconds).to.equal(0.5);
    expect(timing.votingPeriodBlocks).to.equal(1_209_600);
  });

  it("rejects negative or non-numeric input", function () {
    expect(() => resolveGovernanceTiming({ chainId: 42161, votingPeriodSeconds: "later" }))
      .to.throw(/non-negative number/);
    expect(() => resolveGovernanceTiming({ chainId: 42161, votingDelayBlocks: "-1" }))
      .to.throw(/non-negative number/);
  });

  it("rejects an absurdly long voting period", function () {
    expect(() =>
      resolveGovernanceTiming({ chainId: 42161, votingPeriodSeconds: 400 * 86400 })
    ).to.throw(/maximum/i);
  });

  it("formats a readable summary for the deploy log", function () {
    const summary = formatGovernanceTiming(resolveGovernanceTiming({ chainId: 42161 }));
    expect(summary).to.include("votingDelay=7200 blocks");
    expect(summary).to.include("votingPeriod=50400 blocks");
    expect(summary).to.include("7.00d");
    expect(summary).to.include("12s/block");
  });

  it("keeps a block-time entry for every chain the deploy scripts support", function () {
    for (const chainId of [1, 10, 56, 137, 8453, 42161, 43114, 421614, 80002, 84532, 11155420, 11155111]) {
      expect(BLOCK_TIME_SECONDS[chainId], `chain ${chainId}`).to.be.a("number");
    }
  });
});
