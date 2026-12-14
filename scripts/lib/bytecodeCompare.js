/**
 * Compare deployed runtime bytecode with a compiler artifact while accounting for the two things
 * that legitimately differ between a correct deployment and its artifact:
 *
 *   1. Immutables. solc leaves zero placeholders in `deployedBytecode` and the constructor writes
 *      the real values at deploy time. Their byte ranges are in the build-info's
 *      `evm.deployedBytecode.immutableReferences`, so both sides are zeroed there before comparing.
 *      The live values are returned so a reviewer can check them (for a UUPS implementation the
 *      `__self` immutable must equal the implementation's own address).
 *   2. The CBOR metadata trailer. It hashes the full source text of the compilation, so a comment
 *      change anywhere changes it without changing a single opcode. It is split off and compared
 *      separately: same code + different trailer is reported as such, not as a code mismatch.
 *
 * Verdicts:
 *   exact       - byte-for-byte identical
 *   immutables  - identical once immutable ranges are masked; metadata identical
 *   code        - executable code identical (immutables masked), metadata trailer differs
 *   differs     - the executable code differs
 */

function hexToBytes(hex) {
  const h = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (h.length % 2 !== 0) throw new Error("odd-length hex");
  return Buffer.from(h, "hex");
}

/** Split off solc's CBOR metadata trailer: the last two bytes are its big-endian length. */
function splitMetadata(bytes) {
  if (bytes.length < 2) return { code: bytes, metadata: Buffer.alloc(0) };
  const len = bytes.readUInt16BE(bytes.length - 2);
  const total = len + 2;
  // A trailer always starts with a CBOR map header (0xa1..0xa7); anything else means no trailer.
  if (total > bytes.length || (bytes[bytes.length - total] & 0xf0) !== 0xa0) {
    return { code: bytes, metadata: Buffer.alloc(0) };
  }
  return {
    code: bytes.subarray(0, bytes.length - total),
    metadata: bytes.subarray(bytes.length - total),
  };
}

/** Flatten `immutableReferences` ({astId: [{start, length}]}) into a sorted list of ranges. */
function immutableRanges(immutableReferences) {
  const out = [];
  for (const [id, refs] of Object.entries(immutableReferences || {})) {
    for (const { start, length } of refs) out.push({ id, start, length });
  }
  return out.sort((a, b) => a.start - b.start);
}

function compareBytecode(onChainHex, expectedHex, immutableReferences) {
  const live = Buffer.from(hexToBytes(onChainHex));
  const want = Buffer.from(hexToBytes(expectedHex));

  if (live.equals(want)) return { verdict: "exact", immutables: {} };
  if (live.length !== want.length) {
    return { verdict: "differs", reason: `length ${live.length} vs ${want.length}`, immutables: {} };
  }

  const ranges = immutableRanges(immutableReferences);
  const immutables = {};
  for (const { id, start, length } of ranges) {
    if (start + length > live.length) {
      return { verdict: "differs", reason: `immutable ${id} out of range`, immutables: {} };
    }
    const value = "0x" + live.subarray(start, start + length).toString("hex");
    // Every reference to one immutable must carry the same value; a disagreement is not an
    // immutable at all but different code that happens to sit in that range.
    if (immutables[id] !== undefined && immutables[id] !== value) {
      return { verdict: "differs", reason: `immutable ${id} has two values`, immutables: {} };
    }
    immutables[id] = value;
    live.fill(0, start, start + length);
    want.fill(0, start, start + length);
  }

  const a = splitMetadata(live);
  const b = splitMetadata(want);
  if (!a.code.equals(b.code)) {
    let at = 0;
    while (at < a.code.length && a.code[at] === b.code[at]) at += 1;
    return { verdict: "differs", reason: `first differing byte at ${at}`, immutables };
  }
  return { verdict: a.metadata.equals(b.metadata) ? "immutables" : "code", immutables };
}

module.exports = { compareBytecode, splitMetadata, immutableRanges };
