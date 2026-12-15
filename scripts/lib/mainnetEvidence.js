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

function validateBackfillEvidence(
  data,
  {
    expectedProgramId,
    expectedElfSha256,
    requiredChains,
    requireFromGenesis = false,
    requireCycleCompletedAt = false,
  } = {}
) {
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
    if (requireFromGenesis && from !== 0) {
      throw new Error(
        `${chain}: production thresholds require full-history backfill from genesis height 0 ` +
          `(got indexed_from_height=${from})`
      );
    }
    const cycleAt = raw.six_hour_cycle_completed_at ?? raw.sixHourCycleCompletedAt ?? null;
    if (cycleAt !== null) {
      if (
        typeof cycleAt !== "string" ||
        !/\d{4}-\d{2}-\d{2}/.test(cycleAt) ||
        Number.isNaN(Date.parse(cycleAt))
      ) {
        throw new Error(`${chain}: six_hour_cycle_completed_at must be an ISO timestamp`);
      }
    } else if (requireCycleCompletedAt) {
      throw new Error(
        `${chain}: production backfill evidence requires six_hour_cycle_completed_at after a clean 6h ingest cycle`
      );
    }
    if (raw.complete !== true) throw new Error(`${chain}: complete must be true`);
    const tipHash = assertHex32(raw.tip_hash ?? raw.tipHash, `${chain}: tip_hash`);
    const root = assertHex32(raw.activity_root ?? raw.activityRoot, `${chain}: activity_root`);
    parsed.push({
      source_chain_id: chain,
      indexed_from_height: from,
      indexed_height: height,
      tip_hash: tipHash,
      activity_root: root,
      ...(cycleAt !== null ? { six_hour_cycle_completed_at: cycleAt } : {}),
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

/**
 * Build BACKFILL_EVIDENCE from a signed BaaLS checkpoint response and verifier manifest.
 * `confirmComplete` and `expectedFromHeight` are explicit operator assertions so a partial
 * canary index cannot accidentally be labelled full-history production coverage.
 */
function buildBackfillEvidence({
  checkpointResponse,
  manifest,
  chain = null,
  expectedFromHeight = null,
  confirmComplete = false,
  leaves = null,
  cycleCompletedAt = null,
  generatedAt = new Date().toISOString(),
  notes = null,
}) {
  if (confirmComplete !== true) {
    throw new Error("confirmComplete must be true (verify coverage, leaves, root and ingest cycle first)");
  }
  if (!checkpointResponse || typeof checkpointResponse !== "object") {
    throw new Error("checkpointResponse is required");
  }
  const cp = checkpointResponse.checkpoint && typeof checkpointResponse.checkpoint === "object"
    ? checkpointResponse.checkpoint
    : checkpointResponse;
  if (!manifest || typeof manifest !== "object") throw new Error("manifest is required");
  if (!manifest.programIdV2 || !manifest.guestElfSha256) {
    throw new Error("manifest needs programIdV2 and guestElfSha256");
  }
  const sourceChain = chain || cp.source_chain_id;
  if (!sourceChain) throw new Error("chain/source_chain_id is required");
  const record = {
    source_chain_id: sourceChain,
    indexed_from_height: cp.indexed_from_height,
    indexed_height: cp.indexed_height,
    tip_hash: cp.tip_hash,
    activity_root: cp.activity_root,
    complete: true,
  };
  if (expectedFromHeight !== null) {
    const expected = asNonNegativeInt(expectedFromHeight, "expectedFromHeight");
    if (asNonNegativeInt(cp.indexed_from_height, "checkpoint.indexed_from_height") !== expected) {
      throw new Error(
        `checkpoint indexed_from_height ${cp.indexed_from_height} does not match expected ${expected}`
      );
    }
  }
  if (leaves !== null) {
    record.leaves = asNonNegativeInt(leaves, "leaves");
  }
  if (checkpointResponse.signature) {
    record.checkpoint_nonce = cp.nonce;
    record.checkpoint_time = cp.checkpoint_time;
    record.checkpoint_digest = checkpointResponse.digest || null;
  }
  if (cycleCompletedAt) record.six_hour_cycle_completed_at = cycleCompletedAt;
  const evidence = {
    schema: "resurgence:backfill-evidence:v1",
    generated_at_utc: generatedAt,
    guest_program_id: manifest.programIdV2,
    guest_elf_sha256: manifest.guestElfSha256,
    guest_elf_target: manifest.guestElfTarget || null,
    chains: [record],
  };
  if (notes) evidence.notes = notes;
  validateBackfillEvidence(evidence, {
    expectedProgramId: manifest.programIdV2,
    expectedElfSha256: manifest.guestElfSha256,
    requiredChains: [sourceChain],
  });
  return evidence;
}

/**
 * Cross-check the production two-indexer agreement against backfill/index evidence.
 * Covers the same source chain/coverage start, and if the checkpoints cover the same tip height
 * requires identical tip hash and activity root.
 */
function validateEvidenceConsistency({ indexerAgreement, backfillChains }) {
  if (!indexerAgreement || typeof indexerAgreement !== "object") {
    throw new Error("indexer agreement is required");
  }
  if (!Array.isArray(backfillChains) || backfillChains.length === 0) {
    throw new Error("backfill chains are required");
  }
  const chain = backfillChains.find(
    (c) => c.source_chain_id === indexerAgreement.source_chain_id
  );
  if (!chain) {
    throw new Error(
      `backfill evidence has no ${indexerAgreement.source_chain_id} chain matching indexer evidence`
    );
  }
  if (Number(chain.indexed_from_height) !== Number(indexerAgreement.indexed_from_height)) {
    throw new Error(
      `coverage start mismatch: backfill ${chain.indexed_from_height} vs indexer ${indexerAgreement.indexed_from_height}`
    );
  }
  if (Number(indexerAgreement.tip_height) < Number(chain.indexed_height)) {
    throw new Error(
      `indexer checkpoint tip ${indexerAgreement.tip_height} is behind backfill indexed_height ${chain.indexed_height}`
    );
  }
  if (Number(indexerAgreement.tip_height) === Number(chain.indexed_height)) {
    if (String(indexerAgreement.tip_hash).toLowerCase() !== String(chain.tip_hash).toLowerCase()) {
      throw new Error("tip_hash mismatch between indexer evidence and backfill evidence");
    }
    if (
      String(indexerAgreement.activity_root).toLowerCase() !==
      String(chain.activity_root).toLowerCase()
    ) {
      throw new Error("activity_root mismatch between indexer evidence and backfill evidence");
    }
  }
  return {
    source_chain_id: indexerAgreement.source_chain_id,
    indexed_from_height: chain.indexed_from_height,
    indexer_tip_height: indexerAgreement.tip_height,
    backfill_indexed_height: chain.indexed_height,
  };
}

module.exports = {
  validateBackfillEvidence,
  buildBackfillEvidence,
  validateEvidenceConsistency,
};
