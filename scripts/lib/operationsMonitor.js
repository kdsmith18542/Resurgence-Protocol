"use strict";

/**
 * Pure evaluation logic for scripts/monitorOperations.js.
 *
 * The monitor fails closed on distributor minted cap approaching/exceeding maxMintSupply,
 * sudden mint deltas, or a token supply invariant mismatch (premint + distributor mints - burns should equal totalSupply).
 *
 * Checkpoint-feed monitoring was removed with the zk dormancy bounty (2026-12-17).
 */

function toBigInt(value, fallback = null) {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "bigint") return value;
  if (typeof value === "number" && Number.isFinite(value)) return BigInt(Math.trunc(value));
  if (typeof value === "string" && /^\d+$/.test(value)) return BigInt(value);
  return fallback;
}

function formatToken(wei) {
  const n = toBigInt(wei, 0n);
  const whole = n / 10n ** 18n;
  const frac = (n % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

function evaluateMonitorSnapshot(snapshot, thresholds = {}) {
  const mintedCapWarnBps = Number(thresholds.mintedCapWarnBps ?? 8000);
  const mintedDeltaWarnWei = toBigInt(thresholds.mintedDeltaWarnWei, null);
  const premintWei = toBigInt(thresholds.expectedPremintWei, toBigInt(snapshot.premintWei, null));

  const alerts = [];
  const warnings = [];
  const alert = (code, message) => alerts.push({ code, message });
  const info = {};

  if (!snapshot || typeof snapshot !== "object") {
    return { ok: false, alerts: [{ code: "NO_SNAPSHOT", message: "monitor snapshot missing" }], warnings, info };
  }
  if (snapshot.error) {
    alert("RPC_OR_FEED_ERROR", snapshot.error);
    return { ok: false, alerts, warnings, info };
  }

  const distributor = snapshot.distributor || {};
  const token = snapshot.token || {};
  const minted = toBigInt(distributor.totalResurgeMinted, null);
  const maxMint = toBigInt(distributor.maxMintSupply, null);
  const totalSupply = toBigInt(token.totalSupply, null);
  const cap = toBigInt(token.cap, null);
  const totalBurned = toBigInt(token.totalBurned, null);
  const initialCap = toBigInt(token.initialCap, null);

  if (minted !== null) info.totalResurgeMinted = minted.toString();
  if (maxMint !== null) info.maxMintSupply = maxMint.toString();

  if (minted === null || maxMint === null) {
    alert("MINTED_READ_FAILED", "could not read distributor totalResurgeMinted/maxMintSupply");
  } else if (maxMint <= 0n) {
    alert("MINT_CAP_ZERO", "RewardDistributor.maxMintSupply is zero");
  } else {
    if (minted > maxMint) {
      alert("MINTED_EXCEEDS_CAP", `totalResurgeMinted ${minted} exceeds maxMintSupply ${maxMint}`);
    }
    const bps = Number((minted * 10000n) / maxMint);
    info.mintedCapBps = bps;
    if (bps >= mintedCapWarnBps) {
      alert(
        "MINTED_CAP_WARN",
        `totalResurgeMinted is ${bps} bps of maxMintSupply (threshold ${mintedCapWarnBps} bps)`
      );
    }
  }

  if (totalSupply === null || cap === null) {
    alert("TOKEN_READ_FAILED", "could not read token totalSupply/cap");
  } else {
    info.totalSupply = totalSupply.toString();
    info.cap = cap.toString();
    if (totalSupply > cap) {
      alert("SUPPLY_OVER_CAP", `totalSupply ${totalSupply} exceeds token cap ${cap}`);
    }
    if (initialCap !== null && totalBurned !== null && totalSupply + totalBurned > initialCap) {
      alert(
        "BURN_CAP_INVARIANT",
        `totalSupply ${totalSupply} + totalBurned ${totalBurned} exceeds initialCap ${initialCap}`
      );
    }
  }

  if (premintWei !== null && minted !== null && totalSupply !== null && totalBurned !== null) {
    const expected = premintWei + minted - totalBurned;
    info.expectedTotalSupply = expected.toString();
    if (expected !== totalSupply) {
      alert(
        "SUPPLY_INVARIANT_MISMATCH",
        `totalSupply ${formatToken(totalSupply)} != premint ${formatToken(premintWei)} + ` +
          `minted ${formatToken(minted)} - burned ${formatToken(totalBurned)} ` +
          `= ${formatToken(expected)} RESURGE`
      );
    }
  }

  const previousMinted = toBigInt(snapshot.previousTotalResurgeMinted, null);
  if (previousMinted !== null && minted !== null) {
    const delta = minted >= previousMinted ? minted - previousMinted : 0n;
    info.mintedDeltaWei = delta.toString();
    if (minted < previousMinted) {
      warnings.push("totalResurgeMinted moved backwards vs monitor state (state reset?)");
    } else if (mintedDeltaWarnWei !== null && delta > mintedDeltaWarnWei) {
      alert(
        "MINTED_DELTA_WARN",
        `RESURGE minted since last sample ${formatToken(delta)} exceeds threshold ${formatToken(mintedDeltaWarnWei)}`
      );
    }
  }

  return { ok: alerts.length === 0, alerts, warnings, info };
}

module.exports = {
  toBigInt,
  formatToken,
  evaluateMonitorSnapshot,
};
