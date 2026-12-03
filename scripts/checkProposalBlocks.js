const hre = require("hardhat");

async function main() {
  const txHash = process.env.TX_HASH || "0xdda0832b15d7a40cb0dda71d3b0ddfaf0735539fbd857418cf742f737b7e78ee";
  const tx = await hre.ethers.provider.getTransaction(txHash);
  if (!tx) {
    console.log("Transaction not found on chain yet!");
    return;
  }
  const receipt = await hre.ethers.provider.getTransactionReceipt(txHash);
  const creationBlock = receipt ? receipt.blockNumber : null;
  const currentBlock = await hre.ethers.provider.getBlockNumber();

  console.log("Proposal creation block:", creationBlock);
  console.log("Current block:", currentBlock);
  if (creationBlock) {
    console.log("Blocks elapsed since creation:", currentBlock - creationBlock);
  }
}

main().catch(console.error);
