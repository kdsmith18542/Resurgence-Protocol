"use strict";

/**
 * Signed zk v2 checkpoint evidence helpers.
 *
 * The production gate accepts either a challenge window or two independent indexers that sign
 * identical checkpoint fields. This module verifies the EIP-712 checkpoint signatures (EOA via
 * ECDSA recovery, contracts via EIP-1271 on an RPC provider) and compares the two feeds, so the
 * evidence file consumed by `scripts/checkMainnetReadiness.js` is cryptographically checked rather
 * than just structurally compared.
 */

const fs = require("fs");
const { ethers } = require("ethers");

const CHECKPOINT_DOMAIN_NAME = "BaaLSCheckpoint";
const CHECKPOINT_DOMAIN_VERSION = "1";
const EIP1271_MAGIC_VALUE = "0x1626ba7e";
const CHECKPOINT_TYPES = {
  ZkCheckpoint: [
    { name: "sourceChainId", type: "bytes32" },
    { name: "tipHeight", type: "uint64" },
    { name: "tipHash", type: "bytes32" },
    { name: "indexedFromHeight", type: "uint64" },
    { name: "indexedHeight", type: "uint64" },
    { name: "activityRoot", type: "bytes32" },
    { name: "checkpointTime", type: "uint64" },
    { name: "nonce", type: "uint64" },
  ],
};
const HEX32_RE = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const SIGNATURE_RE = /^0x[0-9a-fA-F]+$/;
const MAX_SIGNATURE_BYTES = 4096;

function assertHex32(value, label) {
  if (typeof value !== "string" || !HEX32_RE.test(value) || /^0x0{64}$/i.test(value)) {
    throw new Error(`${label} must be a non-zero 32-byte hex value`);
  }
  return value.toLowerCase();
}

function assertAddress(value, label) {
  if (typeof value !== "string" || !ADDRESS_RE.test(value)) {
    throw new Error(`${label} must be a 20-byte address`);
  }
  return ethers.getAddress(value);
}

function asSafeInteger(value, label) {
  let n = value;
  if (typeof value === "bigint") {
    if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < 0n) {
      throw new Error(`${label} must be a non-negative safe integer`);
    }
    n = Number(value);
  } else if (typeof value === "string" && /^\d+$/.test(value)) {
    n = Number(value);
  }
  if (!Number.isSafeInteger(n) || n < 0) {
    throw new Error(`${label} must be a non-negative safe integer`);
  }
  return n;
}

function chainIdWord(sourceChainId) {
  if (typeof sourceChainId !== "string" || sourceChainId.length === 0) {
    throw new Error("source_chain_id is required");
  }
  const bytes = Buffer.from(sourceChainId, "utf8");
  if (bytes.length > 32) throw new Error("source_chain_id must be <= 32 bytes");
  for (const b of bytes) {
    if (b > 0x7f) throw new Error("source_chain_id must be ASCII");
  }
  if (bytes.toString("utf8") !== sourceChainId) throw new Error("source_chain_id must be UTF-8 safe");
  return "0x" + bytes.toString("hex").padEnd(64, "0");
}

/**
 * Normalize either a BaaLS `StoredCheckpoint` response (`{checkpoint, signature, signer, digest}`)
 * or a flattened evidence entry into the canonical snake_case checkpoint fields.
 */
