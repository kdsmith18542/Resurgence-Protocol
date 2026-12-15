"use strict";

/**
 * Pure evaluation logic for scripts/monitorOperations.js.
 *
 * The monitor fails closed on:
 *  - missing/invalid/stale checkpoints, wrong checkpoint signer, or a BaaLS feed behind latestNonce;
 *  - distributor minted cap approaching/exceeding maxMintSupply, sudden mint deltas, or a token
 *    supply invariant mismatch (premint + distributor mints - burns should equal totalSupply).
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
  const now = Number(thresholds.nowSeconds ?? snapshot.nowSeconds ?? Math.floor(Date.now() / 1000));
  const freshnessWarnSeconds = Number(thresholds.checkpointFreshnessWarnSeconds ?? 600);
  const mintedCapWarnBps = Number(thresholds.mintedCapWarnBps ?? 8000);
  const mintedDeltaWarnWei = toBigInt(thresholds.mintedDeltaWarnWei, null);
  const premintWei = toBigInt(thresholds.expectedPremintWei, toBigInt(snapshot.premintWei, null));
  const maxCheckpointAgeCeilingSeconds = Number(
    thresholds.maxCheckpointAgeCeilingSeconds ?? 900
  );
  const minNonceLag = toBigInt(thresholds.minNonceLag ?? 3, 3n);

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

  const maxAgeConfig = toBigInt(snapshot.maxCheckpointAge, null);
  if (maxAgeConfig === null) {
    alert("MAX_CHECKPOINT_AGE_READ_FAILED", "could not read verifier maxCheckpointAge");
  } else if (
    maxAgeConfig <= 0n ||
    maxAgeConfig > BigInt(maxCheckpointAgeCeilingSeconds)
  ) {
    alert(
      "MAX_CHECKPOINT_AGE_TOO_PERMISSIVE",
      `maxCheckpointAge=${maxAgeConfig}s exceeds configured ceiling ${maxCheckpointAgeCeilingSeconds}s`
    );
  }
  const nonceLagConfig = toBigInt(snapshot.nonceLag, null);
  if (nonceLagConfig === null) {
    alert("NONCE_LAG_READ_FAILED", "could not read verifier nonceLag");
  } else if (nonceLagConfig < minNonceLag) {
    alert(
      "NONCE_LAG_TOO_LOW",
      `nonceLag=${nonceLagConfig} is below minimum ${minNonceLag}`
    );
  }
  if (snapshot.expectedVerifierOwner) {
    const actualOwner = snapshot.verifierOwner;
    if (
      !actualOwner ||
      String(actualOwner).toLowerCase() !== String(snapshot.expectedVerifierOwner).toLowerCase()
    ) {
      alert(
        "VERIFIER_OWNER_MISMATCH",
        `V2 verifier owner ${actualOwner || "unknown"} != expected ${snapshot.expectedVerifierOwner}`
      );
    }
  }
  if (
    snapshot.signerSafeThreshold !== undefined ||
    snapshot.signerSafeOwnerCount !== undefined
  ) {
    const safeThreshold = toBigInt(snapshot.signerSafeThreshold, null);
    const safeOwners = toBigInt(snapshot.signerSafeOwnerCount, null);
    if (safeThreshold === null || safeOwners === null) {
      alert(
        "CHECKPOINT_SIGNER_NOT_SAFE",
        `checkpoint signer ${snapshot.expectedSigner || (snapshot.checkpoint && snapshot.checkpoint.signer) || "unknown"} is not a readable Safe (threshold=${snapshot.signerSafeThreshold}, owners=${snapshot.signerSafeOwnerCount})`
      );
    } else if (safeThreshold < 2n || safeOwners < 3n) {
      alert(
        "CHECKPOINT_SIGNER_NOT_SAFE",
        `checkpoint signer Safe is ${safeThreshold}-of-${safeOwners}; production requires >=2-of-3`
      );
    }
  }

  const cp = snapshot.checkpoint;
  if (!cp) {
    alert("CHECKPOINT_MISSING", "no signed checkpoint available from BaaLS feed");
  } else {
    if (cp.verified !== true) alert("CHECKPOINT_UNVERIFIED", "checkpoint signature was not verified");
    if (snapshot.expectedSigner && cp.signer
        && String(cp.signer).toLowerCase() !== String(snapshot.expectedSigner).toLowerCase()) {
      alert(
        "CHECKPOINT_SIGNER_MISMATCH",
        `checkpoint signer ${cp.signer} != on-chain checkpointSigner ${snapshot.expectedSigner}`
      );
    }
    const age = now - Number(cp.checkpoint_time);
    info.checkpointAgeSeconds = age;
    info.checkpointNonce = cp.nonce;
    info.checkpointTip = cp.tip_height;
    if (!Number.isFinite(age)) {
      alert("CHECKPOINT_TIME_INVALID", "checkpoint_time is not a finite timestamp");
    } else if (age < -120) {
      alert("CHECKPOINT_CLOCK_SKEW", `checkpoint timestamp is ${-age}s in the future`);
    } else if (age > freshnessWarnSeconds) {
      alert(
        "CHECKPOINT_STALE",
        `checkpoint age ${age}s exceeds freshness threshold ${freshnessWarnSeconds}s`
      );
    }
    if (Number.isFinite(age) && snapshot.maxCheckpointAge != null
        && age > Number(snapshot.maxCheckpointAge)) {
      alert(
        "CHECKPOINT_OVER_CONTRACT_MAX_AGE",
        `checkpoint age ${age}s exceeds on-chain maxCheckpointAge ${snapshot.maxCheckpointAge}s`
      );
    }
    if (Number(cp.tip_height) !== Number(cp.indexed_height)) {
      alert("CHECKPOINT_TIP_MISMATCH", `tip_height ${cp.tip_height} != indexed_height ${cp.indexed_height}`);
    }
    const latestNonce = toBigInt(snapshot.onchainLatestNonce, null);
    if (latestNonce !== null && toBigInt(cp.nonce, 0n) < latestNonce) {
      alert(
        "CHECKPOINT_NONCE_BEHIND",
        `BaaLS latest nonce ${cp.nonce} is behind on-chain latestNonce ${latestNonce}`
      );
    }
    const nonceLag = toBigInt(snapshot.nonceLag, null);
    if (latestNonce !== null && nonceLag !== null && latestNonce > toBigInt(cp.nonce, 0n) + nonceLag) {
      alert(
        "CHECKPOINT_NONCE_WINDOW",
        `on-chain latestNonce ${latestNonce} is more than nonceLag ${nonceLag} past checkpoint ${cp.nonce}`
      );
    }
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
