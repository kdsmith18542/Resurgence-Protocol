"use strict";

/**
 * Helpers for the Option A mainnet claim-path governance resolution (gate 8).
 *
 * OpenZeppelin Governor rejects proposals with zero targets, so the resolution carries a
 * zero-state-effect view call (`ResurgenceToken.totalSupply()`) as its record anchor. The
 * proposal description contains the exact resolution text from
 * docs/attestation-signoff-resolution.md, and execution is recorded on chain by the
 * ProposalExecuted event / timelock CallExecuted event. Before proposing, the submitter must
 * hold none of the attested/relay roles the resolution keeps closed on mainnet.
 */

const fs = require("fs");
const path = require("path");
const { id } = require("ethers");
const { normalizeAddress } = require("./vestingDelegate");

const RESOLUTION_ID = "RES-MAINNET-ATTESTATION-001";
const RETIRED_EXPOSED_KEY = "0x201624cBa366250D08bCdA95e6eF64151687A447";
const DEFAULT_DOC = path.resolve(__dirname, "../../docs/attestation-signoff-resolution.md");

/**
 * Extract the proposed resolution text from the markdown document, dropping the post-adoption
 * placeholder lines (`**Adopted by:** ...`) so they never become part of the on-chain record.
 */
function loadResolutionText(docPath = DEFAULT_DOC) {
  const source = fs.readFileSync(docPath, "utf8");
  const marker = "## Proposed resolution text";
  const start = source.indexOf(marker);
  if (start < 0) throw new Error("resolution document is missing '## Proposed resolution text'");
  const rest = source.slice(start + marker.length);
  const nextHeading = rest.indexOf("\n## ");
  const block = nextHeading >= 0 ? rest.slice(0, nextHeading) : rest;
  let text = block
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith(">"))
    .map((line) => line.replace(/^>\s?/, ""))
    .join("\n")
    .trim();
  const adoptionAt = text.indexOf("\n**Adopted by:**");
  if (adoptionAt >= 0) text = text.slice(0, adoptionAt).trim();
  if (!text) throw new Error("proposed resolution text block is empty");
  if (!text.includes(`**Resolution ID:** ${RESOLUTION_ID}`)) {
    throw new Error(`proposed resolution text is missing Resolution ID ${RESOLUTION_ID}`);
  }
  if (!text.includes("Now therefore")) {
    throw new Error("proposed resolution text is missing the operative clauses");
  }
  if (text.includes("**Adopted by:**")) {
    throw new Error("proposed resolution text must not include adoption placeholders");
  }
  return text;
}

function validateSubmitterRoles({
  submitter,
  registryOracle = false,
  distributorOracle = false,
  distributorRelay = false,
  retiredKey = RETIRED_EXPOSED_KEY,
}) {
  const address = normalizeAddress(submitter, "submitter");
  if (address.toLowerCase() === retiredKey.toLowerCase()) {
    throw new Error("submitter must not be the exposed retired key");
  }
  const held = [];
  if (registryOracle) held.push("LegacyClaimRegistry.DORMANCY_ORACLE_ROLE");
  if (distributorOracle) held.push("RewardDistributor.DORMANCY_ORACLE_ROLE");
  if (distributorRelay) held.push("RewardDistributor.RELAY_MINTER_ROLE");
  if (held.length > 0) {
    throw new Error(
      `submitter ${address} still holds privileged attested/relay role(s): ${held.join(", ")}; ` +
        "revoke them before adopting Option A (do not run on the testnet canary with attested path enabled)"
    );
  }
  return { submitter: address };
}

function buildAttestationResolutionProposal({ tokenInterface, tokenAddress, resolutionText }) {
  const token = normalizeAddress(tokenAddress, "tokenAddress");
  if (typeof resolutionText !== "string" || !resolutionText.trim()) {
    throw new Error("resolutionText is required");
  }
  if (!resolutionText.includes(`**Resolution ID:** ${RESOLUTION_ID}`)) {
    throw new Error(`resolutionText is missing Resolution ID ${RESOLUTION_ID}`);
  }
  if (!tokenInterface || typeof tokenInterface.encodeFunctionData !== "function") {
    throw new Error("tokenInterface with encodeFunctionData is required");
  }
  const calldata = tokenInterface.encodeFunctionData("totalSupply");
  const description =
    `${RESOLUTION_ID} — Mainnet claim-path resolution: zk v2 only; attested path disabled (Option A)\n\n` +
    resolutionText.trim();
  return {
    targets: [token],
    values: [0n],
    calldatas: [calldata],
    description,
    descriptionHash: id(description),
  };
}

module.exports = {
  RESOLUTION_ID,
  RETIRED_EXPOSED_KEY,
  DEFAULT_DOC,
  loadResolutionText,
  validateSubmitterRoles,
  buildAttestationResolutionProposal,
};
