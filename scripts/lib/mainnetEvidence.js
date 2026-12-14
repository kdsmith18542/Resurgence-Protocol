"use strict";

/**
 * Validation for mainnet backfill/indexer coverage evidence (gate 5).
 *
 * The evidence JSON is produced from a completed ChronoNode archive/index pass and pins the
 * guest ELF + program ID that produced the production proofs. It must include a complete coverage
 * record (indexedFromHeight..indexedHeight and the matching tip/root) for every chain whose
 * production threshold is being enabled.
 */

const HEX32_RE = /^0x[0-9a-fA-F]{64}$/;
const HEX64_RE = /^[0-9a-fA-F]{64}$/;

function asNonNegativeInt(value, label) {
  const n = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`${label} must be a non-negative integer`);
  }
  return n;
}

function assertHex32(value, label) {
  if (typeof value !== "string" || !HEX32_RE.test(value) || /^0x0{64}$/i.test(value)) {
    throw new Error(`${label} must be a non-zero 32-byte hex value`);
  }
  return value.toLowerCase();
}

function validateBackfillEvidence(data, { expectedProgramId, expectedElfSha256, requiredChains } = {}) {
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("backfill evidence must be a JSON object");
  }
  const programId = data.guest_program_id ?? data.guestProgramId;
  if (typeof programId !== "string" || !HEX32_RE.test(programId)) {
    throw new Error("guest_program_id must be a 32-byte hex value");
  }
  if (expectedProgramId && programId.toLowerCase() !== String(expectedProgramId).toLowerCase()) {
    throw new Error(
      `guest_program_id ${programId} does not match manifest programIdV2 ${expectedProgramId}`
    );
  }
  const elfHash = data.guest_elf_sha256 ?? data.guestElfSha256;
  if (typeof elfHash !== "string" || !HEX64_RE.test(elfHash)) {
    throw new Error("guest_elf_sha256 must be a 64-hex sha256 digest");
  }
  if (expectedElfSha256 && elfHash.toLowerCase() !== String(expectedElfSha256).toLowerCase()) {
    throw new Error(
      `guest_elf_sha256 ${elfHash} does not match expected ${expectedElfSha256}`
    );
  }

  let chains;
  if (Array.isArray(data.chains)) chains = data.chains;
  else if (data.source_chain_id || data.chain) chains = [data];
  else throw new Error("backfill evidence needs a chains array or a chain coverage record");
  if (chains.length === 0) throw new Error("backfill evidence has no chain coverage records");

  const seen = new Set();
  const parsed = [];
  for (const raw of chains) {
    if (!raw || typeof raw !== "object") throw new Error("chain coverage entry must be an object");
    const chain = raw.source_chain_id ?? raw.chain ?? raw.chain_id;
    if (typeof chain !== "string" || chain.length === 0 || chain.length > 32) {
      throw new Error("chain coverage entry needs source_chain_id (1-32 chars)");
    }
    if (seen.has(chain)) throw new Error(`duplicate chain coverage entry ${chain}`);
    seen.add(chain);
    const from = asNonNegativeInt(
      raw.indexed_from_height ?? raw.indexedFromHeight,
      `${chain}: indexed_from_height`
    );
    const height = asNonNegativeInt(
      raw.indexed_height ?? raw.indexedHeight,
      `${chain}: indexed_height`
    );
    if (from > height) throw new Error(`${chain}: indexed_from_height > indexed_height`);
    if (raw.complete !== true) throw new Error(`${chain}: complete must be true`);
    const tipHash = assertHex32(raw.tip_hash ?? raw.tipHash, `${chain}: tip_hash`);
    const root = assertHex32(raw.activity_root ?? raw.activityRoot, `${chain}: activity_root`);
    parsed.push({
      source_chain_id: chain,
      indexed_from_height: from,
      indexed_height: height,
      tip_hash: tipHash,
      activity_root: root,
    });
  }
  for (const chain of requiredChains || []) {
    if (!seen.has(chain)) throw new Error(`missing complete coverage for ${chain}`);
  }
  return {
    programId: programId.toLowerCase(),
    elfSha256: elfHash.toLowerCase(),
    chains: parsed,
  };
}

module.exports = { validateBackfillEvidence };
