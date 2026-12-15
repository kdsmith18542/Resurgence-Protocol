/**
 * proposeAttestationResolution.js — governance adoption of the Option A mainnet claim-path
 * resolution (mainnet readiness gate 8).
 *
 * Proposes/executes the resolution text in docs/attestation-signoff-resolution.md on chain.
 * Because Governor rejects empty proposals, the proposal executes a zero-state-effect
 * totalSupply() view call as a record anchor; the exact resolution text is stored in the
 * proposal description. Preflight refuses if the BaaLS submitter still holds
 * DORMANCY_ORACLE_ROLE (registry or distributor) or RELAY_MINTER_ROLE (distributor), or if it
 * is the exposed retired key.
 *
 * Steps: STEP=propose|vote|queue|execute. Env:
 *   SUBMITTER_ADDRESS (required), GOVERNANCE_ADDRESS, TOKEN_ADDRESS, REGISTRY_ADDRESS,
 *   DISTRIBUTOR_ADDRESS, TIMELOCK_ADDRESS, RESOLUTION_DOC, PROPOSAL_ID, GAS_LIMIT.
 *
 * Mainnet requires ALLOW_MAINNET_GOVERNANCE=1 (only after the production deployment exists
 * and the readiness procedure reaches gate 8). Do not run this against the testnet canary while
 * its attested path is intentionally enabled: preflight will refuse because the submitter holds
 * the canary roles.
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const {
  RESOLUTION_ID,
  loadResolutionText,
  validateSubmitterRoles,
  buildAttestationResolutionProposal,
} = require("./lib/attestationResolution");

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const TOKEN = process.env.TOKEN_ADDRESS || "0x235dc81977E6293e0F4a5A57E7f52bE064c9397c";
const REGISTRY = process.env.REGISTRY_ADDRESS || "0x6fa40E3C126cF2D4d10a4ce46c9093378539303E";
const DISTRIBUTOR = process.env.DISTRIBUTOR_ADDRESS || "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8";
const TIMELOCK = process.env.TIMELOCK_ADDRESS || "0xe404D4A415b956804383b0252C56C4aC8Fd7792B";
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[attestation-resolution] ${m}`);

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  const mainnet = isMainnetChainId(network.chainId);
  if (mainnet && process.env.ALLOW_MAINNET_GOVERNANCE !== "1") {
    throw new Error(
      "Refusing mainnet: set ALLOW_MAINNET_GOVERNANCE=1 only after the production deployment and readiness procedure reach gate 8"
    );
  }
  if (mainnet) {
    const required = [
      "GOVERNANCE_ADDRESS",
      "TOKEN_ADDRESS",
      "REGISTRY_ADDRESS",
      "DISTRIBUTOR_ADDRESS",
      "TIMELOCK_ADDRESS",
      "SUBMITTER_ADDRESS",
    ];
    const missing = required.filter((key) => !process.env[key]);
    if (missing.length) {
      throw new Error(
        `Refusing mainnet: set explicit production address env var(s): ${missing.join(", ")}`
      );
    }
  }
  const submitterRaw = process.env.SUBMITTER_ADDRESS || process.env.BAALS_SUBMITTER_ADDRESS;
  if (!submitterRaw) throw new Error("SUBMITTER_ADDRESS (or BAALS_SUBMITTER_ADDRESS) is required");

  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const token = await hre.ethers.getContractAt("ResurgeToken", TOKEN, signer);
  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY, signer);
  const distributor = await hre.ethers.getContractAt("RewardDistributor", DISTRIBUTOR, signer);
  const oracleRole = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("DORMANCY_ORACLE_ROLE"));
  const relayRole = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("RELAY_MINTER_ROLE"));

  const [registryOracle, distributorOracle, distributorRelay] = await Promise.all([
    registry.hasRole(oracleRole, submitterRaw),
    distributor.hasRole(oracleRole, submitterRaw),
    distributor.hasRole(relayRole, submitterRaw),
  ]);
  const { submitter } = validateSubmitterRoles({
    submitter: submitterRaw,
    registryOracle,
    distributorOracle,
    distributorRelay,
  });

  const resolutionText = loadResolutionText(process.env.RESOLUTION_DOC || undefined);
  const proposal = buildAttestationResolutionProposal({
    tokenInterface: token.interface,
    tokenAddress: TOKEN,
    resolutionText,
  });
  const step = process.env.STEP || "propose";
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "1500000");

  log(`network ${network.chainId} signer ${signer.address} step ${step}`);
  log(`resolution ${RESOLUTION_ID}; submitter ${submitter} holds no attested/relay roles`);
  log(`governance ${GOVERNANCE} token anchor ${TOKEN} timelock ${TIMELOCK}`);
  log(`descriptionHash ${proposal.descriptionHash}`);

  if (step === "propose") {
    const expectedTimelock = await gov.timelock();
    if (expectedTimelock.toLowerCase() !== TIMELOCK.toLowerCase()) {
      throw new Error(`governance timelock is ${expectedTimelock}, expected ${TIMELOCK}`);
    }
    const tx = await gov.propose(
      proposal.targets,
      proposal.values,
      proposal.calldatas,
      proposal.description,
      { gasLimit }
    );
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => { try { return gov.interface.parseLog(l); } catch { return null; } })
      .find((e) => e && e.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    log(`proposal ${ev.args[0]}`);
    log(`propose tx ${receipt.hash}`);
    log(`next: STEP=vote PROPOSAL_ID=${ev.args[0]} (after votingDelay), then queue after votingPeriod, execute after timelock delay`);
    return;
  }
  if (!proposalId) throw new Error("PROPOSAL_ID required");
  const state = Number(await gov.state(proposalId));
  log(`state ${STATE[state]}`);

  if (step === "vote") {
    if (state !== 1) throw new Error(`not Active (state ${STATE[state]})`);
    if (await gov.hasVoted(proposalId, signer.address)) return log("already voted");
    const tx = await gov.castVoteWithReason(
      proposalId,
      1,
      `Adopt ${RESOLUTION_ID}: zk v2 only; keep attested/relay paths closed (gate 8)`,
      { gasLimit }
    );
    await tx.wait();
    log(`vote tx ${tx.hash}`);
    return;
  }
  if (step === "queue") {
    if (state === 5) return log("already Queued");
    if (state !== 4) throw new Error(`not Succeeded (state ${STATE[state]})`);
    const tx = await gov.queue(
      proposal.targets,
      proposal.values,
      proposal.calldatas,
      proposal.descriptionHash,
      { gasLimit }
    );
    await tx.wait();
    log(`queue tx ${tx.hash}`);
    return;
  }
  if (step === "execute") {
    if (state === 7) return log("already Executed");
    if (state !== 5) throw new Error(`not Queued (state ${STATE[state]})`);
    const tx = await gov.execute(
      proposal.targets,
      proposal.values,
      proposal.calldatas,
      proposal.descriptionHash,
      { gasLimit }
    );
    const receipt = await tx.wait();
    log(`execute tx ${receipt.hash}`);
    const finalState = Number(await gov.state(proposalId));
    if (finalState !== 7) throw new Error(`post-execution state is ${STATE[finalState]}, expected Executed`);
    log(`adopted ${RESOLUTION_ID} on chain; fill the adoption record in docs/attestation-signoff-resolution.md and save the private ATTESTATION_SIGNOFF evidence file`);
    return;
  }
  throw new Error(`unknown STEP ${step}`);
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { main };
