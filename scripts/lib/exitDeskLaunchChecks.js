"use strict";

/**
 * Preflight for the exit desk launch values against live chain state.
 *
 * docs/exit-desk-launch-values.md tells the reader to "check again before use" for the Arbitrum
 * addresses, and every USD amount in scripts/exitDesk/params.arbitrum.js is hard-coded assuming
 * 6-decimal USDC. A single wrong address or a decimals mix-up would be silently mispriced at
 * deploy time, so the values are checked against the real chain before anything is sent.
 *
 * The comparison logic here is pure: the caller resolves facts (code presence, decimals, symbol,
 * router factory) and passes them in, so this can be unit-tested without a network.
 */

/** Values asserted against the chain for each supported deployment. */
const CANONICAL = {
  42161: {
    priceToken: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", // Circle native USDC on Arbitrum One
    usdcBridged: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8", // bridged USDC.e
    weth: "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
    uniswapV3Factory: "0x1F98431c8aD98523631AE4a59f267346ea31F984",
    priceTokenDecimals: 6,
  },
};

const same = (a, b) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();

/**
 * Human amount (as a decimal string) in base units for a token with `decimals`.
 * @param {string} amount e.g. "0.01"
 * @param {number} decimals
 * @returns {bigint}
 */
function units(amount, decimals) {
  const [whole, frac = ""] = String(amount).split(".");
  const padded = (frac + "0".repeat(decimals)).slice(0, decimals);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(padded === "" ? "0" : padded);
}

/**
 * @param {object} params the exit desk params module
 * @param {object} facts resolved chain facts
 * @returns {{findings: {id: string, severity: "error"|"warn", ok: boolean, message: string}[], ok: boolean, errors: number, warnings: number}}
 */
