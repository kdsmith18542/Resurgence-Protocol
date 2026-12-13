const { expect } = require("chai");
const {
  MAX_ITEMS_HARD_CAP,
  MAX_SLIPPAGE_HARD_CAP_BPS,
  buildForbiddenTokens,
  validateLaunchParams,
  buildDeploySteps,
} = require("../scripts/lib/exitDeskDeployPlan");

describe("exitDeskDeployPlan", function () {
  const ADDR = (n) => "0x" + n.toString(16).padStart(40, "0");
  const INPUTS = {
    timelock: ADDR(0x11),
    guardian: ADDR(0x22),
    treasury: ADDR(0x33),
    resurgeToken: ADDR(0x44),
    weth: ADDR(0x55),
    sanctionsList: "none",
  };

  // The real launch values with the deploy-time inputs injected.
  function launchParams(overrides = {}) {
    // eslint-disable-next-line global-require
    const real = require("../scripts/exitDesk/params.arbitrum");
    return {
      ...real,
      inputs: { ...INPUTS, ...(overrides.inputs || {}) },
      ...overrides,
      fees: overrides.fees || real.fees,
      buyback: overrides.buyback || real.buyback,
    };
  }

  it("accepts the checked-in launch values once the deploy inputs are supplied", function () {
    const problems = validateLaunchParams(launchParams());
    expect(problems, problems.join("\n")).to.deep.equal([]);
  });

  it("builds the forbidden list from the params, not from a hand-written array", function () {
    const { tokens, problems } = buildForbiddenTokens(launchParams());
    expect(problems).to.deep.equal([]);
    expect(tokens).to.have.length(4);
    const lowered = tokens.map((t) => t.toLowerCase());
    expect(lowered).to.include(INPUTS.resurgeToken.toLowerCase());
    expect(lowered).to.include(INPUTS.weth.toLowerCase());
  });

  it("fails when the forbidden list cannot include RESURGE or WETH", function () {
    const noResurge = launchParams({ inputs: { resurgeToken: undefined } });
    expect(validateLaunchParams(noResurge).join("\n")).to.match(/RESURGE token/);

    const noWeth = launchParams({ inputs: { weth: undefined } });
    expect(validateLaunchParams(noWeth).join("\n")).to.match(/WETH/);
  });

  it("refuses a zero price, which would hand tokens out for just a fee", function () {
    const problems = validateLaunchParams(launchParams({ pricePerLot: 0n }));
    expect(problems.join("\n")).to.match(/pricePerLot must be greater than 0/);
  });

  it("refuses a price at or above the fee, which would make selling profitable", function () {
    const params = launchParams({ pricePerLot: 3_000_000n }); // the $3 first-token fee
    expect(validateLaunchParams(params).join("\n")).to.match(/must be strictly greater than pricePerLot/);
  });

  it("refuses a zero per-token day cap, which bricks every sale", function () {
    const problems = validateLaunchParams(launchParams({ maxLotsPerTokenPerDay: 0 }));
    expect(problems.join("\n")).to.match(/maxLotsPerTokenPerDay must be positive/);
  });

  it("refuses limits above the contracts' hard caps", function () {
    expect(
      validateLaunchParams(launchParams({ maxItemsPerSale: MAX_ITEMS_HARD_CAP + 1 })).join("\n")
    ).to.match(/hard cap of 50/);

    const badgeBuyback = {
      usdc: { maxAmountPerBuy: 50_000_000n, minInterval: 3600, maxSlippageBps: MAX_SLIPPAGE_HARD_CAP_BPS + 100, minResurgePerUnit: 0n },
      eth: { maxAmountPerBuy: 10n ** 16n, minInterval: 3600, maxSlippageBps: 200, minResurgePerUnit: 0n },
    };
    expect(
      validateLaunchParams(launchParams({ buyback: badgeBuyback })).join("\n")
    ).to.match(/maxSlippageBps must be between 0 and 500/);
  });

  it("refuses an out-of-range burn split and a sub-2-day timelock", function () {
    expect(validateLaunchParams(launchParams({ burnBps: 10_001 })).join("\n")).to.match(/burnBps/);
    expect(validateLaunchParams(launchParams({ timelockMinDelay: 3600 })).join("\n")).to.match(/at least 2 days/);
  });

  it("refuses to deploy without the timelock, guardian and treasury inputs", function () {
    const params = launchParams({ inputs: { timelock: undefined, guardian: undefined, treasury: undefined } });
    const problems = validateLaunchParams(params).join("\n");
    expect(problems).to.match(/deploy inputs missing/);
    expect(problems).to.match(/timelock/);
    expect(problems).to.match(/guardian/);
  });

  it("allows a preview with missing inputs when they are explicitly optional", function () {
    const params = launchParams({ inputs: { timelock: undefined } });
    const problems = validateLaunchParams(params, { requireInputs: false }).join("\n");
    // The forbidden list still needs RESURGE, which comes from the same inputs, so that stays a problem.
    expect(problems).to.match(/RESURGE token/);
    expect(problems).to.not.match(/deploy inputs missing/);
  });

  it("describes the deployment order including the forbidden-list and role assertions", function () {
    const steps = buildDeploySteps(launchParams(), { timelock: INPUTS.timelock });
    expect(steps.map((s) => s.action)).to.deep.include("deploy DeadTokenRegistry");
    expect(steps.map((s) => s.action)).to.deep.include("deploy ExitDesk");
    expect(steps.some((s) => s.action.includes("forbidden"))).to.equal(true);
    expect(steps.some((s) => s.action.includes("no deployer role"))).to.equal(true);
  });
});
