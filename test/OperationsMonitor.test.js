const { expect } = require("chai");
const { ethers } = require("ethers");
const { evaluateMonitorSnapshot } = require("../scripts/lib/operationsMonitor");

const NOW = 1_800_000_000;
const PREMINT = ethers.parseEther("1000000");
const MINTED = ethers.parseEther("2500");

function healthySnapshot(overrides = {}) {
  return {
    nowSeconds: NOW,
    checkpoint: {
      verified: true,
      signer: "0x8F62d657bcE256aC5d383e226118F77cA9E4192F",
      checkpoint_time: NOW - 120,
      nonce: 12,
      tip_height: 980100,
      indexed_from_height: 980044,
      indexed_height: 980100,
    },
    expectedSigner: "0x8F62d657bcE256aC5d383e226118F77cA9E4192F",
    verifierOwner: "0xe404D4A415b956804383b0252C56C4aC8Fd7792B",
    expectedVerifierOwner: "0xe404D4A415b956804383b0252C56C4aC8Fd7792B",
    signerSafeThreshold: 2,
    signerSafeOwnerCount: 3,
    onchainLatestNonce: "11",
    nonceLag: "3",
    maxCheckpointAge: "600",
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
  it("passes a fresh verified checkpoint and consistent minted supply", function () {
    const result = evaluateMonitorSnapshot(healthySnapshot(), {
      checkpointFreshnessWarnSeconds: 600,
      expectedPremintWei: PREMINT,
    });
    expect(result.ok).to.equal(true);
    expect(result.alerts).to.have.length(0);
    expect(result.info.checkpointAgeSeconds).to.equal(120);
    expect(result.info.mintedCapBps).to.equal(0);
  });

  it("alerts on stale checkpoints, wrong signer, and nonce behind on-chain state", function () {
    const stale = healthySnapshot();
    stale.checkpoint.checkpoint_time = NOW - 900;
    let r = evaluateMonitorSnapshot(stale, { checkpointFreshnessWarnSeconds: 600, expectedPremintWei: PREMINT });
    expect(r.ok).to.equal(false);
    expect(r.alerts.map((a) => a.code)).to.include("CHECKPOINT_STALE");

    const wrongSigner = healthySnapshot({ expectedSigner: "0x788768AAdd6cFB53A6e28d6aB7B57b1dF247Ba9F" });
    r = evaluateMonitorSnapshot(wrongSigner, { expectedPremintWei: PREMINT });
    expect(r.alerts.map((a) => a.code)).to.include("CHECKPOINT_SIGNER_MISMATCH");

    const behind = healthySnapshot({ onchainLatestNonce: "16" });
    r = evaluateMonitorSnapshot(behind, { expectedPremintWei: PREMINT });
    expect(r.alerts.map((a) => a.code)).to.include("CHECKPOINT_NONCE_BEHIND");
    expect(r.alerts.map((a) => a.code)).to.include("CHECKPOINT_NONCE_WINDOW");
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

  it("alerts on permissive freshness/lag, non-Safe signer, and verifier owner drift", function () {
    let r = evaluateMonitorSnapshot(healthySnapshot({ maxCheckpointAge: "3600" }), {
      expectedPremintWei: PREMINT,
    });
    expect(r.alerts.map((a) => a.code)).to.include("MAX_CHECKPOINT_AGE_TOO_PERMISSIVE");

    r = evaluateMonitorSnapshot(healthySnapshot({ nonceLag: "1" }), {
      expectedPremintWei: PREMINT,
    });
    expect(r.alerts.map((a) => a.code)).to.include("NONCE_LAG_TOO_LOW");

    r = evaluateMonitorSnapshot(
      healthySnapshot({ signerSafeThreshold: 1, signerSafeOwnerCount: 3 }),
      { expectedPremintWei: PREMINT }
    );
    expect(r.alerts.map((a) => a.code)).to.include("CHECKPOINT_SIGNER_NOT_SAFE");

    r = evaluateMonitorSnapshot(
      healthySnapshot({ signerSafeThreshold: null, signerSafeOwnerCount: null }),
      { expectedPremintWei: PREMINT }
    );
    expect(r.alerts.map((a) => a.code)).to.include("CHECKPOINT_SIGNER_NOT_SAFE");

    r = evaluateMonitorSnapshot(
      healthySnapshot({ verifierOwner: "0x1111111111111111111111111111111111111111" }),
      { expectedPremintWei: PREMINT }
    );
    expect(r.alerts.map((a) => a.code)).to.include("VERIFIER_OWNER_MISMATCH");
  });

  it("fails closed when the checkpoint feed errors", function () {
    const r = evaluateMonitorSnapshot({ error: "HTTP 404 checkpoint not found" }, {});
    expect(r.ok).to.equal(false);
    expect(r.alerts[0].code).to.equal("RPC_OR_FEED_ERROR");
  });
});
