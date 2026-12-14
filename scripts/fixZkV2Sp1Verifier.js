/**
 * fixZkV2Sp1Verifier.js — replace the no-code SP1 verifier on the live testnet V2 verifier.
 *
 * The first V2 deployment inherited `sp1Verifier=0x3e7f60a7…4802` from the retired v1
 * verifier. That address has no code on Arbitrum Sepolia, so the Solidity `try` call fails
 * closed with "call to non-contract address" and no proof can verify. The canonical SP1
 * v3.0.0 Groth16 verifier on chain 421614 is
 * `0xE780809121774D06aD9B0EEeC620fF4B3913Ced1` (succinctlabs/sp1-contracts deployments).
 *
 * `SP1DormancyVerifierV2` is timelock-owned; the fix is a one-call governance proposal.
 *
 * Steps: STEP=propose|vote|queue|execute. Env: PROPOSAL_ID, GAS_LIMIT.
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const V2_VERIFIER = process.env.ZK_VERIFIER_V2 || "0x22C9ba523096F232ed5bC7130B240f461F90FD6E";
const SP1_VERIFIER_V3_0_0_GROTH16 = "0xE780809121774D06aD9B0EEeC620fF4B3913Ced1";
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[zk-v2-sp1-fix] ${m}`);

async function assertVerifierHasCode(address) {
  const code = await hre.ethers.provider.getCode(address);
  if (code === "0x") throw new Error(`SP1 verifier ${address} has no code on this chain`);
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  if (isMainnetChainId(network.chainId)) {
    throw new Error("Refusing mainnet: this repairs the testnet V2 verifier only");
  }
  if (Number(network.chainId) !== 421614) {
    throw new Error(`unexpected chainId ${network.chainId}; expected Arbitrum Sepolia 421614`);
  }

  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const verifier = await hre.ethers.getContractAt("SP1DormancyVerifierV2", V2_VERIFIER, signer);
  const step = process.env.STEP || "propose";
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "1500000");

  if ((await verifier.owner()).toLowerCase() !== (process.env.TIMELOCK_ADDRESS || "0xe404D4A415b956804383b0252C56C4aC8Fd7792B").toLowerCase()) {
    throw new Error("V2 verifier is not timelock-owned; refusing to build a governance call");
  }
  await assertVerifierHasCode(SP1_VERIFIER_V3_0_0_GROTH16);

  const targets = [V2_VERIFIER];
  const values = [0n];
  const calldatas = [verifier.interface.encodeFunctionData("setSP1Verifier", [SP1_VERIFIER_V3_0_0_GROTH16])];
  const description =
    "Fix zk v2 testnet verifier: point SP1DormancyVerifierV2 at the canonical SP1 v3.0.0 Groth16 verifier";
  const descHash = hre.ethers.id(description);
  log(`signer ${signer.address} step ${step}`);
  log(`V2 verifier ${V2_VERIFIER} -> sp1Verifier ${SP1_VERIFIER_V3_0_0_GROTH16}`);

  if (step === "propose") {
    const tx = await gov.propose(targets, values, calldatas, description, { gasLimit });
    const receipt = await tx.wait();
    const ev = receipt.logs
      .map((l) => { try { return gov.interface.parseLog(l); } catch { return null; } })
      .find((e) => e?.name === "ProposalCreated");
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
    const tx = await gov.castVoteWithReason(proposalId, 1, "Fix no-code SP1 verifier on zk v2 testnet", { gasLimit });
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
    const receipt = await tx.wait();
    log(`executed ${receipt.hash}`);
    const got = await verifier.sp1Verifier();
    await assertVerifierHasCode(got);
    log(`sp1Verifier=${got} (code present)`);
    if (got.toLowerCase() !== SP1_VERIFIER_V3_0_0_GROTH16.toLowerCase()) throw new Error("verifier read-back mismatch");
    return;
  }
  throw new Error(`unknown STEP ${step}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
