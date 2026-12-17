"use strict";

// Pure checks used by scripts/checkMainnetReadiness.js for evidence it used
// to leave to the operator: whether a multisig is canonical Safe code, every
// holder of the attested/relay mint roles, the attestation adoption
// transactions, and whether a deployed implementation still carries an entry
// point of the retired zk dormancy bounty. RPC reads stay in the script; these
// functions only decide.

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

// Entry points of the zk dormancy bounty, removed from the contracts on
// 2026-12-17. A live implementation that still has one of these selectors has
// not been upgraded to the code in this repository.
const RETIRED_BOUNTY_SELECTORS = {
  "submitZkDormancyClaim(bytes,bytes,string,uint64,uint64,uint64,(bytes32,bytes32,address,bytes32,bytes32,uint8,uint8,uint256,uint256,uint256,uint256))":
    "0x1898d91b",
  "submitZkDormancyClaimV2(bytes,bytes,(bytes32,string,uint64,uint64,uint64,address,uint64,uint64),(bytes32,uint64,bytes32,uint64,uint64,bytes32,uint64,uint64),bytes,(bytes32,bytes32,address,bytes32,bytes32,uint8,uint8,uint256,uint256,uint256,uint256))":
    "0x22122b81",
  "verifyAndMint(bytes,bytes,bytes32,string,uint64,uint64,uint64,address)": "0x9700547b",
};

/**
 * Selectors from `selectors` that the runtime code dispatches on. Solidity's
 * dispatcher compares the call's selector with a PUSH4 (0x63) of each external
 * function's selector, so a selector that never follows a PUSH4 is not an
 * entry point. Returns the matching selectors, lower-case.
 */
function exposedSelectors(runtimeCode, selectors) {
  const code = lower(runtimeCode).replace(/^0x/, "");
  const found = [];
  for (const sel of selectors) {
    const needle = `63${lower(sel).replace(/^0x/, "")}`;
    // Walk the code byte by byte so a match never starts mid-byte.
    for (let i = code.indexOf(needle); i !== -1; i = code.indexOf(needle, i + 1)) {
      if (i % 2 === 0) {
        found.push(lower(sel));
        break;
      }
    }
  }
  return found;
}

module.exports = {
  RETIRED_BOUNTY_SELECTORS,
  exposedSelectors,
  CANONICAL_SAFE_SINGLETONS,
  CANONICAL_SAFE_PROXY_CODE_HASHES,
  classifySafe,
  unexpectedRoleHolders,
  adoptionExecuted,
};
