/**
 * deployFreshHubReceiver.js — deploy CrossChainReceiver on the fresh Arbitrum Sepolia hub.
 *
 * Testnet-only wiring for the fresh 2026-12-13 hub. The receiver is non-upgradeable and is
 * constructed with the hub timelock as TIMELOCK_ROLE/DEFAULT_ADMIN_ROLE/EMERGENCY_PAUSER holder;
 * the deployer renounces its temporary roles immediately. RewardDistributor authorization and
 * spoke source authorization are done separately through governance
 * (`scripts/proposeFreshCrossChainWiring.js`).
 *
 * Usage:
 *   npx hardhat run scripts/deployFreshHubReceiver.js --network arbitrumSepolia
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { assertNotMainnet } = require("./lib/governanceGuard");

const FRESH_HUB_CHAIN_ID = 421614;
const CCIP_ROUTER = "0x2a9C5afB0d0e4BAb2BCdaE109EC4b0c4Be15a165"; // Arbitrum Sepolia CCIP router
const REWARD_DISTRIBUTOR = "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8";
const TIMELOCK = "0xe404D4A415b956804383b0252C56C4aC8Fd7792B";
const MANIFEST = "deployments/crosschain-hub-421614.json";

function log(msg) {
  console.log(`[fresh-hub-receiver] ${msg}`);
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  assertNotMainnet({
    mainnet: isMainnetChainId(network.chainId),
    script: "deployFreshHubReceiver",
    reason: "fresh testnet hub wiring only",
  });
  if (Number(network.chainId) !== FRESH_HUB_CHAIN_ID) {
    throw new Error(`Expected Arbitrum Sepolia (421614), got chainId ${network.chainId}`);
  }

  const [deployer] = await hre.ethers.getSigners();
  log(`network ${network.chainId} deployer ${deployer.address}`);

  for (const [label, address] of [
    ["CCIP router", CCIP_ROUTER],
    ["RewardDistributor", REWARD_DISTRIBUTOR],
    ["Timelock", TIMELOCK],
  ]) {
    const code = await hre.ethers.provider.getCode(address);
    if (!code || code === "0x") throw new Error(`${label} ${address} has no code`);
  }

  let receiver;
  let receiverAddress;
  let deployTxHash = null;
  let deployBlock = null;
  if (process.env.EXISTING_RECEIVER_ADDRESS) {
    receiverAddress = hre.ethers.getAddress(process.env.EXISTING_RECEIVER_ADDRESS.trim());
    receiver = await hre.ethers.getContractAt("CrossChainReceiver", receiverAddress, deployer);
    deployTxHash = process.env.EXISTING_RECEIVER_TX || null;
    if (deployTxHash) {
      const receipt = await hre.ethers.provider.getTransactionReceipt(deployTxHash);
      deployBlock = receipt ? receipt.blockNumber : null;
    }
    log(`resuming existing CrossChainReceiver ${receiverAddress}`);
  } else {
    const Receiver = await hre.ethers.getContractFactory("CrossChainReceiver");
    receiver = await Receiver.deploy(CCIP_ROUTER, REWARD_DISTRIBUTOR, TIMELOCK);
    await receiver.waitForDeployment();
    receiverAddress = await receiver.getAddress();
    const deployTx = receiver.deploymentTransaction();
    const deployReceipt = deployTx ? await deployTx.wait() : null;
    deployTxHash = deployTx ? deployTx.hash : null;
    deployBlock = deployReceipt ? deployReceipt.blockNumber : null;
    await new Promise((r) => setTimeout(r, 1500));
    log(`CrossChainReceiver deployed ${receiverAddress} (tx ${deployTxHash || "?"})`);
  }

  if ((await receiver.ccipRouter()).toLowerCase() !== CCIP_ROUTER.toLowerCase()) {
    throw new Error("ccipRouter mismatch");
  }
  if ((await receiver.rewardDistributor()).toLowerCase() !== REWARD_DISTRIBUTOR.toLowerCase()) {
    throw new Error("rewardDistributor mismatch");
  }
  if (!(await receiver.supportsInterface("0x85572ffb"))) {
    throw new Error("CrossChainReceiver does not advertise IAny2EVMMessageReceiver (0x85572ffb)");
  }

  const DEFAULT_ADMIN_ROLE = await receiver.DEFAULT_ADMIN_ROLE();
  const TIMELOCK_ROLE = await receiver.TIMELOCK_ROLE();
  const EMERGENCY_PAUSER = await receiver.EMERGENCY_PAUSER();
  for (const [label, role] of [
    ["DEFAULT_ADMIN_ROLE", DEFAULT_ADMIN_ROLE],
    ["TIMELOCK_ROLE", TIMELOCK_ROLE],
    ["EMERGENCY_PAUSER", EMERGENCY_PAUSER],
  ]) {
    if (!(await receiver.hasRole(role, TIMELOCK))) {
      throw new Error(`timelock missing ${label}`);
    }
  }

  log("Renouncing deployer temporary roles...");
  const renounceTxs = [];
  for (const role of [EMERGENCY_PAUSER, TIMELOCK_ROLE, DEFAULT_ADMIN_ROLE]) {
    const alreadyTimelockOnly = !(await receiver.hasRole(role, deployer.address));
    if (alreadyTimelockOnly) continue;
    const nonce = await hre.ethers.provider.getTransactionCount(deployer.address, "latest");
    const tx = await receiver.renounceRole(role, deployer.address, { nonce });
    const receipt = await tx.wait();
    renounceTxs.push(receipt.hash);
    log(`  renounced ${role} (nonce ${nonce}, tx ${receipt.hash})`);
    await new Promise((r) => setTimeout(r, 1500));
  }
  for (const role of [EMERGENCY_PAUSER, TIMELOCK_ROLE, DEFAULT_ADMIN_ROLE]) {
    if (await receiver.hasRole(role, deployer.address)) {
      throw new Error("deployer still holds a receiver role after renounce");
    }
  }

  const manifest = {
    schema: "resurgence:crosschain-hub:v1",
    generated_at_utc: new Date().toISOString(),
    network: hre.network.name,
    chain_id: Number(network.chainId),
    fresh_hub: true,
    ccip_router: CCIP_ROUTER,
    reward_distributor: REWARD_DISTRIBUTOR,
    timelock: TIMELOCK,
    deployer: deployer.address,
    cross_chain_receiver: receiverAddress,
    deployment_tx: deployTxHash,
    deployment_block: deployBlock,
    renounce_txs: renounceTxs,
    max_bridge_mint_per_message: (await receiver.maxBridgeMintPerMessage()).toString(),
    note: "Testnet-only fresh hub CCIP receiver. Deployer has no roles; RewardDistributor authorization and spoke source authorization are applied through governance.",
  };
  const outFile = path.join(__dirname, "..", MANIFEST);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(manifest, null, 2));
  log(`wrote ${MANIFEST}`);
  log("Next: deploy the Base Sepolia spoke, then run scripts/proposeFreshCrossChainWiring.js.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
