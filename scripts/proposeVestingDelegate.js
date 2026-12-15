/**
 * proposeVestingDelegate.js — governance proposal to re-delegate the 990,000 RESURGE vesting
 * wallet's votes from the bootstrap signer to a governance-controlled delegate (gate 7).
 *
 * Target: ResurgeVesting.delegate(delegatee) executed through the DAO timelock. The vesting
 * owner must already be the timelock; tokens do not move and no allowance is needed.
 *
 * Steps: STEP=propose|vote|queue|execute. Env:
 *   DELEGATE_ADDRESS (or GOVERNANCE_DELEGATE), GOVERNANCE_ADDRESS, VESTING_ADDRESS,
 *   TOKEN_ADDRESS, TIMELOCK_ADDRESS, PROPOSAL_ID, GAS_LIMIT, ALLOW_EOA_DELEGATE=1 (testnet only).
 *
 * Mainnet requires ALLOW_MAINNET_GOVERNANCE=1 (launch runbook step 1.3, after readiness gates).
 */

const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const {
  validateVestingDelegate,
  buildVestingDelegateProposal,
} = require("./lib/vestingDelegate");

const GOVERNANCE = process.env.GOVERNANCE_ADDRESS || "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const VESTING = process.env.VESTING_ADDRESS || "0xC72576ba6f4B3032B9D5ed613026dDBd4781f291";
const TOKEN = process.env.TOKEN_ADDRESS || "0x235dc81977E6293e0F4a5A57E7f52bE064c9397c";
const TIMELOCK = process.env.TIMELOCK_ADDRESS || "0xe404D4A415b956804383b0252C56C4aC8Fd7792B";
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[vesting-delegate] ${m}`);

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  const mainnet = isMainnetChainId(network.chainId);
  if (mainnet && process.env.ALLOW_MAINNET_GOVERNANCE !== "1") {
    throw new Error(
      "Refusing mainnet: set ALLOW_MAINNET_GOVERNANCE=1 only after the mainnet readiness gates pass"
    );
  }
  if (mainnet) {
    const required = [
      "GOVERNANCE_ADDRESS",
      "VESTING_ADDRESS",
      "TOKEN_ADDRESS",
      "TIMELOCK_ADDRESS",
      "DELEGATE_ADDRESS",
    ];
    const missing = required.filter((key) => !process.env[key]);
    if (missing.length) {
      throw new Error(
        `Refusing mainnet: set explicit production address env var(s): ${missing.join(", ")}`
      );
    }
  }
  const delegateRaw = process.env.DELEGATE_ADDRESS || process.env.GOVERNANCE_DELEGATE;
  if (!delegateRaw) throw new Error("DELEGATE_ADDRESS (or GOVERNANCE_DELEGATE) is required");
  const delegateCode = await hre.ethers.provider.getCode(delegateRaw).catch(() => "0x");
  const { delegate, isTimelock } = validateVestingDelegate({
    delegatee: delegateRaw,
    timelock: TIMELOCK,
    isContract: delegateCode !== "0x",
    allowEoa: !mainnet && process.env.ALLOW_EOA_DELEGATE === "1",
  });

  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const vesting = await hre.ethers.getContractAt("ResurgeVesting", VESTING, signer);
  const token = await hre.ethers.getContractAt("ResurgeToken", TOKEN, signer);

  const owner = await vesting.owner();
  if (owner.toLowerCase() !== TIMELOCK.toLowerCase()) {
    throw new Error(`ResurgeVesting owner is ${owner}, expected timelock ${TIMELOCK}`);
  }
  const currentDelegate = await token.delegates(VESTING);
  const balance = await token.balanceOf(VESTING);
  const step = process.env.STEP || "propose";
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "1500000");
  const proposal = buildVestingDelegateProposal({
    vestingInterface: vesting.interface,
    vesting: VESTING,
    delegatee: delegate,
  });

  log(`network ${network.chainId} signer ${signer.address} step ${step}`);
  log(`vesting ${VESTING} owner ${owner} balance ${hre.ethers.formatEther(balance)} RESURGE`);
  log(`current delegate ${currentDelegate} -> governance delegate ${delegate} (timelock=${isTimelock})`);

  if (step === "propose") {
    if (currentDelegate.toLowerCase() === delegate.toLowerCase()) {
      log("already delegated to target");
      return;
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
    log(`tx ${receipt.hash}`);
    log(`descriptionHash ${proposal.descriptionHash}`);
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
      "Move vesting votes to governance-controlled delegate (mainnet gate 7)",
      { gasLimit }
    );
    await tx.wait();
    log(`voted ${tx.hash}`);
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
    log(`queued ${tx.hash}`);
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
    await tx.wait();
    log(`executed ${tx.hash}`);
    const actual = await token.delegates(VESTING);
    const afterBalance = await token.balanceOf(VESTING);
    log(`vesting delegate=${actual} (timelock=${isTimelock})`);
    if (actual.toLowerCase() !== delegate.toLowerCase()) {
      throw new Error("post-execution vesting delegate verification failed");
    }
    if (afterBalance !== balance) {
      throw new Error("vesting balance changed during delegation proposal");
    }
    return;
  }
  throw new Error(`unknown STEP ${step}`);
}

if (require.main === module) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { main };
