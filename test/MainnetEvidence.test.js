const { expect } = require("chai");
const fs = require("fs");
const path = require("path");
const {
  validateBackfillEvidence,
  validateEvidenceConsistency,
} = require("../scripts/lib/mainnetEvidence");

const MANIFEST = JSON.parse(
  fs.readFileSync(
    path.join(__dirname, "..", "deployments", "zk-verifier-v2-1797267213989.json"),
    "utf8"
  )
);

const VALID = {
  schema: "resurgence:backfill-evidence:v1",
  guest_program_id: MANIFEST.programIdV2,
  guest_elf_sha256: MANIFEST.guestElfSha256,
  chains: [
    {
      source_chain_id: "bitcoin",
      indexed_from_height: 0,
      indexed_height: 980044,
      tip_hash: "0x" + "11".repeat(32),
      activity_root: "0x" + "22".repeat(32),
      complete: true,
    },
  ],
};

const opts = {
  expectedProgramId: MANIFEST.programIdV2,
  expectedElfSha256: MANIFEST.guestElfSha256,
  requiredChains: ["bitcoin"],
};

describe("Mainnet backfill evidence validation", function () {
  it("accepts complete coverage matching the manifest guest program and ELF hash", function () {
    const result = validateBackfillEvidence(VALID, opts);
    expect(result.chains).to.have.length(1);
    expect(result.chains[0].indexed_height).to.equal(980044);
    expect(result.programId).to.equal(MANIFEST.programIdV2.toLowerCase());
  });

  it("accepts a flat single-chain record and rejects missing required chains", function () {
    const flat = {
      guest_program_id: MANIFEST.programIdV2,
      guest_elf_sha256: MANIFEST.guestElfSha256,
      source_chain_id: "bitcoin",
      indexed_from_height: 0,
      indexed_height: 100,
      tip_hash: "0x" + "aa".repeat(32),
      activity_root: "0x" + "bb".repeat(32),
      complete: true,
    };
    expect(validateBackfillEvidence(flat, opts).chains[0].indexed_height).to.equal(100);
    expect(() =>
      validateBackfillEvidence(VALID, { ...opts, requiredChains: ["bitcoin", "dogecoin"] })
    ).to.throw("missing complete coverage for dogecoin");
  });

  it("requires genesis start height and a clean 6h cycle timestamp for production thresholds", function () {
    const canary = {
      ...VALID,
      chains: [{ ...VALID.chains[0], indexed_from_height: 980044, indexed_height: 980056 }],
    };
    expect(validateBackfillEvidence(canary, opts).chains[0].indexed_from_height).to.equal(980044);
    expect(() =>
      validateBackfillEvidence(canary, { ...opts, requireFromGenesis: true })
    ).to.throw("full-history backfill from genesis height 0");
    expect(() =>
      validateBackfillEvidence(VALID, { ...opts, requireCycleCompletedAt: true })
    ).to.throw("six_hour_cycle_completed_at");
    const withCycle = {
      ...VALID,
      chains: [{ ...VALID.chains[0], six_hour_cycle_completed_at: "2026-12-15T00:00:00Z" }],
    };
    expect(() =>
      validateBackfillEvidence(
        { ...withCycle, chains: [{ ...VALID.chains[0], six_hour_cycle_completed_at: "not-a-date" }] },
        { ...opts, requireCycleCompletedAt: true }
      )
    ).to.throw("ISO timestamp");
    const result = validateBackfillEvidence(withCycle, {
      ...opts,
      requireFromGenesis: true,
      requireCycleCompletedAt: true,
    });
    expect(result.chains[0].indexed_from_height).to.equal(0);
    expect(result.chains[0].six_hour_cycle_completed_at).to.equal("2026-12-15T00:00:00Z");
  });

  it("cross-checks two-indexer agreement against backfill coverage/tip/root", function () {
    const chains = VALID.chains;
    const agreement = {
      source_chain_id: "bitcoin",
      tip_height: 980044,
      tip_hash: "0x" + "11".repeat(32),
      indexed_from_height: 0,
      indexed_height: 980044,
      activity_root: "0x" + "22".repeat(32),
    };
    expect(validateEvidenceConsistency({ indexerAgreement: agreement, backfillChains: chains }))
      .to.deep.include({ source_chain_id: "bitcoin", indexed_from_height: 0 });
    expect(() =>
      validateEvidenceConsistency({
        indexerAgreement: { ...agreement, indexed_from_height: 1 },
        backfillChains: chains,
      })
    ).to.throw("coverage start mismatch");
    expect(() =>
      validateEvidenceConsistency({
        indexerAgreement: { ...agreement, tip_height: 980043, indexed_height: 980043 },
        backfillChains: chains,
      })
    ).to.throw("behind backfill indexed_height");
    expect(() =>
      validateEvidenceConsistency({
        indexerAgreement: { ...agreement, tip_hash: "0x" + "33".repeat(32) },
        backfillChains: chains,
      })
    ).to.throw("tip_hash mismatch");
    expect(() =>
      validateEvidenceConsistency({
        indexerAgreement: { ...agreement, activity_root: "0x" + "44".repeat(32) },
        backfillChains: chains,
      })
    ).to.throw("activity_root mismatch");
    expect(validateEvidenceConsistency({
      indexerAgreement: { ...agreement, tip_height: 980100, indexed_height: 980100 },
      backfillChains: chains,
    }).indexer_tip_height).to.equal(980100);
  });

  it("rejects wrong program/ELF, incomplete coverage, and malformed ranges", function () {
    expect(() =>
      validateBackfillEvidence({ ...VALID, guest_program_id: "0x" + "00".repeat(31) + "01" }, opts)
    ).to.throw("does not match manifest programIdV2");
    expect(() =>
      validateBackfillEvidence({ ...VALID, guest_elf_sha256: "00".repeat(32) }, opts)
    ).to.throw("does not match expected");
    expect(() =>
      validateBackfillEvidence(
        { ...VALID, chains: [{ ...VALID.chains[0], complete: false }] },
        opts
      )
    ).to.throw("complete must be true");
    expect(() =>
      validateBackfillEvidence(
        { ...VALID, chains: [{ ...VALID.chains[0], indexed_from_height: 980045 }] },
        opts
      )
    ).to.throw("indexed_from_height > indexed_height");
    expect(() =>
      validateBackfillEvidence(
        { ...VALID, chains: [{ ...VALID.chains[0], tip_hash: "0x" + "00".repeat(32) }] },
        opts
      )
    ).to.throw("tip_hash must be a non-zero");
  });
});
