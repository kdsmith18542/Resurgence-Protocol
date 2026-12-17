"use strict";

// OpenZeppelin Hardhat upgrade manifests are what scripts/checkUpgrades.js reads
// for storage-compatibility checks. A proxy deployed outside the plugin has no
// entry there, so this helper lets deploy scripts fail loudly if the manifest
// was not written (or not kept) for the deployed contracts.

const fs = require("fs");
const path = require("path");

const lower = (value) => String(value || "").toLowerCase();

/** Contract names that appear in a manifest's recorded impl layouts. */
function layoutContractNames(manifest) {
  const names = new Set();
  for (const impl of Object.values((manifest && manifest.impls) || {})) {
    for (const entry of (impl && impl.layout && impl.layout.storage) || []) {
      if (entry && entry.contract) names.add(entry.contract);
    }
  }
  return names;
}

/**
 * Whether a manifest records every expected proxy address and the storage
 * layout for each expected contract name.
 *
 * @param {object} manifest parsed .openzeppelin/*.json
 * @param {Array<{name: string, address: string}>} expected
 * @returns {{ok: boolean, missing: string[]}}
 */
function manifestCovers(manifest, expected) {
  const proxies = Array.isArray(manifest && manifest.proxies) ? manifest.proxies : [];
  const proxyAddresses = new Set(proxies.map((proxy) => lower(proxy && proxy.address)));
  const contracts = layoutContractNames(manifest);
  const missing = [];
  for (const { name, address } of expected) {
    if (!proxyAddresses.has(lower(address))) {
      missing.push(`${name} proxy ${address} is not in manifest.proxies`);
    }
    if (!contracts.has(name)) {
      missing.push(`${name} storage layout is not in manifest.impls`);
    }
  }
  return { ok: missing.length === 0, missing };
}

/**
 * Search all manifests in `manifestDir` for one that covers every expected
 * contract. Returns the best (fewest missing) candidate when none do.
 *
 * @param {string} manifestDir
 * @param {Array<{name: string, address: string}>} expected
 * @returns {{ok: boolean, file: string|null, missing: string[]}}
 */
function findManifestCovering(manifestDir, expected) {
  if (!fs.existsSync(manifestDir)) {
    return { ok: false, file: null, missing: [`manifest directory not found: ${manifestDir}`] };
  }
  const files = fs.readdirSync(manifestDir).filter((file) => file.endsWith(".json")).sort();
  let best = null;
  for (const file of files) {
    let data;
    try {
      data = JSON.parse(fs.readFileSync(path.join(manifestDir, file), "utf8"));
    } catch (err) {
      continue;
    }
    const result = manifestCovers(data, expected);
    if (result.ok) return { ok: true, file, missing: [] };
    if (!best || result.missing.length < best.missing.length) {
      best = { ok: false, file, missing: result.missing };
    }
  }
  return best || { ok: false, file: null, missing: ["no OpenZeppelin manifest JSON files found"] };
}

module.exports = {
  layoutContractNames,
  manifestCovers,
  findManifestCovering,
};
