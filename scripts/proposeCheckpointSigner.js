/**
 * proposeCheckpointSigner.js — governance proposal to rotate SP1DormancyVerifierV2 checkpointSigner.
 *
 * Testnet rehearsal only: rotates the verifier's checkpoint signer to the 2-of-3 EIP-1271 Safe
 * deployed by scripts/deployCheckpointSafe.js. Production rotation still requires the readiness
 * gates in docs/mainnet-readiness.md (audit, independent indexers/challenge, freshness, etc.).
 *
 * Steps: STEP=propose|vote|queue|execute. Env: CHECKPOINT_SIGNER (Safe address), PROPOSAL_ID,
 * GOVERNANCE_ADDRESS, V2_VERIFIER_ADDRESS, GAS_LIMIT.
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const V2_VERIFIER = process.env.V2_VERIFIER_ADDRESS || "0x22C9ba523096F232ed5bC7130B240f461F90FD6E";
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[checkpoint-signer] ${m}`);

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  if (isMainnetChainId(network.chainId)) {
    throw new Error("Refusing mainnet: checkpoint signer rotation requires the mainnet readiness gates");
  }
  const newSigner = process.env.CHECKPOINT_SIGNER;
  if (!newSigner || !hre.ethers.isAddress(newSigner)) {
    throw new Error("CHECKPOINT_SIGNER must be a valid address");
  }
  const safeAddress = hre.ethers.getAddress(newSigner);
  const code = await hre.ethers.provider.getCode(safeAddress);
  if (!code || code === "0x") throw new Error("CHECKPOINT_SIGNER has no contract code (not a Safe)");
  const safe = new hre.ethers.Contract(
    safeAddress,
    ["function getThreshold() view returns (uint256)", "function getOwners() view returns (address[])"],
    hre.ethers.provider
  );
  const threshold = Number(await safe.getThreshold());
  const owners = await safe.getOwners();
  if (threshold < 2 || owners.length < 3) {
    throw new Error(`CHECKPOINT_SIGNER must be a >=2-of-3 Safe (threshold=${threshold}, owners=${owners.length})`);
  }

  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const verifier = await hre.ethers.getContractAt("SP1DormancyVerifierV2", V2_VERIFIER, signer);
  const step = process.env.STEP || "propose";
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "1000000");

  const targets = [V2_VERIFIER];
  const values = [0n];
  const calldatas = [verifier.interface.encodeFunctionData("setCheckpointSigner", [safeAddress])];
  const description = `Rotate SP1DormancyVerifierV2 checkpoint signer to 2-of-3 EIP-1271 Safe ${safeAddress}`;
  const descHash = hre.ethers.id(description);

  log(`signer ${signer.address} step ${step}`);
  log(`verifier ${V2_VERIFIER} -> Safe ${safeAddress} (${threshold}-of-${owners.length})`);
  log(`current checkpointSigner ${await verifier.checkpointSigner()}`);

  if (step === "propose") {
    if ((await verifier.checkpointSigner()).toLowerCase() === safeAddress.toLowerCase()) {
      log("already set");
      return;
    }
    const tx = await gov.propose(targets, values, calldatas, description, { gasLimit });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => { try { return gov.interface.parseLog(l); } catch { return null; } })
      .find((e) => e && e.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    log(`proposal ${ev.args[0]}`);
    log(`tx ${receipt.hash}`);
    return;
  }
  if (!proposalId) throw new Error("PROPOSAL_ID required");
  const state = Number(await gov.state(proposalId));
  log(`state ${STATE[state]}`);

  if (step === "vote") {
    if (state !== 1) throw new Error(`not Active (state ${STATE[state]})`);
    if (await gov.hasVoted(proposalId, signer.address)) return log("already voted");
    const tx = await gov.castVoteWithReason(proposalId, 1, "Rehearse EIP-1271 Safe checkpoint signer on testnet", { gasLimit });
    await tx.wait();
    log(`voted ${tx.hash}`);
    return;
  }
  if (step === "queue") {
    if (state === 5) return log("already Queued");
    if (state !== 4) throw new Error(`not Succeeded (state ${STATE[state]})`);
    const tx = await gov.queue(targets, values, calldatas, descHash, { gasLimit });
    await tx.wait();
    log(`queued ${tx.hash}`);
    return;
  }
  if (step === "execute") {
    if (state === 7) return log("already Executed");
    if (state !== 5) throw new Error(`not Queued (state ${STATE[state]})`);
    const tx = await gov.execute(targets, values, calldatas, descHash, { gasLimit });
    await tx.wait();
    log(`executed ${tx.hash}`);
    const actual = await verifier.checkpointSigner();
    log(`checkpointSigner=${actual}`);
    if (actual.toLowerCase() !== safeAddress.toLowerCase()) {
      throw new Error("post-execution checkpointSigner verification failed");
    }
    return;
  }
  throw new Error(`unknown STEP ${step}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
