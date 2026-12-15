/**
 * testFreshBaseSpokeE2E.js — exercise the fresh Base Sepolia spoke's relay and CCIP paths.
 *
 * Prerequisites:
 *   - deployments/crosschain-hub-421614.json and crosschain-base-spoke-421614.json exist
 *   - scripts/proposeFreshCrossChainWiring.js executed on the hub
 *   - Dedi BaaLS RelayWatcher is configured for the Base Sepolia sender
 *
 * Steps (each is resumable/idempotent via deployments/base-spoke-e2e-421614.json):
 *   STEP=relay npx hardhat run scripts/testFreshBaseSpokeE2E.js --network baseSepolia
 *   STEP=ccip  npx hardhat run scripts/testFreshBaseSpokeE2E.js --network baseSepolia
 *
 * Env: RELAY_WAIT_SECONDS (default 240), CCIP_WAIT_SECONDS (default 120),
 *      HUB_RPC_URL (default https://sepolia-rollup.arbitrum.io/rpc),
 *      POLL_MS (default 5000), STAKE_AMOUNT (default 1000 DEADBASE2).
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { assertNotMainnet } = require("./lib/governanceGuard");

const HUB_CHAIN_ID = 421614;
const HUB_TOKEN = "0x235dc81977E6293e0F4a5A57E7f52bE064c9397c";
const HUB_MANIFEST = "deployments/crosschain-hub-421614.json";
const SPOKE_MANIFEST = "deployments/crosschain-base-spoke-421614.json";
const E2E_MANIFEST = "deployments/base-spoke-e2e-421614.json";
const log = (m) => console.log(`[base-spoke-e2e] ${m}`);

function readJson(rel, fallback = null) {
  const file = path.join(__dirname, "..", rel);
  if (!fs.existsSync(file)) {
    if (fallback !== null) return fallback;
    throw new Error(`missing ${rel}`);
  }
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function writeJson(rel, data) {
  const file = path.join(__dirname, "..", rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function poll(label, fn, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await fn();
    if (last) return last;
    log(`${label}: not yet (${Math.round((deadline - Date.now()) / 1000)}s left)`);
    await sleep(pollMs);
  }
  return null;
}

async function ensureStake(pool, deadCoin, deployer, stakeAmount) {
  const staked = await pool.userStakedAmount(deployer.address);
  if (staked >= stakeAmount) {
    log(`stake already ${hre.ethers.formatEther(staked)} DEADBASE2`);
    return null;
  }
  const balance = await deadCoin.balanceOf(deployer.address);
  if (balance < stakeAmount) throw new Error(`deployer DEADBASE2 balance ${balance} < ${stakeAmount}`);
  const approveTx = await deadCoin.approve(await pool.getAddress(), stakeAmount);
  await approveTx.wait();
  const stakeTx = await pool.stake(stakeAmount);
  const receipt = await stakeTx.wait();
  log(`staked ${hre.ethers.formatEther(stakeAmount)} DEADBASE2 (tx ${receipt.hash})`);
  return { approve_tx: approveTx.hash, stake_tx: receipt.hash };
}

async function waitRewards(pool, deployer, minWei, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const earned = await pool.earned(deployer.address);
    if (earned >= minWei) return earned;
    await sleep(1000);
  }
  throw new Error("timed out waiting for accrued rewards");
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  assertNotMainnet({
    mainnet: isMainnetChainId(network.chainId),
    script: "testFreshBaseSpokeE2E",
    reason: "testnet Base Sepolia spoke only",
  });
  if (Number(network.chainId) !== 84532) {
    throw new Error(`Expected Base Sepolia (84532), got chainId ${network.chainId}`);
  }
  const step = process.env.STEP || "relay";
  if (!["relay", "ccip"].includes(step)) throw new Error("STEP must be relay or ccip");

  const hub = readJson(HUB_MANIFEST);
  const spoke = readJson(SPOKE_MANIFEST, null);
  if (!spoke) throw new Error(`missing ${SPOKE_MANIFEST}; deploy the Base spoke first`);
  if (spoke.pool === undefined || spoke.sender?.address === undefined || spoke.deadCoin === undefined) {
    throw new Error("incomplete Base spoke manifest");
  }
  const evidence = readJson(E2E_MANIFEST, {
    schema: "resurgence:base-spoke-e2e:v1",
    generated_at_utc: new Date().toISOString(),
    hub_chain_id: HUB_CHAIN_ID,
    base_chain_id: 84532,
    receiver: hub.cross_chain_receiver,
    sender: spoke.sender.address,
    pool: spoke.pool,
    dead_coin: spoke.deadCoin,
  });

  const [deployer] = await hre.ethers.getSigners();
  const baseProvider = hre.ethers.provider;
  const hubProvider = new hre.ethers.JsonRpcProvider(
    process.env.HUB_RPC_URL || "https://sepolia-rollup.arbitrum.io/rpc",
    HUB_CHAIN_ID
  );
  const pool = await hre.ethers.getContractAt("DeadCoinStakingPool", spoke.pool, deployer);
  const sender = await hre.ethers.getContractAt("CrossChainSender", spoke.sender.address, deployer);
  const deadCoin = await hre.ethers.getContractAt("ERC20Mock", spoke.deadCoin, deployer);
  const hubToken = await hre.ethers.getContractAt("ResurgeToken", HUB_TOKEN, hubProvider);
  const rd = await hre.ethers.getContractAt("RewardDistributor", hub.reward_distributor, hubProvider);
  const receiver = await hre.ethers.getContractAt("CrossChainReceiver", hub.cross_chain_receiver, hubProvider);

  const stakeAmount = hre.ethers.parseEther(process.env.STAKE_AMOUNT || "1000");
  const pollMs = Number(process.env.POLL_MS || "5000");
  log(`step ${step} signer ${deployer.address} pool ${spoke.pool} sender ${spoke.sender.address}`);
  evidence.deployer = deployer.address;

  if (step === "relay") {
    if (evidence.relay?.processed === true) {
      log(`relay already processed: ${JSON.stringify(evidence.relay)}`);
      return;
    }
    const stakeRecord = await ensureStake(pool, deadCoin, deployer, stakeAmount);
    if (stakeRecord) {
      evidence.stake = { ...(evidence.stake || {}), ...stakeRecord };
      writeJson(E2E_MANIFEST, evidence);
    }

    let relay = evidence.relay;
    if (!relay?.tx_hash) {
      const earned = await waitRewards(pool, deployer, 1n);
      const hubBefore = await hubToken.balanceOf(deployer.address);
      log(`claiming relay reward ~${hre.ethers.formatEther(earned)} RESURGE (hub balance ${hre.ethers.formatEther(hubBefore)})`);
      const tx = await pool.bridgeClaimRelay();
      const receipt = await tx.wait();
      const claimedEv = receipt.logs
        .map((l) => { try { return pool.interface.parseLog(l); } catch { return null; } })
        .find((e) => e?.name === "BridgeClaimed");
      const requestedEv = receipt.logs
        .map((l) => { try { return sender.interface.parseLog(l); } catch { return null; } })
        .find((e) => e?.name === "BridgeClaimRequested");
      if (!claimedEv || !requestedEv) throw new Error("BridgeClaimed/BridgeClaimRequested event not found");
      const amount = requestedEv.args.amount;
      const nonce = requestedEv.args.nonce;
      const relayKey = hre.ethers.solidityPackedKeccak256(
        ["uint256", "address", "uint256"],
        [84532, spoke.sender.address, nonce]
      );
      relay = {
        tx_hash: receipt.hash,
        block: receipt.blockNumber,
        staker: requestedEv.args.staker,
        amount: amount.toString(),
        nonce: nonce.toString(),
        relay_key: relayKey,
        hub_balance_before: hubBefore.toString(),
        processed: false,
      };
      evidence.relay = relay;
      writeJson(E2E_MANIFEST, evidence);
      log(`relay claim sent tx=${relay.tx_hash} amount=${hre.ethers.formatEther(amount)} RESURGE nonce=${nonce}`);
    } else if (evidence.relay.hub_balance_before === undefined) {
      evidence.relay.hub_balance_before = (await hubToken.balanceOf(deployer.address)).toString();
    }

    const waitMs = Number(process.env.RELAY_WAIT_SECONDS || "240") * 1000;
    const done = await poll(
      "BaaLS relay mintForRelay",
      async () => (await rd.processedRelays(evidence.relay.relay_key)) ? true : null,
      waitMs,
      pollMs
    );
    if (!done) {
      evidence.relay = { ...evidence.relay, processed: false, note: "still pending; rerun STEP=relay to keep polling" };
      writeJson(E2E_MANIFEST, evidence);
      throw new Error("relay not processed before timeout; BaaLS watcher may still be catching up");
    }
    const hubAfter = await hubToken.balanceOf(deployer.address);
    const delta = hubAfter - BigInt(evidence.relay.hub_balance_before);
    const { note: _pendingNote, ...relayFinal } = evidence.relay;
    evidence.relay = {
      ...relayFinal,
      processed: true,
      hub_balance_after: hubAfter.toString(),
      hub_balance_delta: delta.toString(),
      verified_at_utc: new Date().toISOString(),
    };
    writeJson(E2E_MANIFEST, evidence);
    log(`relay processed on hub: balance delta ${hre.ethers.formatEther(delta)} RESURGE`);
    if (delta !== BigInt(evidence.relay.amount)) {
      throw new Error(`relay balance delta ${delta} != claim amount ${evidence.relay.amount}`);
    }
    log("RELAY E2E OK");
    return;
  }

  // CCIP path
  if (evidence.ccip?.processed === true) {
    log(`ccip already processed: messageId ${evidence.ccip.message_id}`);
    return;
  }
  if (process.env.RESET_CCIP_PENDING === "1" && evidence.ccip) {
    log(`discarding pending CCIP record ${evidence.ccip.message_id} for a fresh retry`);
    delete evidence.ccip;
    writeJson(E2E_MANIFEST, evidence);
  }
  const stakeRecord = await ensureStake(pool, deadCoin, deployer, stakeAmount);
  if (stakeRecord) {
    evidence.stake = { ...(evidence.stake || {}), ...stakeRecord };
    writeJson(E2E_MANIFEST, evidence);
  }

  if (!evidence.ccip?.message_id) {
    const earned = await waitRewards(pool, deployer, 1n);
    const hubBefore = await hubToken.balanceOf(deployer.address);
    const linkIface = new hre.ethers.Interface([
      "function balanceOf(address) view returns (uint256)",
      "function decimals() view returns (uint8)",
    ]);
    const link = new hre.ethers.Contract(spoke.link_token, linkIface, baseProvider);
    const senderLinkBefore = await link.balanceOf(spoke.sender.address);
    log(`claiming CCIP reward ~${hre.ethers.formatEther(earned)} RESURGE (sender LINK ${hre.ethers.formatEther(senderLinkBefore)})`);
    const tx = await pool.bridgeClaim();
    const receipt = await tx.wait();
    const claimedEv = receipt.logs
      .map((l) => { try { return pool.interface.parseLog(l); } catch { return null; } })
      .find((e) => e?.name === "BridgeClaimed");
    const sentEv = receipt.logs
      .map((l) => { try { return sender.interface.parseLog(l); } catch { return null; } })
      .find((e) => e?.name === "RewardClaimSent");
    if (!claimedEv || !sentEv) throw new Error("BridgeClaimed/RewardClaimSent event not found");
    const senderLinkAfter = await link.balanceOf(spoke.sender.address);
    evidence.ccip = {
      tx_hash: receipt.hash,
      block: receipt.blockNumber,
      user: sentEv.args.user,
      amount: sentEv.args.amount.toString(),
      message_id: sentEv.args.messageId,
      ccip_fee: sentEv.args.ccipFee.toString(),
      sender_link_before: senderLinkBefore.toString(),
      sender_link_after: senderLinkAfter.toString(),
      hub_balance_before: hubBefore.toString(),
      processed: false,
    };
    writeJson(E2E_MANIFEST, evidence);
    log(`CCIP message sent tx=${receipt.hash} messageId=${sentEv.args.messageId} fee=${hre.ethers.formatEther(sentEv.args.ccipFee)} LINK`);
    log(`explorer: https://ccip.chain.link/tx/${receipt.hash}`);
  }

  const waitMs = Number(process.env.CCIP_WAIT_SECONDS || "120") * 1000;
  const done = await poll(
    "CCIP hub delivery",
    async () => (await receiver.processedMessages(evidence.ccip.message_id)) ? true : null,
    waitMs,
    pollMs
  );
  if (!done) {
    evidence.ccip = { ...evidence.ccip, processed: false, note: "still in flight; rerun STEP=ccip to keep polling" };
    writeJson(E2E_MANIFEST, evidence);
    throw new Error("CCIP message not delivered before timeout; rerun STEP=ccip");
  }
  const hubAfter = await hubToken.balanceOf(deployer.address);
  const delta = hubAfter - BigInt(evidence.ccip.hub_balance_before);
  const { note: _pendingNote, ...ccipFinal } = evidence.ccip;
  evidence.ccip = {
    ...ccipFinal,
    processed: true,
    hub_balance_after: hubAfter.toString(),
    hub_balance_delta: delta.toString(),
    verified_at_utc: new Date().toISOString(),
  };
  writeJson(E2E_MANIFEST, evidence);
  log(`CCIP delivered on hub: balance delta ${hre.ethers.formatEther(delta)} RESURGE`);
  if (delta !== BigInt(evidence.ccip.amount)) {
    throw new Error(`CCIP balance delta ${delta} != claim amount ${evidence.ccip.amount}`);
  }
  log("CCIP E2E OK");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
