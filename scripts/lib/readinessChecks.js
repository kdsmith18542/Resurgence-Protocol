"use strict";

// Pure checks used by scripts/checkMainnetReadiness.js for evidence it used
// to leave to the operator: the checkpoint Safe's code, every holder of the
// attested/relay mint roles, the attestation adoption transactions, and the
// guest ELF hash. RPC reads stay in the script; these functions only decide.

const crypto = require("crypto");

// Canonical Safe v1.4.1 deployment (safe-global/safe-deployments). The
// singletons are deployed through the deterministic deployment proxy, so the
// address and the code are the same on every chain; the hashes below were read
// on Arbitrum Sepolia on 2026-12-17. The proxy runtime is the one the canonical
// SafeProxyFactory 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67 embeds in
// proxyCreationCode(); it keeps the singleton in storage slot 0, so one hash
// covers every Safe proxy of that version. Supporting another Safe version is
// a deliberate change here, with its own hashes.
const CANONICAL_SAFE_SINGLETONS = {
  "0x41675c099f32341bf84bfc5382af534df5c7461a": {
    name: "Safe 1.4.1",
    version: "1.4.1",
    codeHash: "0x1fe2df852ba3299d6534ef416eefa406e56ced995bca886ab7a553e6d0c5e1c4",
  },
  "0x29fcb43b46531bca003ddc8fcb67ffe91900c762": {
    name: "SafeL2 1.4.1",
    version: "1.4.1",
    codeHash: "0xb1f926978a0f44a2c0ec8fe822418ae969bd8c3f18d61e5103100339894f81ff",
  },
};
const CANONICAL_SAFE_PROXY_CODE_HASHES = {
  "0xd7d408ebcd99b2b70be43e20253d6d92a8ea8fab29bd3be7f55b10032331fb4c": "SafeProxy 1.4.1",
};

const lower = (a) => String(a || "").toLowerCase();

/**
 * Whether a contract is a canonical Safe proxy running a canonical singleton.
 * Inputs: the proxy's runtime code hash, its storage slot 0 (the singleton
 * address, as a 32-byte word or address), the singleton's code hash and the
 * VERSION() the proxy reports. Returns { ok, reason | summary }.
 */
function classifySafe({ proxyCodeHash, slot0, singletonCodeHash, version }) {
  const proxyName = CANONICAL_SAFE_PROXY_CODE_HASHES[lower(proxyCodeHash)];
  if (!proxyName) {
    return { ok: false, reason: `runtime code ${proxyCodeHash} is not a canonical Safe proxy` };
  }
  const word = lower(slot0).replace(/^0x/, "").padStart(64, "0");
  if (!/^0{24}[0-9a-f]{40}$/.test(word)) {
    return { ok: false, reason: `storage slot 0 ${slot0} does not hold a singleton address` };
  }
  const singleton = `0x${word.slice(24)}`;
  const known = CANONICAL_SAFE_SINGLETONS[singleton];
  if (!known) return { ok: false, reason: `singleton ${singleton} is not a canonical Safe singleton` };
  if (lower(singletonCodeHash) !== known.codeHash) {
    return { ok: false, reason: `code at ${singleton} is not the canonical ${known.name} code` };
  }
  if (version !== known.version) {
    return { ok: false, reason: `VERSION() is ${version}, expected ${known.version} for ${known.name}` };
  }
  return { ok: true, summary: `${proxyName} -> ${known.name} singleton ${singleton}` };
}

/**
 * Holders that are not allowed to keep a role. `holders` lists the accounts
 * that still have the role; `allowed` the accounts that may (the timelock).
 */
function unexpectedRoleHolders(holders, allowed) {
  const ok = new Set(allowed.map(lower));
  return holders.filter((holder) => !ok.has(lower(holder)));
}

/**
 * Adoption evidence: at least one hash in the signoff must be a successful
 * transaction sent to governance or the timelock on this chain. `receipts`
 * maps each hash to its receipt (null when the hash is not a transaction here,
 * such as a proposal id). Returns { ok, executed, reason }.
 */
function adoptionExecuted(receipts, allowedTargets) {
  const targets = new Set(allowedTargets.map(lower));
  const executed = [];
  const notes = [];
  for (const [hash, receipt] of Object.entries(receipts)) {
    if (!receipt) {
      notes.push(`${hash.slice(0, 10)}… is not a transaction on this chain`);
    } else if (Number(receipt.status) !== 1) {
      notes.push(`${hash.slice(0, 10)}… reverted`);
    } else if (!targets.has(lower(receipt.to))) {
      notes.push(`${hash.slice(0, 10)}… was sent to ${receipt.to}, not governance or the timelock`);
    } else {
      executed.push(hash);
    }
  }
  if (executed.length === 0) {
    return {
      ok: false,
      executed,
      reason: `no signoff hash is a successful governance/timelock transaction (${notes.join("; ") || "no hashes"})`,
    };
  }
  return { ok: true, executed };
}

/** `key=value` lines of an sp1-elf VKEY file. */
function parseVkeyFile(text) {
  const out = {};
  for (const line of String(text).split(/\r?\n/)) {
    const m = /^\s*([a-z0-9_]+)\s*=\s*(\S+)/i.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

/**
 * The guest ELF must hash to the verifier manifest's guestElfSha256, and a
 * VKEY file next to it (when given) must name the same hash and program id.
 */
function checkGuestElf({ elfBytes, manifest, vkeyText }) {
  const expected = lower(manifest && manifest.guestElfSha256).replace(/^0x/, "");
  if (!/^[0-9a-f]{64}$/.test(expected)) {
    return { ok: false, reason: "verifier manifest has no guestElfSha256" };
  }
  const actual = crypto.createHash("sha256").update(elfBytes).digest("hex");
  if (actual !== expected) {
    return { ok: false, reason: `guest ELF sha256 ${actual} != manifest guestElfSha256 ${expected}` };
  }
  if (vkeyText !== undefined) {
    const vkey = parseVkeyFile(vkeyText);
    if (lower(vkey.elf_sha256).replace(/^0x/, "") !== expected) {
      return { ok: false, reason: `VKEY elf_sha256 ${vkey.elf_sha256} != ${expected}` };
    }
    if (manifest.programIdV2 && lower(vkey.program_id) !== lower(manifest.programIdV2)) {
      return { ok: false, reason: `VKEY program_id ${vkey.program_id} != manifest programIdV2 ${manifest.programIdV2}` };
    }
  }
  return { ok: true, sha256: actual };
}

module.exports = {
  CANONICAL_SAFE_SINGLETONS,
  CANONICAL_SAFE_PROXY_CODE_HASHES,
  classifySafe,
  unexpectedRoleHolders,
  adoptionExecuted,
  parseVkeyFile,
  checkGuestElf,
};
