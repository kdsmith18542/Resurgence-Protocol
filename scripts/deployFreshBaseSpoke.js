/**
 * deployFreshBaseSpoke.js — deploy a Base Sepolia testnet spoke against the fresh hub receiver.
 *
 * Deploys:
 *   - CrossChainSender (CCIP + BaaLS relay paths; deployer keeps TIMELOCK_ROLE for testnet ops)
 *   - stub RESURGE token (ERC20Mock, spoke pools do not mint locally)
 *   - DEADBASE2 demo token (ERC20Mock, 1,000,000 tokens to deployer)
 *   - DeadCoinStakingPool implementation + ERC1967 proxy wired to the sender
 *   - optional LINK funding of the sender (SENDER_LINK_FUNDING, default 5 LINK)
 *
 * Usage:
 *   npx hardhat run scripts/deployFreshBaseSpoke.js --network baseSepolia
 *
 * Env: HUB_RECEIVER_ADDRESS (default: deployments/crosschain-hub-421614.json),
 *      SENDER_LINK_FUNDING (LINK, default "5", "0" disables).
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { assertNotMainnet } = require("./lib/governanceGuard");

const BASE_SEPOLIA_CHAIN_ID = 84532;
const BASE_CCIP_ROUTER = "0xD3b06cEbF099CE7DA4AcCf578aaebFDBd6e88a93";
const BASE_LINK_TOKEN = "0xE4aB69C077896252FAFBD49EFD26B5D171A32410";
const HUB_CHAIN_SELECTOR = 3478487238524512106n;
const HUB_MANIFEST = "deployments/crosschain-hub-421614.json";
const MANIFEST = "deployments/crosschain-base-spoke-421614.json";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function log(msg) {
  console.log(`[fresh-base-spoke] ${msg}`);
}

function loadHubReceiver() {
  if (process.env.HUB_RECEIVER_ADDRESS) {
    return hre.ethers.getAddress(process.env.HUB_RECEIVER_ADDRESS.trim());
  }
  const file = path.join(__dirname, "..", HUB_MANIFEST);
  if (!fs.existsSync(file)) {
    throw new Error(`HUB_RECEIVER_ADDRESS not set and ${HUB_MANIFEST} missing`);
  }
  const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!manifest.cross_chain_receiver) throw new Error("hub manifest has no cross_chain_receiver");
  return hre.ethers.getAddress(manifest.cross_chain_receiver);
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  assertNotMainnet({
    mainnet: isMainnetChainId(network.chainId),
    script: "deployFreshBaseSpoke",
    reason: "testnet Base Sepolia spoke only",
  });
  if (Number(network.chainId) !== BASE_SEPOLIA_CHAIN_ID) {
    throw new Error(`Expected Base Sepolia (84532), got chainId ${network.chainId}`);
  }

  const [deployer] = await hre.ethers.getSigners();
  const hubReceiver = loadHubReceiver();
  const linkFunding = hre.ethers.parseEther(process.env.SENDER_LINK_FUNDING || "5");
  log(`network ${network.chainId} deployer ${deployer.address}`);
  log(`hubReceiver ${hubReceiver} selector ${HUB_CHAIN_SELECTOR.toString()}`);

  for (const [label, address] of [
    ["CCIP router", BASE_CCIP_ROUTER],
    ["LINK token", BASE_LINK_TOKEN],
  ]) {
    const code = await hre.ethers.provider.getCode(address);
    if (!code || code === "0x") throw new Error(`${label} ${address} has no code`);
  }

  // Public RPC pools can return a stale pending nonce after a mined tx; serialize explicitly.
  await sleep(1000);
  let nextNonce = await hre.ethers.provider.getTransactionCount(deployer.address, "latest");

  const deployments = {};
  const deployContract = async (label, factoryName, args) => {
    const Factory = await hre.ethers.getContractFactory(factoryName);
    const txReq = await Factory.getDeployTransaction(...args);
    const tx = await deployer.sendTransaction({ ...txReq, nonce: nextNonce });
    const receipt = await tx.wait();
    if (!receipt || !receipt.contractAddress) throw new Error(`${label} deployment failed`);
    nextNonce += 1;
    await sleep(1500);
    log(`${label}: ${receipt.contractAddress} (nonce ${nextNonce - 1}, tx ${receipt.hash}, block ${receipt.blockNumber})`);
    return { address: receipt.contractAddress, tx: receipt.hash, block: receipt.blockNumber };
  };
  const send = async (label, fn) => {
    const tx = await fn({ nonce: nextNonce });
    const receipt = await tx.wait();
    nextNonce += 1;
    await sleep(1500);
    log(`${label}: nonce ${nextNonce - 1}, tx ${receipt.hash}, block ${receipt.blockNumber}`);
    return { tx: receipt.hash, block: receipt.blockNumber };
  };

  log("1. Deploying CrossChainSender...");
  deployments.sender = await deployContract("CrossChainSender", "CrossChainSender", [
    BASE_CCIP_ROUTER,
    BASE_LINK_TOKEN,
    HUB_CHAIN_SELECTOR,
    hubReceiver,
    deployer.address,
  ]);
  const sender = await hre.ethers.getContractAt("CrossChainSender", deployments.sender.address, deployer);

  log("2. Deploying stub RESURGE token and DEADBASE2 demo token...");
  deployments.stubResurge = (
    await deployContract("stub RESURGE", "ERC20Mock", ["RESURGE (Spoke)", "RESURGE", 0])
  ).address;
  deployments.deadCoin = (
    await deployContract("DEADBASE2", "ERC20Mock", [
      "Dead Base Token 2",
      "DEADBASE2",
      hre.ethers.parseEther("1000000"),
    ])
  ).address;

  log("3. Deploying DeadCoinStakingPool implementation and proxy...");
  deployments.poolImplementation = (
    await deployContract("DeadCoinStakingPool impl", "DeadCoinStakingPool", [])
  ).address;

  const Pool = await hre.ethers.getContractFactory("DeadCoinStakingPool");
  const initData = Pool.interface.encodeFunctionData("initialize", [
    deployments.deadCoin,
    deployments.stubResurge,
    deployer.address, // stub distributor (no code -> local fees skipped)
    deployer.address, // pool manager stub
    deployer.address, // testnet timelock/ops
    deployer.address, // treasury
  ]);
  deployments.pool = (
    await deployContract("DeadCoinStakingPool proxy", "ERC1967Proxy", [
      deployments.poolImplementation,
      initData,
    ])
  ).address;

  const pool = await hre.ethers.getContractAt("DeadCoinStakingPool", deployments.pool, deployer);
  await send("pool.setRewardRate(1 RESURGE/s)", (o) =>
    pool.setRewardRate(hre.ethers.parseEther("1"), o)
  );
  await send("pool.setProtocolFee(0)", (o) => pool.setProtocolFee(0, o));
  await send("pool.setCrossChainSender", (o) => pool.setCrossChainSender(deployments.sender.address, o));
  await send("sender.authorizeCaller(pool)", (o) => sender.authorizeCaller(deployments.pool, o));

  let linkFundingRecord = null;
  if (linkFunding > 0n) {
    log(`4. Funding sender with ${hre.ethers.formatEther(linkFunding)} LINK...`);
    const Link = await hre.ethers.getContractAt(
      ["function balanceOf(address) view returns (uint256)", "function transfer(address,uint256) returns (bool)"],
      BASE_LINK_TOKEN,
      deployer
    );
    const balance = await Link.balanceOf(deployer.address);
    if (balance < linkFunding) {
      throw new Error(
        `deployer LINK balance ${hre.ethers.formatEther(balance)} < funding ${hre.ethers.formatEther(linkFunding)}`
      );
    }
    const fund = await send("LINK transfer to sender", (o) =>
      Link.transfer(deployments.sender.address, linkFunding, o)
    );
    linkFundingRecord = { amount: linkFunding.toString(), ...fund };
  }

  const checks = [
    ["hubReceiver", await sender.hubReceiver(), hubReceiver],
    ["hubChainSelector", (await sender.hubChainSelector()).toString(), HUB_CHAIN_SELECTOR.toString()],
    ["pool.crossChainSender", await pool.crossChainSender(), deployments.sender.address],
    ["sender.authorizedCallers(pool)", String(await sender.authorizedCallers(deployments.pool)), "true"],
    ["pool.rewardRatePerSecond", (await pool.rewardRatePerSecond()).toString(), hre.ethers.parseEther("1").toString()],
    ["pool.protocolFeeBps", (await pool.protocolFeeBps()).toString(), "0"],
  ];
  for (const [label, actual, expected] of checks) {
    if (String(actual).toLowerCase() !== String(expected).toLowerCase()) {
      throw new Error(`${label} mismatch: got ${actual}, want ${expected}`);
    }
  }

  const manifest = {
    schema: "resurgence:crosschain-base-spoke:v1",
    generated_at_utc: new Date().toISOString(),
    network: hre.network.name,
    chain_id: Number(network.chainId),
    fresh_hub: true,
    deployer: deployer.address,
    timelock: deployer.address,
    hub_receiver: hubReceiver,
    hub_chain_selector: HUB_CHAIN_SELECTOR.toString(),
    ccip_router: BASE_CCIP_ROUTER,
    link_token: BASE_LINK_TOKEN,
    ...deployments,
    sender_deployment_block: deployments.sender.block,
    link_funding: linkFundingRecord,
    note: "Testnet-only Base Sepolia spoke. Deployer keeps TIMELOCK_ROLE for rehearsal operations; production spoke governance/audit are separate gates.",
  };
  const outFile = path.join(__dirname, "..", MANIFEST);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(manifest, null, 2));
  log(`wrote ${MANIFEST}`);
  log("Next: update Dedi BaaLS relay config and run scripts/proposeFreshCrossChainWiring.js on the hub.");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
