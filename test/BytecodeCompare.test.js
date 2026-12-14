const { expect } = require("chai");
const { compareBytecode, splitMetadata } = require("../scripts/lib/bytecodeCompare");

// 0x6080 + 32 zero bytes (immutable slot at 2) + 0x00 + CBOR trailer (a1 + 2 bytes, length 0x0003)
const code = (imm, tail = "a16400") => "0x6080" + imm + "00" + tail + "0003";
const ZERO = "00".repeat(32);
const SELF = "00".repeat(12) + "11".repeat(20);
const refs = { 42: [{ start: 2, length: 32 }] };

describe("bytecodeCompare", function () {
  it("reports exact matches", function () {
    expect(compareBytecode(code(ZERO), code(ZERO), refs).verdict).to.equal("exact");
  });

  it("masks immutables and returns their live values", function () {
    const r = compareBytecode(code(SELF), code(ZERO), refs);
    expect(r.verdict).to.equal("immutables");
    expect(r.immutables["42"]).to.equal("0x" + SELF);
  });

  it("treats a metadata-only difference as the same code", function () {
    expect(compareBytecode(code(SELF, "a16401"), code(ZERO), refs).verdict).to.equal("code");
  });

  it("fails when the difference is outside the immutable ranges", function () {
    const live = "0x6081" + SELF + "00a164000003";
    expect(compareBytecode(live, code(ZERO), refs).verdict).to.equal("differs");
  });

  it("does not mask anything when there are no immutable references", function () {
    expect(compareBytecode(code(SELF), code(ZERO), {}).verdict).to.equal("differs");
  });

  it("fails when one immutable carries two different values", function () {
    const two = { 7: [{ start: 0, length: 1 }, { start: 1, length: 1 }] };
    expect(compareBytecode("0x0102a164000003", "0x0000a164000003", two).verdict).to.equal("differs");
  });

  it("fails on a length difference", function () {
    expect(compareBytecode("0x6080", code(ZERO), refs).verdict).to.equal("differs");
  });

  it("leaves bytecode without a CBOR trailer intact", function () {
    const { code: body, metadata } = splitMetadata(Buffer.from("60806040", "hex"));
    expect(body.toString("hex")).to.equal("60806040");
    expect(metadata.length).to.equal(0);
  });
});