function normalizeCheckpoint(raw) {
  if (!raw || typeof raw !== "object") throw new Error("checkpoint entry must be an object");
  const c = raw.checkpoint && typeof raw.checkpoint === "object" ? raw.checkpoint : raw;
  const normalized = {
    source_chain_id: c.source_chain_id ?? c.sourceChainId,
    tip_height: asSafeInteger(c.tip_height ?? c.tipHeight, "tip_height"),
    tip_hash: assertHex32(c.tip_hash ?? c.tipHash, "tip_hash"),
    indexed_from_height: asSafeInteger(
      c.indexed_from_height ?? c.indexedFromHeight,
      "indexed_from_height"
    ),
    indexed_height: asSafeInteger(c.indexed_height ?? c.indexedHeight, "indexed_height"),
    activity_root: assertHex32(c.activity_root ?? c.activityRoot, "activity_root"),
    checkpoint_time: asSafeInteger(c.checkpoint_time ?? c.checkpointTime, "checkpoint_time"),
    nonce: asSafeInteger(c.nonce, "nonce"),
  };
  chainIdWord(normalized.source_chain_id);
  if (normalized.tip_height !== normalized.indexed_height) {
    throw new Error("tip_height must equal indexed_height");
  }
  if (normalized.indexed_from_height > normalized.indexed_height) {
    throw new Error("indexed_from_height is after indexed_height");
  }
  if (normalized.checkpoint_time <= 0) throw new Error("checkpoint_time must be positive");
  if (normalized.nonce <= 0) throw new Error("nonce must be positive");
  return normalized;
}

function checkpointDomain(chainId, verifyingContract) {
  const id = asSafeInteger(chainId, "chainId");
  return {
    name: CHECKPOINT_DOMAIN_NAME,
    version: CHECKPOINT_DOMAIN_VERSION,
    chainId: id,
    verifyingContract: assertAddress(verifyingContract, "verifyingContract"),
  };
}

function typedCheckpoint(checkpoint) {
  const c = normalizeCheckpoint(checkpoint);
  return {
    sourceChainId: chainIdWord(c.source_chain_id),
    tipHeight: c.tip_height,
    tipHash: c.tip_hash,
    indexedFromHeight: c.indexed_from_height,
    indexedHeight: c.indexed_height,
    activityRoot: c.activity_root,
    checkpointTime: c.checkpoint_time,
    nonce: c.nonce,
  };
}

function checkpointDigest(domain, checkpoint) {
  return ethers.TypedDataEncoder.hash(domain, CHECKPOINT_TYPES, typedCheckpoint(checkpoint));
}

function normalizeSignature(signature) {
  if (typeof signature !== "string" || !SIGNATURE_RE.test(signature)) {
    throw new Error("signature must be 0x-prefixed hex");
  }
  const bytes = ethers.getBytes(signature);
  if (bytes.length === 0 || bytes.length > MAX_SIGNATURE_BYTES) {
    throw new Error("signature length is out of range");
  }
  return ethers.hexlify(bytes);
}

/**
 * Verify a checkpoint signature for `signer`. When `provider` is present and the signer has
 * contract code, EIP-1271 is used; otherwise a 65-byte EOA signature is recovered from the
 * EIP-712 digest. Returns `{ ok, type, reason }`.
 */
async function verifyCheckpointSignature({ domain, checkpoint, signer, signature, provider }) {
  try {
    const expected = assertAddress(signer, "signer");
    const sig = normalizeSignature(signature);
    const typed = typedCheckpoint(checkpoint);
    const digest = ethers.TypedDataEncoder.hash(domain, CHECKPOINT_TYPES, typed);

    if (provider) {
      const code = await provider.getCode(expected);
      if (code && code !== "0x") {
        const iface = new ethers.Interface([
          "function isValidSignature(bytes32 digest, bytes signature) view returns (bytes4)",
        ]);
        const data = iface.encodeFunctionData("isValidSignature", [digest, sig]);
        try {
          const result = await provider.call({ to: expected, data });
          const [magic] = iface.decodeFunctionResult("isValidSignature", result);
          if (String(magic).toLowerCase() === EIP1271_MAGIC_VALUE) {
            return { ok: true, type: "eip1271", digest };
          }
          return { ok: false, type: "eip1271", digest, reason: `EIP-1271 returned ${magic}` };
        } catch (e) {
          return { ok: false, type: "eip1271", digest, reason: `EIP-1271 call failed: ${e.message}` };
        }
      }
    }

    const bytes = ethers.getBytes(sig);
    if (bytes.length !== 65) {
      return {
        ok: false,
        type: "eoa",
        digest,
        reason: `EOA signature must be 65 bytes, got ${bytes.length}`,
      };
    }
    const recovered = ethers.verifyTypedData(domain, CHECKPOINT_TYPES, typed, sig);
    if (ethers.getAddress(recovered) !== expected) {
      return {
        ok: false,
        type: "eoa",
        digest,
        reason: `signature recovers ${recovered}, expected ${expected}`,
      };
    }
    return { ok: true, type: "eoa", digest };
  } catch (e) {
    return { ok: false, type: "unknown", reason: e.message };
  }
}

