const hre = require("hardhat");

async function main() {
  const GOVERNANCE_ADDRESS  = "0xfb6dD507a5a8e49b49C15CB851A488DB957c269B";
  const PROPOSAL_ID = "71389419487206060892010498734444275965401484568571268923166580458439542429297";

  const governance = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE_ADDRESS);
  const currentBlock = await hre.ethers.provider.getBlockNumber();

  const snapshot = await governance.proposalSnapshot(PROPOSAL_ID);
  const deadline = await governance.proposalDeadline(PROPOSAL_ID);
  const state = await governance.state(PROPOSAL_ID);
  const period = await governance.votingPeriod();
  const delay = await governance.votingDelay();
  const govClock = await governance.clock();

  console.log("Current block:", currentBlock);
  console.log("Governor clock:", govClock.toString());

  console.log("Current block:", currentBlock);
  console.log("Proposal snapshot block:", snapshot.toString());
  console.log("Proposal deadline block:", deadline.toString());
  console.log("Voting delay (blocks):", delay.toString());
  console.log("Voting period (blocks):", period.toString());
  console.log("Proposal State (0=Pending, 1=Active, 4=Succeeded):", state.toString());
  console.log("Blocks remaining until deadline:", deadline - BigInt(currentBlock));
}

main().catch(console.error);
