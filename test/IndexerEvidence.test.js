const { expect } = require("chai");
const { ethers } = require("hardhat");
const ethersLib = require("ethers");
const fs = require("fs");
const os = require("os");
const path = require("path");
const vectors = require("./vectors/zk-v2-vectors.json");
const {
  checkpointDomain,
  typedCheckpoint,
  checkpointDigest,
  validateIndexerEvidence,
} = require("../scripts/lib/indexerEvidence");
const { parseArgs } = require("../scripts/collectIndexerEvidence");

const TYPES = vectors.eip712.types;
const DOMAIN = {
  name: "BaaLSCheckpoint",
  version: "1",
  chainId: 421614,
  verifyingContract: "0x00000000000000000000000000000000000000A2",
};

const BASE_CHECKPOINT = {
  source_chain_id: "bitcoin",
  tip_height: 800010,
  tip_hash: "0x" + "11".repeat(32),
  indexed_from_height: 0,
  indexed_height: 800010,
  activity_root: "0x" + "22".repeat(32),
  checkpoint_time: 1765728000,
  nonce: 7,
};

async function signedFeed(signer, overrides = {}, rawDigestSigner = null) {
  const checkpoint = { ...BASE_CHECKPOINT, ...overrides };
  const typed = typedCheckpoint(checkpoint);
  let signature;
  let digest;
  if (rawDigestSigner) {
    digest = checkpointDigest(DOMAIN, checkpoint);
    signature = rawDigestSigner.signingKey.sign(digest).serialized;
  } else {
    digest = checkpointDigest(DOMAIN, checkpoint);
    signature = await signer.signTypedData(DOMAIN, TYPES, typed);
  }
  return {
    checkpoint,
    signature,
    signer: rawDigestSigner ? rawDigestSigner.address : signer.address,
    digest,
  };
}

function writeJson(dir, name, value) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
  return file;
}

