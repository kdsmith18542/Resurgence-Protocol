"use strict";

/**
 * Exit desk deploy plan and launch-parameter validation.
 *
 * Why this exists: the desk's launch values lived in scripts/exitDesk/params.arbitrum.js but
 * nothing consumed them, so the documented guarantee that RESURGE, bridged USDC and WETH can
 * never be listed was only an intention — DeadTokenRegistry takes the forbidden list as an
 * initialize() argument, and nothing built it. The independent review (docs/exit-desk-review.md)
 * also found that several "protect the seller" properties are launch values, not contract
 * invariants, and that a few governance footguns (price 0, zero day cap, price >= fee) are
 * accepted by the contracts.
 *
 * This module turns those into deploy-time errors and builds the forbidden list. It is pure so
 * it can be unit-tested and dry-run without a chain.
 */

const MAX_ITEMS_HARD_CAP = 50; // ExitDesk's hard cap on items per sale
const MAX_SLIPPAGE_HARD_CAP_BPS = 500; // BuybackBurner's hard cap (5%)
const MAX_BPS = 10_000;

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO = "0x0000000000000000000000000000000000000000";

const isAddress = (v) => typeof v === "string" && ADDRESS_RE.test(v) && v !== ZERO;

/**
 * The tokens that must never be listable: RESURGE itself, the price token, bridged USDC and WETH.
 * The registry refuses anything in this list, and it is fixed at initialization.
 *
 * @param {object} params params module (scripts/exitDesk/params.arbitrum.js)
 * @returns {{tokens: string[], problems: string[]}}
 */
function buildForbiddenTokens(params) {
  const problems = [];
  const entries = [
    ["RESURGE token", params?.inputs?.resurgeToken],
    ["price token", params?.priceToken],
    ["bridged USDC", params?.usdcBridged],
    ["WETH", params?.inputs?.weth],
  ];

  const tokens = [];
  const seen = new Set();
  for (const [label, value] of entries) {
    if (!isAddress(value)) {
      problems.push(`forbidden token "${label}" is missing or not a valid address (got ${value})`);
      continue;
    }
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tokens.push(value);
  }

  if (tokens.length < 4 && problems.length === 0) {
    problems.push("the forbidden list must contain four distinct tokens");
  }

  return { tokens, problems };
}

/**
 * Validate the launch values before anything is deployed. Everything here is a property the
 * contracts do NOT enforce, so it has to be checked at deploy time.
 *
 * @param {object} params
 * @param {{requireInputs?: boolean}} [options]
 * @returns {string[]} problems (empty means good to go)
 */
