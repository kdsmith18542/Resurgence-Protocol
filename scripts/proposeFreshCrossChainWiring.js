/**
 * proposeFreshCrossChainWiring.js — one governance batch on the fresh hub to wire the
 * Base Sepolia spoke's CCIP and BaaLS relay paths.
 *
 * Proposal calls (all via the hub timelock):
 *   1. RewardDistributor.authorizeBridge(crossChainReceiver)
 *   2. RewardDistributor.setRelaySender(84532, baseSender, true)
 *   3. RewardDistributor.setRelayLimits(maxPerTx, maxPerPeriod, periodDuration)
 *   4. CrossChainReceiver.setAuthorizedSource(10344971235874465080, abi.encode(baseSender))
 *
 * Testnet-only. Steps:
 *   STEP=propose npx hardhat run scripts/proposeFreshCrossChainWiring.js --network arbitrumSepolia
 *   STEP=vote PROPOSAL_ID=<id> npx hardhat run ...
 *   STEP=queue PROPOSAL_ID=<id> npx hardhat run ...
 *   STEP=execute PROPOSAL_ID=<id> npx hardhat run ...
 *
 * Env: PROPOSAL_ID, GAS_LIMIT, RELAY_MAX_PER_TX (default 1000 RESURGE),
 *      RELAY_MAX_PER_PERIOD (default 10000 RESURGE), RELAY_PERIOD_SECONDS (default 86400).
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { assertNotMainnet } = require("./lib/governanceGuard");

const HUB_CHAIN_ID = 421614;
const GOVERNANCE = "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
const REWARD_DISTRIBUTOR = "0xebeD68ba8A11260a1Fe0ee5bC56B5222c6c39ec8";
const BASE_SEPOLIA_CHAIN_ID = 84532;
const BASE_SEPOLIA_SELECTOR = 10344971235874465080n;
const HUB_MANIFEST = "deployments/crosschain-hub-421614.json";
const SPOKE_MANIFEST = "deployments/crosschain-base-spoke-421614.json";
const STATE = ["Pending", "Active", "Canceled", "Defeated", "Succeeded", "Queued", "Expired", "Executed"];
const log = (m) => console.log(`[fresh-crosschain-wiring] ${m}`);

function loadManifest(rel) {
  const file = path.join(__dirname, "..", rel);
  if (!fs.existsSync(file)) throw new Error(`missing ${rel}; deploy the hub receiver and Base spoke first`);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function buildWiring({ receiverAddress, senderAddress, maxPerTx, maxPerPeriod, periodSeconds }) {
  const rdIface = new hre.ethers.Interface([
    "function authorizeBridge(address _bridge)",
    "function setRelaySender(uint256 sourceChainId, address crossChainSender, bool allowed)",
    "function setRelayLimits(uint256 _maxPerTx, uint256 _maxPerPeriod, uint256 _periodDuration)",
  ]);
  const receiverIface = new hre.ethers.Interface([
    "function setAuthorizedSource(uint64 chainSelector, bytes sender)",
  ]);
  const encodedSender = hre.ethers.AbiCoder.defaultAbiCoder().encode(["address"], [senderAddress]);
  return {
    targets: [REWARD_DISTRIBUTOR, REWARD_DISTRIBUTOR, REWARD_DISTRIBUTOR, receiverAddress],
    values: [0n, 0n, 0n, 0n],
    calldatas: [
      rdIface.encodeFunctionData("authorizeBridge", [receiverAddress]),
      rdIface.encodeFunctionData("setRelaySender", [BASE_SEPOLIA_CHAIN_ID, senderAddress, true]),
      rdIface.encodeFunctionData("setRelayLimits", [maxPerTx, maxPerPeriod, periodSeconds]),
      receiverIface.encodeFunctionData("setAuthorizedSource", [BASE_SEPOLIA_SELECTOR, encodedSender]),
    ],
    description:
      "Wire fresh Base Sepolia spoke: authorize CrossChainReceiver, authorize relay sender, " +
      `set relay limits ${hre.ethers.formatEther(maxPerTx)}/${hre.ethers.formatEther(maxPerPeriod)} RESURGE per ${periodSeconds}s, ` +
      `authorize CCIP source ${senderAddress}`,
    encodedSender,
  };
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  assertNotMainnet({
    mainnet: isMainnetChainId(network.chainId),
    script: "proposeFreshCrossChainWiring",
    reason: "fresh testnet hub spoke wiring only",
  });
  if (Number(network.chainId) !== HUB_CHAIN_ID) {
    throw new Error(`Expected Arbitrum Sepolia (421614), got chainId ${network.chainId}`);
  }
  const hub = loadManifest(HUB_MANIFEST);
  const spoke = loadManifest(SPOKE_MANIFEST);
  if (hub.cross_chain_receiver === undefined || spoke.sender?.address === undefined || spoke.pool === undefined) {
    throw new Error("incomplete cross-chain manifests");
  }
  if (String(spoke.hub_receiver).toLowerCase() !== String(hub.cross_chain_receiver).toLowerCase()) {
    throw new Error("Base spoke hub_receiver does not match hub CrossChainReceiver");
  }
  if (String(hub.reward_distributor).toLowerCase() !== REWARD_DISTRIBUTOR.toLowerCase()) {
    throw new Error("hub manifest RewardDistributor mismatch");
  }

  const maxPerTx = hre.ethers.parseEther(process.env.RELAY_MAX_PER_TX || "1000");
  const maxPerPeriod = hre.ethers.parseEther(process.env.RELAY_MAX_PER_PERIOD || "10000");
  const periodSeconds = Number(process.env.RELAY_PERIOD_SECONDS || "86400");
  if (!Number.isInteger(periodSeconds) || periodSeconds <= 0 || periodSeconds > 30 * 86400) {
    throw new Error("RELAY_PERIOD_SECONDS must be a positive integer <= 30 days");
  }
  if (maxPerTx <= 0n || maxPerPeriod <= 0n || maxPerTx > maxPerPeriod) {
    throw new Error("relay limits must be positive and maxPerTx <= maxPerPeriod");
  }

  const [signer] = await hre.ethers.getSigners();
  const gov = await hre.ethers.getContractAt("ResurgenceGovernance", GOVERNANCE, signer);
  const rd = await hre.ethers.getContractAt("RewardDistributor", REWARD_DISTRIBUTOR, signer);
  const receiver = await hre.ethers.getContractAt("CrossChainReceiver", hub.cross_chain_receiver, signer);
  const senderAddress = hre.ethers.getAddress(spoke.sender.address);
  const wiring = buildWiring({
    receiverAddress: hub.cross_chain_receiver,
    senderAddress,
    maxPerTx,
    maxPerPeriod,
    periodSeconds,
  });
  const descHash = hre.ethers.id(wiring.description);
  const step = process.env.STEP || "propose";
  const proposalId = process.env.PROPOSAL_ID ? BigInt(process.env.PROPOSAL_ID) : null;
  const gasLimit = BigInt(process.env.GAS_LIMIT || "2500000");

  log(`signer ${signer.address} step ${step}`);
  log(`receiver ${hub.cross_chain_receiver}, Base sender ${senderAddress}, pool ${spoke.pool}`);

  if (step === "propose") {
    const tx = await gov.propose(
      wiring.targets,
      wiring.values,
      wiring.calldatas,
      wiring.description,
      { gasLimit }
    );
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
    const tx = await gov.castVoteWithReason(proposalId, 1, "Wire fresh Base Sepolia spoke CCIP + relay", { gasLimit });
    await tx.wait();
    log(`voted ${tx.hash}`);
    return;
  }
  if (step === "queue") {
    if (state === 5) return log("already Queued");
    if (state !== 4) throw new Error(`not Succeeded (state ${STATE[state]})`);
    const tx = await gov.queue(
      wiring.targets,
      wiring.values,
      wiring.calldatas,
      descHash,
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
      wiring.targets,
      wiring.values,
      wiring.calldatas,
      descHash,
      { gasLimit }
    );
    await tx.wait();
    log(`executed ${tx.hash}`);

    const bridgeOk = await rd.authorizedBridges(hub.cross_chain_receiver);
    const relaySenderOk = await rd.authorizedRelaySenders(BASE_SEPOLIA_CHAIN_ID, senderAddress);
    const source = await receiver.authorizedSources(BASE_SEPOLIA_SELECTOR);
    const actualMaxTx = await rd.maxRelayMintPerTx();
    const actualMaxPeriod = await rd.maxRelayMintPerPeriod();
    const actualPeriod = await rd.relayPeriodDuration();
    log(`authorizedBridges[receiver]=${bridgeOk}`);
    log(`authorizedRelaySenders[84532][sender]=${relaySenderOk}`);
    log(`authorizedSources[base]=${source}`);
    log(`relayLimits=${hre.ethers.formatEther(actualMaxTx)}/${hre.ethers.formatEther(actualMaxPeriod)} per ${actualPeriod}s`);
    if (
      !bridgeOk ||
      !relaySenderOk ||
      source.toLowerCase() !== wiring.encodedSender.toLowerCase() ||
      actualMaxTx !== maxPerTx ||
      actualMaxPeriod !== maxPerPeriod ||
      actualPeriod !== BigInt(periodSeconds)
    ) {
      throw new Error("post-execution cross-chain wiring readback mismatch");
    }
    return;
  }
  throw new Error(`unknown STEP ${step}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
