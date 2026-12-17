const { expect } = require("chai");
const { ethers } = require("ethers");
const { evaluateMonitorSnapshot } = require("../scripts/lib/operationsMonitor");

const NOW = 1_800_000_000;
const PREMINT = ethers.parseEther("1000000");
const MINTED = ethers.parseEther("2500");

function healthySnapshot(overrides = {}) {
  return {
    nowSeconds: NOW,
    distributor: {
      totalResurgeMinted: MINTED.toString(),
      maxMintSupply: ethers.parseEther("500000000").toString(),
    },
    token: {
      totalSupply: (PREMINT + MINTED).toString(),
      cap: ethers.parseEther("1000000000").toString(),
      initialCap: ethers.parseEther("1000000000").toString(),
      totalBurned: "0",
    },
    ...overrides,
  };
}

describe("Operations monitor evaluation", function () {
  it("passes a consistent minted supply", function () {
    const result = evaluateMonitorSnapshot(healthySnapshot(), {
      expectedPremintWei: PREMINT,
    });
    expect(result.ok).to.equal(true);
    expect(result.alerts).to.have.length(0);
    expect(result.info.mintedCapBps).to.equal(0);
  });

  it("alerts on minted cap thresholds, supply invariant drift, and large mint deltas", function () {
    const nearCap = healthySnapshot();
    nearCap.distributor.totalResurgeMinted = ethers.parseEther("450000000").toString();
    nearCap.token.totalSupply = (PREMINT + ethers.parseEther("450000000")).toString();
    let r = evaluateMonitorSnapshot(nearCap, { mintedCapWarnBps: 8000, expectedPremintWei: PREMINT });
    expect(r.alerts.map((a) => a.code)).to.include("MINTED_CAP_WARN");

    const drift = healthySnapshot();
    drift.token.totalSupply = (PREMINT + ethers.parseEther("2600")).toString();
    r = evaluateMonitorSnapshot(drift, { expectedPremintWei: PREMINT });
    expect(r.alerts.map((a) => a.code)).to.include("SUPPLY_INVARIANT_MISMATCH");

    const delta = healthySnapshot({ previousTotalResurgeMinted: ethers.parseEther("1000").toString() });
    r = evaluateMonitorSnapshot(delta, {
      expectedPremintWei: PREMINT,
      mintedDeltaWarnWei: ethers.parseEther("1000"),
    });
    expect(r.alerts.map((a) => a.code)).to.include("MINTED_DELTA_WARN");
  });

  it("fails closed when the RPC read errors", function () {
    const r = evaluateMonitorSnapshot({ error: "RPC timeout" }, {});
    expect(r.ok).to.equal(false);
    expect(r.alerts[0].code).to.equal("RPC_OR_FEED_ERROR");
  });
});
