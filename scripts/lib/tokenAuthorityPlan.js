"use strict";

/**
 * Plan builder for moving RESURGE token authority from the legacy timelock to the active one.
 *
 * Why this exists: the token's TIMELOCK_ROLE (the UUPS upgrade gate) and DEFAULT_ADMIN_ROLE are
 * held by the legacy timelock 0x65dd…D869 (60 s delay), not by the governance timelock, so the
 * live DAO cannot upgrade or re-role the token. Only the legacy governance can propose on the
 * legacy timelock, so the fix has to be executed from there.
 *
 * This module is pure: it builds the timelock batch and never sends anything, so it can be
 * unit-tested and dry-run safely. scripts/migrateTokenAuthority.js wires it to a live chain.
 *
 * Call order matters. `grantRole`/`revokeRole` on an AccessControl contract can only be called by
 * an address holding DEFAULT_ADMIN_ROLE at the moment of the call, so the executor must keep its
 * admin role until the last call:
 *   1. grant TIMELOCK_ROLE      → new timelock
 *   2. grant DEFAULT_ADMIN_ROLE → new timelock
 *   3. revoke TIMELOCK_ROLE     → legacy timelock
 *   4. revoke DEFAULT_ADMIN_ROLE→ legacy timelock   (last: this removes the executor's own power)
 */

/** bytes32(0) — OpenZeppelin's DEFAULT_ADMIN_ROLE. */
const DEFAULT_ADMIN_ROLE = "0x0000000000000000000000000000000000000000000000000000000000000000";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

function assertAddress(label, value) {
  if (typeof value !== "string" || !ADDRESS_RE.test(value)) {
    throw new Error(`${label} must be a 20-byte hex address, got "${value}"`);
  }
  return value;
}

function assertRole(label, value) {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error(`${label} must be a 32-byte hex role, got "${value}"`);
  }
  return value;
}

/**
 * @param {object} options
 * @param {string} options.tokenAddress      RESURGE token proxy.
 * @param {string} options.oldTimelock       Legacy timelock currently holding the roles.
 * @param {string} options.newTimelock       Governance timelock that must end up holding them.
 * @param {string} options.timelockRole      Value of ResurgeToken.TIMELOCK_ROLE().
 * @param {object} options.iface             ethers Interface for the token ABI.
 * @param {string} [options.pauserRole]      Optional PAUSER_ROLE to move at the same time.
 * @param {string} [options.pauserFrom]      Address currently holding PAUSER_ROLE (often an EOA).
 * @returns {{targets: string[], values: bigint[], calldatas: string[], calls: object[], description: string}}
 */
function buildTokenAuthorityPlan({
  tokenAddress,
  oldTimelock,
  newTimelock,
  timelockRole,
  iface,
  pauserRole,
  pauserFrom,
}) {
  const token = assertAddress("tokenAddress", tokenAddress);
  const oldTl = assertAddress("oldTimelock", oldTimelock);
  const newTl = assertAddress("newTimelock", newTimelock);
  const tlRole = assertRole("timelockRole", timelockRole);

  if (oldTl.toLowerCase() === newTl.toLowerCase()) {
    throw new Error("oldTimelock and newTimelock are the same address — nothing to migrate");
  }
  if (!iface || typeof iface.encodeFunctionData !== "function") {
    throw new Error("iface with encodeFunctionData is required");
  }

  const calls = [
    {
      fn: "grantRole",
      args: [tlRole, newTl],
      label: "grant TIMELOCK_ROLE to the governance timelock",
    },
    {
      fn: "grantRole",
      args: [DEFAULT_ADMIN_ROLE, newTl],
      label: "grant DEFAULT_ADMIN_ROLE to the governance timelock",
    },
    {
      fn: "revokeRole",
      args: [tlRole, oldTl],
      label: "revoke TIMELOCK_ROLE from the legacy timelock",
    },
    {
      fn: "revokeRole",
      args: [DEFAULT_ADMIN_ROLE, oldTl],
      label: "revoke DEFAULT_ADMIN_ROLE from the legacy timelock (last)",
    },
  ];

  if (pauserRole && pauserFrom) {
    const pRole = assertRole("pauserRole", pauserRole);
    const from = assertAddress("pauserFrom", pauserFrom);
    calls.push(
      {
        fn: "grantRole",
        args: [pRole, newTl],
        label: "grant PAUSER_ROLE to the governance timelock",
      },
      {
        fn: "revokeRole",
        args: [pRole, from],
        label: `revoke PAUSER_ROLE from ${from}`,
      }
    );
  }

  const targets = calls.map(() => token);
  const values = calls.map(() => 0n);
  const calldatas = calls.map((c) => iface.encodeFunctionData(c.fn, c.args));

  const description = [
    "# Move RESURGE token authority to the governance timelock",
    "",
    "ResurgeToken.TIMELOCK_ROLE (the UUPS upgrade gate) and DEFAULT_ADMIN_ROLE are still held",
    "by the legacy timelock, so the active DAO cannot upgrade or re-role the token. This",
    "proposal hands both roles to the governance timelock and removes them from the legacy one.",
    "",
    `Token:            ${token}`,
    `Legacy timelock:  ${oldTl}`,
    `New timelock:     ${newTl}`,
    "",
    "Calls (batch, in order):",
    ...calls.map((c, i) => `  ${i + 1}. ${c.fn}(${c.args.map(String).join(", ")}) — ${c.label}`),
    "",
    "The DEFAULT_ADMIN_ROLE revoke is deliberately last: it removes the executor's own admin",
    "power, which would break any later grant/revoke in the same batch.",
  ].join("\n");

  return { targets, values, calldatas, calls, description };
}

/** Short human-readable summary for logs. */
function formatPlan(plan) {
  return plan.calls
    .map((c, i) => `  ${i + 1}. ${c.label} → ${c.fn}(${c.args.join(", ")})`)
    .join("\n");
}

module.exports = { DEFAULT_ADMIN_ROLE, buildTokenAuthorityPlan, formatPlan };
