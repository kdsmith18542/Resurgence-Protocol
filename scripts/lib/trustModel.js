"use strict";

/**
 * Post-deployment trust-model verification.
 *
 * The testnet ended up with `ResurgeToken.TIMELOCK_ROLE` and `DEFAULT_ADMIN_ROLE` on a legacy
 * 60-second timelock while the deploy script believed it had handed everything to the governance
 * timelock (see docs/role-check.md). A deploy that silently produces the wrong role layout is the
 * root cause, so every deploy now has to prove the final state instead of assuming it.
 *
 * This module reads the live role state, checks that
 *   1. each privileged role really is held by the governance timelock,
 *   2. the governance timelock is a contract (not an EOA), and
 *   3. the deployer EOA kept none of the privileged roles,
 * and returns the violations instead of throwing, so callers decide (deploy scripts throw).
 */

/**
 * @typedef {object} RoleProbe
 * @property {string} label        Human-readable contract label.
 * @property {object} contract     ethers Contract with the role getter.
 * @property {string} roleName     Name of the bytes32 role constant on the contract.
 */

/**
 * @param {object} options
 * @param {RoleProbe[]} options.probes     Roles that must end up on the timelock.
 * @param {string} options.timelockAddress Governance timelock that must hold every probed role.
 * @param {string} options.deployerAddress Deployer EOA that must hold none of them.
 * @param {(address: string) => Promise<string>} options.getCode Code lookup, for the EOA check.
 * @returns {Promise<{ok: boolean, violations: string[], checked: number}>}
 */
async function verifyTrustModel({ probes, timelockAddress, deployerAddress, getCode }) {
  if (!Array.isArray(probes) || probes.length === 0) {
    throw new Error("verifyTrustModel needs at least one role probe");
  }
  if (!timelockAddress || !deployerAddress) {
    throw new Error("verifyTrustModel needs both timelockAddress and deployerAddress");
  }

  const violations = [];
  let checked = 0;

  const timelockCode = await getCode(timelockAddress);
  if (timelockCode === "0x") {
    violations.push(`the configured timelock ${timelockAddress} has no code (it is an EOA)`);
  }

  const deployerLower = deployerAddress.toLowerCase();
  const timelockLower = timelockAddress.toLowerCase();
  if (deployerLower === timelockLower) {
    violations.push("timelock and deployer are the same address");
  }

  for (const probe of probes) {
    const roleHash = await probe.contract[probe.roleName]();
    checked += 1;

    const onTimelock = await probe.contract.hasRole(roleHash, timelockAddress);
    const onDeployer = await probe.contract.hasRole(roleHash, deployerAddress);

    if (!onTimelock) {
      violations.push(`${probe.label}.${probe.roleName} is NOT held by the timelock ${timelockAddress}`);
    }
    if (onDeployer) {
      violations.push(`${probe.label}.${probe.roleName} is still held by the deployer EOA ${deployerAddress}`);
    }
  }

  return { ok: violations.length === 0, violations, checked };
}

/** Throws when the trust model is not satisfied. */
async function assertTrustModel(options) {
  const result = await verifyTrustModel(options);
  if (!result.ok) {
    throw new Error(
      `Post-deployment trust model violated (${result.violations.length} issue(s)):\n` +
      result.violations.map((v) => `  - ${v}`).join("\n") +
      `\nFix the roles before announcing the deployment; see docs/role-check.md.`
    );
  }
  return result;
}

module.exports = { verifyTrustModel, assertTrustModel };