function validateLaunchParams(params, { requireInputs = true } = {}) {
  const problems = [];

  if (!params || typeof params !== "object") return ["params object is required"];

  // Price.
  const price = params.pricePerLot;
  const maxPrice = params.maxPricePerLot;
  if (typeof price !== "bigint" || price <= 0n) {
    problems.push("pricePerLot must be greater than 0 (a zero price hands tokens out for just a fee)");
  }
  if (typeof maxPrice !== "bigint" || maxPrice <= 0n) {
    problems.push("maxPricePerLot must be greater than 0");
  }
  if (typeof price === "bigint" && typeof maxPrice === "bigint" && price > maxPrice) {
    problems.push("pricePerLot must not exceed maxPricePerLot (the contract rejects this)");
  }

  // Fees.
  const fees = params.fees || {};
  for (const [asset, fee] of Object.entries(fees)) {
    if (!fee) continue;
    if (typeof fee.firstTokenFee !== "bigint" || fee.firstTokenFee <= 0n) {
      problems.push(`${asset}: firstTokenFee must be greater than 0`);
    }
    if (typeof fee.extraTokenFee !== "bigint" || fee.extraTokenFee <= 0n) {
      problems.push(`${asset}: extraTokenFee must be greater than 0`);
    }
    if (typeof fee.maxFee !== "bigint" || fee.maxFee <= 0n) {
      problems.push(`${asset}: maxFee must be greater than 0`);
    }
    if (typeof fee.maxFee === "bigint" && typeof fee.firstTokenFee === "bigint" && fee.firstTokenFee > fee.maxFee) {
      problems.push(`${asset}: firstTokenFee must not exceed maxFee`);
    }
    // The anti-farming property: a sale must always cost more than it pays out.
    if (typeof fee.firstTokenFee === "bigint" && typeof price === "bigint" && fee.firstTokenFee <= price) {
      problems.push(
        `${asset}: firstTokenFee (${fee.firstTokenFee}) must be strictly greater than pricePerLot (${price}); ` +
        "otherwise selling to the desk is profitable and drains the float"
      );
    }
  }

  // Split and limits.
  if (typeof params.burnBps !== "number" || params.burnBps < 0 || params.burnBps > MAX_BPS) {
    problems.push(`burnBps must be between 0 and ${MAX_BPS}`);
  }
  if (!Number.isInteger(params.maxItemsPerSale) || params.maxItemsPerSale <= 0) {
    problems.push("maxItemsPerSale must be a positive integer");
  } else if (params.maxItemsPerSale > MAX_ITEMS_HARD_CAP) {
    problems.push(`maxItemsPerSale must not exceed the contract's hard cap of ${MAX_ITEMS_HARD_CAP}`);
  }
  if (!Number.isInteger(params.maxLotsPerTokenPerDay) || params.maxLotsPerTokenPerDay <= 0) {
    problems.push("maxLotsPerTokenPerDay must be positive (0 rejects every sale until governance retunes it)");
  }

  // Buyback limits.
  const bb = params.buyback || {};
  for (const asset of ["usdc", "eth"]) {
    const cfg = bb[asset];
    if (!cfg) continue;
    if (typeof cfg.maxAmountPerBuy !== "bigint" || cfg.maxAmountPerBuy <= 0n) {
      problems.push(`buyback.${asset}.maxAmountPerBuy must be greater than 0`);
    }
    if (!Number.isInteger(cfg.minInterval) || cfg.minInterval <= 0) {
      problems.push(`buyback.${asset}.minInterval must be a positive integer number of seconds`);
    }
    if (!Number.isInteger(cfg.maxSlippageBps) || cfg.maxSlippageBps < 0 || cfg.maxSlippageBps > MAX_SLIPPAGE_HARD_CAP_BPS) {
      problems.push(`buyback.${asset}.maxSlippageBps must be between 0 and ${MAX_SLIPPAGE_HARD_CAP_BPS}`);
    }
  }

  // Float must cover at least one sale.
  if (typeof params.initialFloat === "bigint" && typeof price === "bigint" && params.initialFloat < price) {
    problems.push("initialFloat is smaller than pricePerLot, so the desk cannot pay even one sale");
  }

  // Timelock floor (TODO.md Phase B).
  if (!Number.isInteger(params.timelockMinDelay) || params.timelockMinDelay < 2 * 24 * 60 * 60) {
    problems.push("timelockMinDelay must be at least 2 days");
  }

  // Forbidden list — the guarantee the review found unwired.
  const forbidden = buildForbiddenTokens(params);
  problems.push(...forbidden.problems);

  // Deploy-time address inputs.
  if (requireInputs) {
    const missing = Object.entries(params.inputs || {})
      .filter(([, v]) => !v)
      .map(([k]) => k);
    if (missing.length) {
      problems.push(`deploy inputs missing: ${missing.join(", ")} (read from the EXIT_DESK_* environment variables)`);
    } else {
      for (const key of ["timelock", "guardian", "treasury"]) {
        const value = params.inputs[key];
        if (value !== "none" && !isAddress(value)) {
          problems.push(`inputs.${key} is not a valid address (got ${value})`);
        }
      }
      if (params.inputs.sanctionsList !== "none" && !isAddress(params.inputs.sanctionsList)) {
        problems.push('inputs.sanctionsList must be a valid address or the literal string "none"');
      }
    }
  }

  return problems;
}

/**
 * Ordered deployment steps, so the script and a reviewer see the same sequence.
 * @param {object} params
 * @param {object} addresses resolved non-zero addresses for the four proxies
 */
