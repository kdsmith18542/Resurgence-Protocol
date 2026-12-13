const { expect } = require("chai");
const { CANONICAL, units, evaluateLaunchValueChecks } = require("../scripts/lib/exitDeskLaunchChecks");

describe("exitDeskLaunchChecks", function () {
  const ADDR = (n) => "0x" + n.toString(16).padStart(40, "0");
  const canon = CANONICAL[42161];

  const INPUTS = {
    timelock: ADDR(0x11),
    guardian: ADDR(0x22),
    treasury: ADDR(0x33),
    resurgeToken: ADDR(0x44),
    weth: canon.weth,
    sanctionsList: ADDR(0x66),
  };

  function params(overrides = {}) {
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

  function facts(overrides = {}) {
    const base = {
      priceToken: { hasCode: true, decimals: 6, symbol: "USDC" },
      usdcBridged: { hasCode: true, decimals: 6, symbol: "USDC.e" },
      weth: { hasCode: true, decimals: 18, symbol: "WETH" },
      resurge: { hasCode: true, decimals: 18, symbol: "RESURGE" },
      router: { hasCode: true, factory: canon.uniswapV3Factory },
      sanctions: { hasCode: true, hasIsSanctioned: true },
      timelock: { hasCode: true },
      guardian: { hasCode: true },
      treasury: { hasCode: true },
    };
    return { ...base, ...overrides };
  }

  const failedIds = (result) => result.findings.filter((f) => !f.ok).map((f) => f.id);

  it("passes the checked-in launch values against correct chain facts", function () {
    const result = evaluateLaunchValueChecks(params(), facts());
    expect(result.findings.filter((f) => !f.ok), failedIds(result).join(", ")).to.deep.equal([]);
    expect(result.ok).to.equal(true);
    expect(result.findings.length).to.be.greaterThan(15);
  });

  it("catches the 18-decimal USDC mistake, which would misprice every amount", function () {
    const result = evaluateLaunchValueChecks(params(), facts({ priceToken: { hasCode: true, decimals: 18 } }));
    expect(result.ok).to.equal(false);
    expect(failedIds(result)).to.include("priceToken.decimals");
    // Every USD amount is now off by 1e12, so each value check must also fail loudly.
    expect(failedIds(result)).to.include("value.pricePerLot");
    expect(failedIds(result)).to.include("value.firstTokenFee");
    expect(failedIds(result)).to.include("value.initialFloat");
  });

  it("catches the bridged USDC being used as the price token", function () {
    const p = params({ priceToken: canon.usdcBridged });
    const result = evaluateLaunchValueChecks(p, facts({ priceToken: { hasCode: true, decimals: 6 } }));
    expect(failedIds(result)).to.include("priceToken.address");
    expect(failedIds(result)).to.include("usdcBridged.distinct");
  });

  it("catches a wrong WETH address from the environment", function () {
    const p = params({ inputs: { weth: ADDR(0x99) } });
    const result = evaluateLaunchValueChecks(p, facts({ weth: { hasCode: true, decimals: 18, symbol: "WETH" } }));
    expect(failedIds(result)).to.include("weth.address");
  });

  it("catches a router that is not Uniswap, via its factory()", function () {
    const result = evaluateLaunchValueChecks(params(), facts({ router: { hasCode: true, factory: ADDR(0xdead) } }));
    expect(failedIds(result)).to.include("router.factory");
    expect(result.findings.find((f) => f.id === "router.factory").message).to.match(/really Uniswap/);
  });

  it("catches a sanctions oracle without the expected interface", function () {
    const result = evaluateLaunchValueChecks(params(), facts({ sanctions: { hasCode: true, hasIsSanctioned: false } }));
    expect(failedIds(result)).to.include("sanctions.interface");
  });

  it("treats an EOA role holder as an error and a missing oracle as a warning", function () {
    const eoa = evaluateLaunchValueChecks(params(), facts({ timelock: { hasCode: false } }));
    expect(failedIds(eoa)).to.include("input.timelock");
    expect(eoa.ok).to.equal(false);

    const noOracle = evaluateLaunchValueChecks(
      params({ inputs: { sanctionsList: "none" } }),
      facts()
    );
    expect(noOracle.ok).to.equal(true);
    const note = noOracle.findings.find((f) => f.id === "sanctions.none");
    expect(note, "the missing oracle should still be raised as a note").to.not.equal(undefined);
    expect(note.ok).to.equal(true);
  });

  it("catches RESURGE being one of the forbidden assets", function () {
    const p = params({ inputs: { resurgeToken: canon.weth } });
    const result = evaluateLaunchValueChecks(p, facts());
    expect(failedIds(result)).to.include("resurge.distinct.WETH");
  });

  it("only warns on unexpected RESURGE decimals", function () {
    const result = evaluateLaunchValueChecks(params(), facts({ resurge: { hasCode: true, decimals: 6 } }));
    expect(result.ok).to.equal(true);
    expect(failedIds(result)).to.deep.equal(["resurge.decimals"]);
  });

  it("re-derives the expected base units from the token decimals", function () {
    expect(units("0.01", 6)).to.equal(10_000n);
    expect(units("3", 6)).to.equal(3_000_000n);
    expect(units("100", 6)).to.equal(100_000_000n);
    expect(units("0.002", 18)).to.equal(2_000_000_000_000_000n);
    expect(units("0.0007", 18)).to.equal(700_000_000_000_000n);
  });
});