describe("Indexer evidence tooling", function () {
  it("derives the canonical checkpoint digest and recovers the vector signer", async function () {
    const raw = {
      source_chain_id: "bitcoin",
      tip_height: 800010,
      tip_hash: vectors.checkpoint.tipHash,
      indexed_from_height: 0,
      indexed_height: 800010,
      activity_root: vectors.checkpoint.activityRoot,
      checkpoint_time: 1765728000,
      nonce: 7,
    };
    expect(checkpointDigest(DOMAIN, raw)).to.equal(vectors.checkpointDigest);
    expect(typedCheckpoint(raw).sourceChainId).to.equal(vectors.checkpoint.sourceChainId);
    expect(
      ethers.verifyTypedData(DOMAIN, TYPES, typedCheckpoint(raw), vectors.checkpointSignature)
    ).to.equal(vectors.signer);
  });

  it("builds and validates evidence from two independent EOA checkpoints", async function () {
    const [a, b] = await ethers.getSigners();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "indexer-evidence-"));
    const fileA = writeJson(dir, "a.json", await signedFeed(a));
    const fileB = writeJson(dir, "b.json", await signedFeed(b));
    const { buildEvidenceEntry, compareEntries } = require("../scripts/lib/indexerEvidence");

    const entryA = await buildEvidenceEntry({
      operator: "dedi-indexer",
      location: fileA,
      domain: DOMAIN,
      provider: null,
    });
    const entryB = await buildEvidenceEntry({
      operator: "independent-indexer",
      location: fileB,
      expectedSigner: b.address,
      domain: DOMAIN,
      provider: null,
    });
    const agreement = compareEntries([entryA, entryB]);
    expect(agreement.tip_height).to.equal(800010);
    expect(agreement.activity_root).to.equal(BASE_CHECKPOINT.activity_root);

    const evidence = {
      schema: "resurgence:indexer-evidence:v1",
      domain: DOMAIN,
      agreement,
      checkpoints: [entryA, entryB],
    };
    const validated = await validateIndexerEvidence(evidence, { domain: DOMAIN, provider: null });
    expect(validated.entries).to.have.length(2);
    expect(validated.entries.map((e) => e.signature_type)).to.deep.equal(["eoa", "eoa"]);
  });

  it("rejects disagreement on tip/coverage/root and duplicate operators or signers", async function () {
    const [a, b] = await ethers.getSigners();
    const { buildEvidenceEntry, compareEntries } = require("../scripts/lib/indexerEvidence");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "indexer-evidence-"));
    const sameA = await signedFeed(a);
    const sameB = await signedFeed(b);
    const otherRoot = await signedFeed(b, { activity_root: "0x" + "33".repeat(32) });
    const otherCoverage = await signedFeed(b, { indexed_from_height: 1 });

    const entry = async (op, feed) =>
      buildEvidenceEntry({
        operator: op,
        location: writeJson(dir, `${op}-${Math.random().toString(16).slice(2)}.json`, feed),
        domain: DOMAIN,
        provider: null,
      });

    const a1 = await entry("one", sameA);
    const b1 = await entry("two", sameB);
    expect(() =>
      compareEntries([a1, { ...b1, activity_root: otherRoot.checkpoint.activity_root }])
    ).to.throw("disagree");
    expect(() =>
      compareEntries([a1, { ...b1, indexed_from_height: otherCoverage.checkpoint.indexed_from_height }])
    ).to.throw("disagree");
    expect(() => compareEntries([a1, { ...b1, signer: a1.signer }])).to.throw("duplicate signer");
    expect(() => compareEntries([a1, { ...b1, operator: "ONE" }])).to.throw("duplicate operator");
  });

  it("enforces genesis coverage for production two-indexer evidence", async function () {
    const [a, b] = await ethers.getSigners();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "indexer-evidence-"));
    const { buildEvidenceEntry, compareEntries, validateIndexerEvidence } = require("../scripts/lib/indexerEvidence");
    const feedA = await signedFeed(a, { indexed_from_height: 790000 });
    const feedB = await signedFeed(b, { indexed_from_height: 790000 });
    const entryA = await buildEvidenceEntry({
      operator: "one",
      location: writeJson(dir, "a.json", feedA),
      domain: DOMAIN,
      provider: null,
    });
    const entryB = await buildEvidenceEntry({
      operator: "two",
      location: writeJson(dir, "b.json", feedB),
      domain: DOMAIN,
      provider: null,
    });
    expect(compareEntries([entryA, entryB]).indexed_from_height).to.equal(790000);
    expect(() => compareEntries([entryA, entryB], { requireFromGenesis: true }))
      .to.throw("genesis height 0");
    const evidence = {
      schema: "resurgence:indexer-evidence:v1",
      domain: DOMAIN,
      agreement: compareEntries([entryA, entryB]),
      checkpoints: [entryA, entryB],
    };
    await expect(
      validateIndexerEvidence(evidence, { domain: DOMAIN, provider: null, requireFromGenesis: true })
    ).to.be.rejectedWith("genesis height 0");
    await expect(
      validateIndexerEvidence(evidence, { domain: DOMAIN, provider: null })
    ).to.eventually.have.property("entries");
  });

  it("rejects tampered signatures, digests, and stale skew", async function () {
    const [a, b] = await ethers.getSigners();
    const { buildEvidenceEntry, compareEntries } = require("../scripts/lib/indexerEvidence");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "indexer-evidence-"));
    const feedA = await signedFeed(a);
    const feedB = await signedFeed(b);

    const tampered = {
      ...feedB,
      checkpoint: { ...feedB.checkpoint, tip_height: 800011, indexed_height: 800011 },
    };
    const badSig = await signedFeed(b, {}, null);
    const sigBytes = ethers.getBytes(badSig.signature);
    sigBytes[10] ^= 0xff;
    badSig.signature = ethers.hexlify(sigBytes);

    const fileA = writeJson(dir, "a.json", feedA);
    const fileTampered = writeJson(dir, "tampered.json", tampered);
    const fileBadSig = writeJson(dir, "badsig.json", badSig);
    await expect(
      buildEvidenceEntry({ operator: "a", location: fileA, domain: DOMAIN, provider: null })
    ).to.eventually.have.property("verified", true);
    await expect(
      buildEvidenceEntry({ operator: "t", location: fileTampered, domain: DOMAIN, provider: null })
    ).to.be.rejectedWith(/digest|signature invalid/);
    await expect(
      buildEvidenceEntry({ operator: "s", location: fileBadSig, domain: DOMAIN, provider: null })
    ).to.be.rejectedWith("signature invalid");

    const mismatchedDigest = { ...feedB, digest: "0x" + "00".repeat(32) };
    const fileDigest = writeJson(dir, "bad-digest.json", mismatchedDigest);
    await expect(
      buildEvidenceEntry({ operator: "d", location: fileDigest, domain: DOMAIN, provider: null })
    ).to.be.rejectedWith("digest");

    const a1 = await buildEvidenceEntry({
      operator: "one",
      location: fileA,
      domain: DOMAIN,
      provider: null,
    });
    const b1 = await buildEvidenceEntry({
      operator: "two",
      location: writeJson(dir, "b.json", await signedFeed(b, { checkpoint_time: 1765728005 })),
      domain: DOMAIN,
      provider: null,
    });
    expect(() => compareEntries([a1, b1], { maxSkewSeconds: 1 })).to.throw("timestamp");
  });

  it("verifies EIP-1271 contract signers through a provider", async function () {
    const [, other] = await ethers.getSigners();
    const owner = ethersLib.Wallet.createRandom();
    const MockWallet = await ethers.getContractFactory("MockERC1271Wallet");
    const wallet = await MockWallet.deploy(owner.address);
    await wallet.waitForDeployment();
    const { buildEvidenceEntry } = require("../scripts/lib/indexerEvidence");
    const feed = await signedFeed(other, {}, owner);
    feed.signer = await wallet.getAddress();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "indexer-evidence-"));
    const file = writeJson(dir, "contract.json", feed);
    const entry = await buildEvidenceEntry({
      operator: "safe-indexer",
      location: file,
      domain: DOMAIN,
      provider: ethers.provider,
    });
    expect(entry.signature_type).to.equal("eip1271");
    expect(entry.verified).to.equal(true);

    // A contract signer without the magic value fails closed.
    const bad = await signedFeed(other, {}, ethersLib.Wallet.createRandom());
    bad.signer = await wallet.getAddress();
    const fileBad = writeJson(dir, "contract-bad.json", bad);
    await expect(
      buildEvidenceEntry({
        operator: "bad-safe",
        location: fileBad,
        domain: DOMAIN,
        provider: ethers.provider,
      })
    ).to.be.rejectedWith("signature invalid");
  });

  it("parses repeated --source flags and rejects malformed specs", function () {
    const opts = parseArgs([
      "--source",
      "dedi=a.json",
      "--source",
      "other=https://example.test/c.json",
      "--expect-signer",
      "dedi=0x0000000000000000000000000000000000000001",
      "--max-skew-seconds",
      "120",
      "--out",
      "evidence.json",
    ]);
    expect(opts.sources).to.have.length(2);
    expect(opts.expectedSigners.dedi).to.equal("0x0000000000000000000000000000000000000001");
    expect(opts.maxSkewSeconds).to.equal(120);
    expect(() => parseArgs(["--source", "missing-equals"])).to.throw("--source expects");
  });
});
