/**
 * proposeDormancyProgramId.js — update SP1DormancyVerifier.dormancyProgramId to the rebuilt guest.
 *
 * Env: GOVERNANCE_ADDRESS, VERIFIER_ADDRESS, PROGRAM_ID, STEP, PROPOSAL_ID.
 */

const hre = require("hardhat");
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[sp1-id] ${m}`);

async function main() {
  const [signer] = await hre.ethers.getSigners();
  const govAddr = process.env.GOVERNANCE_ADDRESS;
  const verifierAddr = process.env.VERIFIER_ADDRESS;
  const programId = process.env.PROGRAM_ID;
  if (!govAddr || !verifierAddr || !programId) throw new Error("GOVERNANCE_ADDRESS, VERIFIER_ADDRESS, PROGRAM_ID required");
  const step = Number(process.env.STEP || "1");
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;

  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", govAddr, signer);
  const verifier = await hre.ethers.getContractAt("SP1DormancyVerifier", verifierAddr, signer);
  const targets = [verifierAddr];
  const values = [0n];
  const calldatas = [verifier.interface.encodeFunctionData("setDormancyProgramId", [programId])];
  const description = `Set SP1 dormancy program ID to rebuilt guest ${programId}`;
  const descHash = hre.ethers.id(description);

  if (step === 1) {
    const tx = await gov.propose(targets, values, calldatas, description, { gasLimit: 500000 });
    const receipt = await tx.wait();
    const ev = receipt.logs.map((l) => { try { return gov.interface.parseLog(l); } catch { return null; } }).find((e) => e?.name === "ProposalCreated");
    if (!ev) throw new Error("ProposalCreated not found");
    log(`proposal ${ev.args[0]}`);
    return;
  }
  if (!proposalId) throw new Error("PROPOSAL_ID required");
  let state = Number(await gov.state(proposalId));
  log(`state ${STATE[state]}`);
  if (step === 2) {
    if (state !== 1) { log("not Active"); return; }
    if (await gov.hasVoted(proposalId, signer.address)) { log("already voted"); return; }
    const tx = await gov.castVoteWithReason(proposalId, 1, "Update SP1 program ID to rebuilt guest");
    await tx.wait();
    log(`voted ${tx.hash}`);
    return;
  }
  if (step === 3) {
    if (state === 4) {
      const tx = await gov.queue(targets, values, calldatas, descHash);
      await tx.wait();
      log(`queued ${tx.hash}`);
      return;
    }
    if (state === 5) {
      const tx = await gov.execute(targets, values, calldatas, descHash, { gasLimit: 300000 });
      await tx.wait();
      log(`executed ${tx.hash}`);
      log(`program id ${await verifier.dormancyProgramId()}`);
      return;
    }
    log(`state ${STATE[state]} — not ready`);
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