function evaluateLaunchValueChecks(params, facts) {
  const findings = [];
  const add = (id, severity, ok, message) => findings.push({ id, severity, ok, message });

  const chainId = Number(params.chainId);
  const canon = CANONICAL[chainId];

  // ---- price token ----
  const pt = facts?.priceToken || {};
  add("priceToken.code", "error", pt.hasCode === true, `price token ${params.priceToken} must be a contract`);
  if (canon) {
    add(
      "priceToken.address",
      "error",
      same(params.priceToken, canon.priceToken),
      `price token must be Circle native USDC ${canon.priceToken} (got ${params.priceToken})`
    );
  }
  const ptDecimals = Number(pt.decimals);
  add(
    "priceToken.decimals",
    "error",
    ptDecimals === (canon?.priceTokenDecimals ?? 6),
    `price token decimals must be ${canon?.priceTokenDecimals ?? 6} (got ${pt.decimals}); every USD amount assumes that`
  );

  // ---- bridged USDC (forbidden only, never used for pricing) ----
  const bridged = facts?.usdcBridged || {};
  add("usdcBridged.code", "error", bridged.hasCode === true, `bridged USDC ${params.usdcBridged} must be a contract`);
  if (canon) {
    add(
      "usdcBridged.address",
      "error",
      same(params.usdcBridged, canon.usdcBridged),
      `bridged USDC must be ${canon.usdcBridged} (got ${params.usdcBridged})`
    );
    add(
      "usdcBridged.distinct",
      "error",
      !same(params.usdcBridged, params.priceToken),
      "bridged USDC and the price token must differ; only Circle native USDC is used for pricing"
    );
  }

  // ---- WETH (forbidden only) ----
  const weth = facts?.weth || {};
  add("weth.code", "error", weth.hasCode === true, `WETH ${params.inputs?.weth} must be a contract`);
  if (canon) {
    add(
      "weth.address",
      "error",
      same(params.inputs?.weth, canon.weth),
      `WETH on this chain must be ${canon.weth} (got ${params.inputs?.weth})`
    );
  }
  if (weth.symbol !== undefined) {
    add("weth.symbol", "warn", String(weth.symbol).toUpperCase() === "WETH", `WETH symbol should be "WETH" (got "${weth.symbol}")`);
  }

  // ---- RESURGE token ----
  const resurge = facts?.resurge || {};
  add("resurge.code", "error", resurge.hasCode === true, `RESURGE token ${params.inputs?.resurgeToken} must be a contract`);
  if (resurge.decimals !== undefined) {
    add("resurge.decimals", "warn", Number(resurge.decimals) === 18, `RESURGE decimals expected to be 18 (got ${resurge.decimals})`);
  }
  for (const [label, other] of [
    ["price token", params.priceToken],
    ["bridged USDC", params.usdcBridged],
    ["WETH", params.inputs?.weth],
  ]) {
    add(
      `resurge.distinct.${label}`,
      "error",
      !same(params.inputs?.resurgeToken, other),
      `RESURGE must not be the ${label}`
    );
  }

  // ---- swap router identity ----
  const router = facts?.router || {};
  add("router.code", "error", router.hasCode === true, `swap router ${params.buyback?.swapRouter02} must be a contract`);
  if (canon) {
    add(
      "router.factory",
      "error",
      same(router.factory, canon.uniswapV3Factory),
      `swap router factory() must be Uniswap V3 ${canon.uniswapV3Factory} (got ${router.factory}); ` +
      "this is the check that the router is really Uniswap"
    );
  }

  // ---- sanctions oracle ----
  const sanctionsAddr = params.inputs?.sanctionsList;
  if (sanctionsAddr === "none") {
    add(
      "sanctions.none",
      "warn",
      true,
      "no sanctions oracle configured — docs/exit-desk-launch-values.md requires a written decision for that"
    );
  } else {
    const s = facts?.sanctions || {};
    add("sanctions.code", "error", s.hasCode === true, `sanctions oracle ${sanctionsAddr} must be a contract`);
    add(
      "sanctions.interface",
      "error",
      s.hasIsSanctioned === true,
      `sanctions oracle ${sanctionsAddr} must expose isSanctioned(address)`
    );
  }

  // ---- role holders must be contracts ----
  for (const [key, id, severity, why] of [
    ["timelock", "input.timelock", "error", "the timelock must be a TimelockController contract"],
    ["guardian", "input.guardian", "error", "the guardian must be a multisig smart account, not an EOA"],
    ["treasury", "input.treasury", "error", "the treasury must be a multisig smart account, not an EOA"],
  ]) {
    const addr = params.inputs?.[key];
    if (!addr) continue;
    const hasCode = facts?.[key]?.hasCode === true;
    add(id, severity, hasCode, `${why} (got ${addr}${hasCode ? "" : ", which has no code"})`);
  }

  // ---- amounts must match the documented launch values in the real decimals ----
  const d = ptDecimals;
  if (Number.isFinite(d) && d > 0) {
    add(
      "value.pricePerLot",
      "error",
      params.pricePerLot === units("0.01", d),
      `pricePerLot should be $0.01 = ${units("0.01", d)} base units (got ${params.pricePerLot})`
    );
    add(
      "value.maxPricePerLot",
      "error",
      params.maxPricePerLot === units("1", d),
      `maxPricePerLot should be $1 = ${units("1", d)} base units (got ${params.maxPricePerLot})`
    );
    const usdcFees = params.fees?.usdc || {};
    add(
      "value.firstTokenFee",
      "error",
      usdcFees.firstTokenFee === units("3", d),
      `firstTokenFee should be $3 = ${units("3", d)} base units (got ${usdcFees.firstTokenFee})`
    );
    add(
      "value.extraTokenFee",
      "error",
      usdcFees.extraTokenFee === units("1", d),
      `extraTokenFee should be $1 = ${units("1", d)} base units (got ${usdcFees.extraTokenFee})`
    );
    add(
      "value.maxFee",
      "error",
      usdcFees.maxFee === units("10", d),
      `maxFee should be $10 = ${units("10", d)} base units (got ${usdcFees.maxFee})`
    );
    add(
      "value.initialFloat",
      "error",
      params.initialFloat === units("100", d),
      `initialFloat should be $100 = ${units("100", d)} base units (got ${params.initialFloat})`
    );
    add(
      "value.antiFarming",
      "error",
      typeof usdcFees.firstTokenFee === "bigint" && usdcFees.firstTokenFee > params.pricePerLot,
      "the fee must exceed the price, otherwise selling to the desk is profitable"
    );
  }

  const ethFees = params.fees?.eth || {};
  for (const [key, expected] of [
    ["firstTokenFee", "0.002"],
    ["extraTokenFee", "0.0007"],
    ["maxFee", "0.007"],
  ]) {
    add(
      `value.eth.${key}`,
      "error",
      ethFees[key] === units(expected, 18),
      `ETH ${key} should be ${expected} = ${units(expected, 18)} wei (got ${ethFees[key]})`
    );
  }

  const errors = findings.filter((f) => !f.ok && f.severity === "error").length;
  const warnings = findings.filter((f) => !f.ok && f.severity === "warn").length;
  return { findings, ok: errors === 0, errors, warnings };
}

module.exports = { CANONICAL, units, evaluateLaunchValueChecks };
