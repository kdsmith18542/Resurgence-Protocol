const { expect } = require("chai");
const fs = require("fs");
const path = require("path");
const { buildBackfillEvidence, validateBackfillEvidence } = require("../scripts/lib/mainnetEvidence");

const MANIFEST = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "..", "deployments", "zk-verifier-v2-1797267213989.json"),
    "utf8"
  )
);

const CHECKPOINT = {
  checkpoint: {
    source_chain_id: "bitcoin",
    tip_height: 980100,
    tip_hash: "0x" + "11".repeat(32),
    indexed_from_height: 980044,
    indexed_height: 980100,
    activity_root: "0x" + "22".repeat(32),
    checkpoint_time: 1797288000,
    nonce: 12,
  },
  signature: "0x" + "33".repeat(130),
  digest: "0x" + "44".repeat(32),
};

describe("Backfill evidence builder", function () {
  it("builds valid evidence only with explicit confirmation and matching expected start", function () {
    expect(() => buildBackfillEvidence({
      checkpointResponse: CHECKPOINT,
      manifest: MANIFEST,
      expectedFromHeight: 980044,
      confirmComplete: false,
    })).to.throw("confirmComplete must be true");

    const evidence = buildBackfillEvidence({
      checkpointResponse: CHECKPOINT,
      manifest: MANIFEST,
      expectedFromHeight: 980044,
      confirmComplete: true,
      leaves: 47090,
      cycleCompletedAt: "2026-12-15T05:00:00Z",
    });
    expect(evidence.guest_program_id).to.equal(MANIFEST.programIdV2);
    expect(evidence.chains[0].complete).to.equal(true);
    expect(evidence.chains[0].leaves).to.equal(47090);
    expect(evidence.chains[0].checkpoint_nonce).to.equal(12);
    const validated = validateBackfillEvidence(evidence, {
      expectedProgramId: MANIFEST.programIdV2,
      expectedElfSha256: MANIFEST.guestElfSha256,
      requiredChains: ["bitcoin"],
    });
    expect(validated.chains[0].indexed_from_height).to.equal(980044);
  });

  it("rejects an unexpected coverage start so partial indexes cannot impersonate full history", function () {
    expect(() => buildBackfillEvidence({
      checkpointResponse: CHECKPOINT,
      manifest: MANIFEST,
      expectedFromHeight: 0,
      confirmComplete: true,
    })).to.throw("does not match expected 0");
  });
});
