"use strict";

/**
 * Plan builder for revoking leftover deployer/service EOA roles found by scripts/checkRoles.js.
 *
 * Findings this batch addresses (see docs/role-check.md):
 *   - the active CrossChainReceiver v2 still grants DEFAULT_ADMIN_ROLE, TIMELOCK_ROLE and
 *     EMERGENCY_PAUSER to the deployer EOA as well as to the timelock (the constructor grants
 *     both, and the renounce step was missed for this deployment);
 *   - RewardDistributor still grants DORMANCY_ORACLE_ROLE to the BaaLS EVMSubmitter, but
 *     submitDormancyProof() always reverts, so the grant is dead weight on the role surface.
 *
 * Every call is aimed at a contract whose TIMELOCK_ROLE / DEFAULT_ADMIN_ROLE the hub timelock
 * already holds, so the current governance can execute this batch directly.
 *
 * Pure by design: builds calldata and never sends, so it can be unit-tested and dry-run.
 */

const DEFAULT_ADMIN_ROLE = "0x0000000000000000000000000000000000000000000000000000000000000000";

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ROLE_RE = /^0x[0-9a-fA-F]{64}$/;

function assertAddress(label, value) {
  if (typeof value !== "string" || !ADDRESS_RE.test(value)) {
    throw new Error(`${label} must be a 20-byte hex address, got "${value}"`);
  }
  return value;
}

function assertRole(label, value) {
  if (typeof value !== "string" || !ROLE_RE.test(value)) {
    throw new Error(`${label} must be a 32-byte hex role, got "${value}"`);
  }
  return value;
}

/**
 * @param {object} options
 * @param {{address: string, iface: object}} options.receiver      CrossChainReceiver (active).
 * @param {{address: string, iface: object}} options.distributor   RewardDistributor.
 * @param {string} options.deployerEoa                             EOA that must lose its roles.
 * @param {string} options.dormancyOracleEoa                       EOA holding the dead dormancy role.
 * @param {object} options.roles                                   Role hashes read from the contracts.
 * @param {string} options.roles.receiverTimelock
 * @param {string} options.roles.receiverPauser
 * @param {string} options.roles.distributorDormancy
 * @param {boolean} [options.revokeEmergencyPauser=true]
 * @param {string|null} [options.emergencyPauserReplacement=null]  Multisig to receive the pause role.
 * @param {boolean} [options.revokeDormancyOracle=true]
 * @returns {{targets: string[], values: bigint[], calldatas: string[], calls: object[], description: string}}
 */
function buildDeployerRoleRevocationPlan({
  receiver,
  distributor,
  deployerEoa,
  dormancyOracleEoa,
  roles,
  revokeEmergencyPauser = true,
  emergencyPauserReplacement = null,
  revokeDormancyOracle = true,
}) {
  const receiverAddress = assertAddress("receiver.address", receiver?.address);
  const distributorAddress = assertAddress("distributor.address", distributor?.address);
  const deployer = assertAddress("deployerEoa", deployerEoa);
  const oracle = assertAddress("dormancyOracleEoa", dormancyOracleEoa);

  if (!receiver?.iface || typeof receiver.iface.encodeFunctionData !== "function") {
    throw new Error("receiver.iface with encodeFunctionData is required");
  }
  if (!distributor?.iface || typeof distributor.iface.encodeFunctionData !== "function") {
    throw new Error("distributor.iface with encodeFunctionData is required");
  }

  const receiverTimelock = assertRole("roles.receiverTimelock", roles?.receiverTimelock);
  const receiverPauser = assertRole("roles.receiverPauser", roles?.receiverPauser);
  const distributorDormancy = assertRole("roles.distributorDormancy", roles?.distributorDormancy);

  const calls = [];

  // Grant the replacement pause role BEFORE revoking the EOA's, so the receiver is never unpausable.
  if (revokeEmergencyPauser && emergencyPauserReplacement) {
    const replacement = assertAddress("emergencyPauserReplacement", emergencyPauserReplacement);
    calls.push({
      target: receiverAddress,
      iface: receiver.iface,
      fn: "grantRole",
      args: [receiverPauser, replacement],
      label: `grant EMERGENCY_PAUSER on the receiver to ${replacement}`,
    });
  }

  calls.push({
    target: receiverAddress,
    iface: receiver.iface,
    fn: "revokeRole",
    args: [receiverTimelock, deployer],
    label: `revoke TIMELOCK_ROLE on the receiver from the deployer EOA ${deployer}`,
  });
  calls.push({
    target: receiverAddress,
    iface: receiver.iface,
    fn: "revokeRole",
    args: [DEFAULT_ADMIN_ROLE, deployer],
    label: `revoke DEFAULT_ADMIN_ROLE on the receiver from the deployer EOA ${deployer}`,
  });

  if (revokeEmergencyPauser) {
    calls.push({
      target: receiverAddress,
      iface: receiver.iface,
      fn: "revokeRole",
      args: [receiverPauser, deployer],
      label: `revoke EMERGENCY_PAUSER on the receiver from the deployer EOA ${deployer}`,
    });
  }

  if (revokeDormancyOracle) {
    calls.push({
      target: distributorAddress,
      iface: distributor.iface,
      fn: "revokeRole",
      args: [distributorDormancy, oracle],
      label: `revoke the dead DORMANCY_ORACLE_ROLE on the distributor from ${oracle}`,
    });
  }

  const targets = calls.map((c) => c.target);
  const values = calls.map(() => 0n);
  const calldatas = calls.map((c) => c.iface.encodeFunctionData(c.fn, c.args));

  const description = [
    "# Revoke leftover EOA roles found by the role check",
    "",
    "The role review in docs/role-check.md found:",
    "  - the active CrossChainReceiver still grants the deployer EOA its admin, timelock and",
    "    emergency-pause roles (the constructor grants both the timelock and msg.sender, and the",
    "    renounce step was missed for this deployment);",
    "  - RewardDistributor still grants DORMANCY_ORACLE_ROLE, whose only consumer",
    "    submitDormancyProof() always reverts.",
    "",
    `Receiver:     ${receiverAddress}`,
    `Distributor:  ${distributorAddress}`,
    `Deployer EOA: ${deployer}`,
    `Dormancy oracle EOA: ${oracle}`,
    "",
    "Calls (batch, in order):",
    ...calls.map((c, i) => `  ${i + 1}. ${c.fn}(${c.args.map(String).join(", ")}) → ${c.target} — ${c.label}`),
    "",
    "Any replacement pause role is granted before the deployer's is revoked, so the receiver is",
    "never left without an emergency pauser.",
  ].join("\n");

  return { targets, values, calldatas, calls, description };
}

function formatPlan(plan) {
  return plan.calls
    .map((c, i) => `  ${i + 1}. ${c.label}\n       → ${c.target} ${c.fn}(${c.args.join(", ")})`)
    .join("\n");
}

module.exports = { DEFAULT_ADMIN_ROLE, buildDeployerRoleRevocationPlan, formatPlan };