function buildDeploySteps(params, addresses) {
  const forbidden = buildForbiddenTokens(params).tokens;
  return [
    { step: 1, action: "deploy DeadTokenRegistry", note: `forbidden=[${forbidden.join(", ")}]` },
    { step: 2, action: "deploy DeskVault", note: `timelock ${addresses?.timelock ?? "<timelock>"}` },
    { step: 3, action: "deploy BuybackBurner", note: "timelock + emergency pauser, RESURGE and treasury" },
    { step: 4, action: "deploy ExitDesk", note: "registry, vault, buyback, treasury, price token, price caps, limits" },
    { step: 5, action: "assert the forbidden list is enforced", note: "assert registry.forbidden(token) for every entry" },
    { step: 6, action: "assert no deployer role", note: "desk, burner, registry, vault: deployer holds nothing" },
    { step: 7, action: "verify upgrade coverage", note: "OpenZeppelin manifest records all four proxies for checkUpgrades.js" },
    { step: 8, action: "report", note: "no buy route or price source is approved; the burn share waits in BuybackBurner" },
  ];
}

/**
 * Timelock-only steps that must follow the deploy. The deployer holds no role, so none of these
 * can be done by deploy.js itself; it prints them so none is forgotten.
 *
 * The sanctions oracle is not an initialize() field: ExitDesk starts with screening off and only
 * the timelock can turn it on with setSanctionsList. Listing it here keeps the checked
 * EXIT_DESK_SANCTIONS_LIST input from being validated and then never used.
 *
 * @param {object} params
 * @returns {string[]}
 */
function buildTimelockFollowUps(params) {
  const sanctions = params?.inputs?.sanctionsList;
  const sanctionsStep =
    sanctions && sanctions !== "none"
      ? `ExitDesk.setSanctionsList(${sanctions}) to turn on seller screening (the desk starts with it off)`
      : "sanctions screening stays off: launching without it needs the written decision in docs/exit-desk-launch-values.md";
  return [
    sanctionsStep,
    "configureFeeAsset for USDC and ETH with the launch fees",
    "configureAsset on the buyback for USDC and ETH limits",
    "fundFloat from the treasury",
    "list dead tokens with evidence hashes",
    "no swap route or price source is approved, so the burn share waits in the BuybackBurner",
  ];
}

/**
 * Build the ExitDesk.initialize() argument from the launch values and the addresses of the
 * contracts deployed before the desk.
 *
 * The contract takes a single 12-field struct, so a field-order or naming mistake is silent
 * (everything is an address or a uint). This is the one place the mapping lives, and
 * test/ExitDeskDeployPlan.test.js checks the produced keys against the contract ABI.
 *
 * @param {object} params
 * @param {{registry: string, vault: string, buyback: string}} addresses
 */
function buildExitDeskInitParams(params, addresses) {
  const pick = (label, value) => {
    if (!isAddress(value)) {
      throw new Error(`buildExitDeskInitParams: ${label} must be a valid address (got ${value})`);
    }
    return value;
  };

  return {
    timelock: pick("timelock", params?.inputs?.timelock),
    // The desk's pause role goes to the guardian multisig, not to the timelock alone.
    emergencyPauser: pick("guardian", params?.inputs?.guardian),
    registry: pick("registry", addresses?.registry),
    vault: pick("vault", addresses?.vault),
    buyback: pick("buyback", addresses?.buyback),
    treasury: pick("treasury", params?.inputs?.treasury),
    priceToken: pick("priceToken", params?.priceToken),
    pricePerLot: params.pricePerLot,
    maxPricePerLot: params.maxPricePerLot,
    burnBps: params.burnBps,
    maxItemsPerSale: params.maxItemsPerSale,
    maxLotsPerTokenPerDay: params.maxLotsPerTokenPerDay,
  };
}

module.exports = {
  MAX_ITEMS_HARD_CAP,
  MAX_SLIPPAGE_HARD_CAP_BPS,
  buildForbiddenTokens,
  validateLaunchParams,
  buildDeploySteps,
  buildTimelockFollowUps,
  buildExitDeskInitParams,
};
