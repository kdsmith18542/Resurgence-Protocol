"use strict";

/**
 * Guards for governance scripts that carry testnet default addresses.
 * On mainnet, every target address must be supplied explicitly and be a valid non-zero address;
 * silently falling back to a testnet default on a mainnet network would be a costly mistake.
 */

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS_RE = /^0x0{40}$/i;

function assertNotMainnet({ mainnet, script, reason }) {
  if (!script) throw new Error("script name is required");
  if (mainnet) {
    throw new Error(
      `Refusing mainnet: ${script} is testnet-only${reason ? ` (${reason})` : ""}`
    );
  }
  return true;
}

function requireMainnetEnvAddresses({ mainnet, env = process.env, keys }) {
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new Error("keys must be a non-empty array of environment variable names");
  }
  if (!mainnet) return {};
  const problems = [];
  const result = {};
  for (const key of keys) {
    const value = env[key];
    if (typeof value !== "string" || value.trim() === "") {
      problems.push(`${key} (missing)`);
      continue;
    }
    const trimmed = value.trim();
    if (!ADDRESS_RE.test(trimmed) || ZERO_ADDRESS_RE.test(trimmed)) {
      problems.push(`${key} (invalid address)`);
      continue;
    }
    result[key] = trimmed;
  }
  if (problems.length > 0) {
    throw new Error(
      `Refusing mainnet: set explicit, valid production address env var(s): ${problems.join(", ")}`
    );
  }
  return result;
}

module.exports = { assertNotMainnet, requireMainnetEnvAddresses };
