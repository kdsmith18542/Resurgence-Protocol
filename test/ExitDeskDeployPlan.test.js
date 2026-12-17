const { expect } = require("chai");
const {
  MAX_ITEMS_HARD_CAP,
  MAX_SLIPPAGE_HARD_CAP_BPS,
  buildForbiddenTokens,
  validateLaunchParams,
  buildDeploySteps,
  buildTimelockFollowUps,
  buildExitDeskInitParams,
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
    const { inputs: inputOverrides, ...rest } = overrides;
    return {
      ...real,
      ...rest,
      fees: rest.fees || real.fees,
      buyback: rest.buyback || real.buyback,
      // Merged last so an override only replaces the inputs it names.
      inputs: { ...INPUTS, ...(inputOverrides || {}) },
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

    // Strict: a missing role holder is fatal.
    expect(validateLaunchParams(params).join("\n")).to.match(/deploy inputs missing: timelock/);

    // Preview: the same params are acceptable, because nothing is deployed.
    expect(validateLaunchParams(params, { requireInputs: false })).to.deep.equal([]);
  });

  it("still requires the forbidden-list inputs even in preview", function () {
    // RESURGE and WETH feed the registry's forbidden list, so they are never optional.
    const params = launchParams({ inputs: { resurgeToken: undefined, weth: undefined } });
    const problems = validateLaunchParams(params, { requireInputs: false }).join("\n");
    expect(problems).to.match(/RESURGE token/);
    expect(problems).to.match(/WETH/);
    expect(problems).to.not.match(/deploy inputs missing/);
  });

  it("describes the deployment order including the forbidden-list and role assertions", function () {
    const steps = buildDeploySteps(launchParams(), { timelock: INPUTS.timelock });
    expect(steps.map((s) => s.action)).to.deep.include("deploy DeadTokenRegistry");
    expect(steps.map((s) => s.action)).to.deep.include("deploy ExitDesk");
    expect(steps.some((s) => s.action.includes("forbidden"))).to.equal(true);
    expect(steps.some((s) => s.action.includes("no deployer role"))).to.equal(true);
    expect(steps.some((s) => s.action.includes("upgrade coverage"))).to.equal(true);
  });

  it("lists turning on sanctions screening as the first timelock step after deploy", function () {
    const oracle = ADDR(0x66);
    const steps = buildTimelockFollowUps(launchParams({ inputs: { sanctionsList: oracle } }));
    expect(steps[0]).to.include(`setSanctionsList(${oracle})`);
  });

  it("says screening stays off when the sanctions input is none", function () {
    const steps = buildTimelockFollowUps(launchParams({ inputs: { sanctionsList: "none" } }));
    expect(steps[0]).to.match(/screening stays off/);
    expect(steps.join("\n")).to.not.match(/setSanctionsList/);
  });

  describe("buildExitDeskInitParams", function () {
    const ADDRESSES = { registry: ADDR(0x77), vault: ADDR(0x88), buyback: ADDR(0x99) };

    it("matches the contract's initialize() field order exactly", function () {
      // ExitDesk.initialize takes one 12-field struct, so a reordering would be silent.
      // eslint-disable-next-line global-require
      const artifact = require("../artifacts/contracts/exitdesk/ExitDesk.sol/ExitDesk.json");
      const fn = artifact.abi.find((x) => x.type === "function" && x.name === "initialize");
      expect(fn, "ExitDesk.initialize must exist").to.not.equal(undefined);
      const expected = fn.inputs[0].components.map((c) => c.name);

      const built = buildExitDeskInitParams(launchParams(), ADDRESSES);
      expect(Object.keys(built)).to.deep.equal(expected);
      expect(expected).to.have.length(12);
    });

    it("takes the role holders and desk values from the launch params", function () {
      const p = launchParams();
      const built = buildExitDeskInitParams(p, ADDRESSES);

      expect(built.timelock).to.equal(INPUTS.timelock);
      expect(built.emergencyPauser).to.equal(INPUTS.guardian);
      expect(built.treasury).to.equal(INPUTS.treasury);
      expect(built.priceToken).to.equal(p.priceToken);
      expect(built.pricePerLot).to.equal(p.pricePerLot);
      expect(built.maxPricePerLot).to.equal(p.maxPricePerLot);
      expect(built.burnBps).to.equal(p.burnBps);
      expect(built.maxItemsPerSale).to.equal(p.maxItemsPerSale);
      expect(built.maxLotsPerTokenPerDay).to.equal(p.maxLotsPerTokenPerDay);
      expect(built.registry).to.equal(ADDRESSES.registry);
      expect(built.vault).to.equal(ADDRESSES.vault);
      expect(built.buyback).to.equal(ADDRESSES.buyback);
    });

    it("refuses to build with a missing address", function () {
      expect(() => buildExitDeskInitParams(launchParams(), { ...ADDRESSES, vault: undefined }))
        .to.throw(/vault must be a valid address/);
      expect(() => buildExitDeskInitParams(launchParams({ inputs: { treasury: undefined } }), ADDRESSES))
        .to.throw(/treasury must be a valid address/);
    });
  });
});