async function loadSource(location) {
  if (/^https?:\/\//i.test(location)) {
    const resp = await fetch(location);
    if (!resp.ok) throw new Error(`fetch ${location} failed: HTTP ${resp.status}`);
    return resp.json();
  }
  return JSON.parse(fs.readFileSync(location, "utf8"));
}

/**
 * Verify one feed (`{operator, location, expectedSigner?}`), returning a flattened evidence entry.
 */
async function buildEvidenceEntry({ operator, location, expectedSigner, domain, provider }) {
  if (!operator || typeof operator !== "string") throw new Error("operator name is required");
  const raw = await loadSource(location);
  const checkpoint = normalizeCheckpoint(raw);
  if (typeof raw.signature !== "string") throw new Error(`${operator}: feed is missing signature`);
  const signature = normalizeSignature(raw.signature);
  const rawSigner = raw.signer;
  const signerSource = rawSigner || expectedSigner;
  const signer = assertAddress(signerSource, `${operator}: signer`);
  if (expectedSigner && ethers.getAddress(expectedSigner) !== signer) {
    throw new Error(`${operator}: feed signer ${signer} does not match expected ${expectedSigner}`);
  }
  if (rawSigner && expectedSigner && ethers.getAddress(rawSigner) !== ethers.getAddress(expectedSigner)) {
    throw new Error(`${operator}: feed signer mismatch`);
  }
  const computedDigest = checkpointDigest(domain, checkpoint);
  if (raw.digest !== undefined) {
    const given = normalizeSignature(raw.digest);
    if (given.toLowerCase() !== computedDigest.toLowerCase()) {
      throw new Error(`${operator}: feed digest ${given} does not match computed ${computedDigest}`);
    }
  }
  const verified = await verifyCheckpointSignature({
    domain,
    checkpoint,
    signer,
    signature,
    provider,
  });
  if (!verified.ok) throw new Error(`${operator}: signature invalid: ${verified.reason}`);
  return {
    operator,
    signer,
    ...checkpoint,
    signature,
    digest: computedDigest,
    signature_type: verified.type,
    verified: true,
    source: location,
  };
}

