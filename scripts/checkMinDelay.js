const hre = require("hardhat");

const TIMELOCK_ADDRESS = "0xf412aD48e83a2537f017b0CbeA5A990CCEA9cE87";

async function main() {
  const [deployer] = await hre.ethers.getSigners();
  const timelock = await hre.ethers.getContractAt("ResurgenceTimelockController", TIMELOCK_ADDRESS, deployer);

  const minDelay = await timelock.getMinDelay();
  console.log("Timelock Minimum Delay:", minDelay.toString(), "seconds");
}

main().catch(console.error);