/** Compare entries and return the shared checkpoint fields, or throw on disagreement. */
function compareEntries(entries, { maxSkewSeconds = 900, requireFromGenesis = false } = {}) {
  if (!Array.isArray(entries) || entries.length < 2) {
    throw new Error("at least two indexer checkpoint entries are required");
  }
  const operators = new Set();
  const signers = new Set();
  let agreement = null;
  let minTime = Infinity;
  let maxTime = -Infinity;
  for (const entry of entries) {
    const operator = String(entry.operator || "").trim();
    if (!operator) throw new Error("each entry needs a non-empty operator");
    const opKey = operator.toLowerCase();
    if (operators.has(opKey)) throw new Error(`duplicate operator ${operator}`);
    operators.add(opKey);

    const signer = assertAddress(entry.signer, "signer").toLowerCase();
    if (signers.has(signer)) throw new Error(`duplicate signer ${entry.signer}`);
    signers.add(signer);

    const cp = normalizeCheckpoint(entry);
    const candidate = {
      source_chain_id: cp.source_chain_id,
      tip_height: cp.tip_height,
      tip_hash: cp.tip_hash,
      indexed_from_height: cp.indexed_from_height,
      indexed_height: cp.indexed_height,
      activity_root: cp.activity_root,
      checkpoint_time: cp.checkpoint_time,
      nonce: cp.nonce,
    };
    if (!agreement) {
      agreement = candidate;
    } else {
      const same =
        candidate.source_chain_id === agreement.source_chain_id &&
        candidate.tip_height === agreement.tip_height &&
        candidate.tip_hash === agreement.tip_hash &&
        candidate.indexed_from_height === agreement.indexed_from_height &&
        candidate.indexed_height === agreement.indexed_height &&
        candidate.activity_root === agreement.activity_root;
      if (!same) {
        throw new Error("indexers disagree on chain, tip, coverage, or activity_root");
      }
    }
    minTime = Math.min(minTime, cp.checkpoint_time);
    maxTime = Math.max(maxTime, cp.checkpoint_time);
  }
  if (maxTime - minTime > maxSkewSeconds) {
    throw new Error(
      `checkpoint timestamps differ by ${maxTime - minTime}s (limit ${maxSkewSeconds}s)`
    );
  }
  if (requireFromGenesis && agreement.indexed_from_height !== 0) {
    throw new Error(
      `production two-indexer evidence must cover from genesis height 0 ` +
        `(got indexed_from_height=${agreement.indexed_from_height})`
    );
  }
  return {
    source_chain_id: agreement.source_chain_id,
    tip_height: agreement.tip_height,
    tip_hash: agreement.tip_hash,
    indexed_from_height: agreement.indexed_from_height,
    indexed_height: agreement.indexed_height,
    activity_root: agreement.activity_root,
    timestamp_skew_seconds: maxTime - minTime,
  };
}

/**
 * Validate an evidence object (the JSON consumed by checkMainnetReadiness) against `domain`,
 * re-verifying every signature. Used by the fail-closed readiness checker so a stale or
 * hand-edited evidence file cannot pass.
 */
async function validateIndexerEvidence(
  data,
  { domain, provider, maxSkewSeconds = 900, requireFromGenesis = false }
) {
  const items = Array.isArray(data) ? data : data && data.checkpoints;
  if (!Array.isArray(items)) throw new Error("indexer evidence needs a checkpoints array");
  const verifiedItems = [];
  for (const item of items) {
    if (!item || typeof item !== "object") throw new Error("indexer entry must be an object");
    const cp = normalizeCheckpoint(item);
    if (typeof item.signature !== "string") {
      throw new Error(`indexer ${item.operator || "?"} entry is missing signature`);
    }
    const signer = assertAddress(item.signer, "signer");
    const computed = checkpointDigest(domain, cp);
    if (item.digest !== undefined) {
      const given = normalizeSignature(item.digest);
      if (given.toLowerCase() !== computed.toLowerCase()) {
        throw new Error(`indexer ${item.operator || "?"} digest does not match checkpoint`);
      }
    }
    const verified = await verifyCheckpointSignature({
      domain,
      checkpoint: cp,
      signer,
      signature: item.signature,
      provider,
    });
    if (!verified.ok) {
      throw new Error(`indexer ${item.operator || "?"} signature invalid: ${verified.reason}`);
    }
    if (item.verified === false) {
      throw new Error(`indexer ${item.operator || "?"} is marked unverified`);
    }
    verifiedItems.push({ ...item, ...cp });
  }
  const agreement = compareEntries(verifiedItems, { maxSkewSeconds, requireFromGenesis });
  return { agreement, entries: verifiedItems };
}

module.exports = {
  CHECKPOINT_DOMAIN_NAME,
  CHECKPOINT_DOMAIN_VERSION,
  CHECKPOINT_TYPES,
  EIP1271_MAGIC_VALUE,
  chainIdWord,
  normalizeCheckpoint,
  checkpointDomain,
  typedCheckpoint,
  checkpointDigest,
  verifyCheckpointSignature,
  buildEvidenceEntry,
  compareEntries,
  validateIndexerEvidence,
};
