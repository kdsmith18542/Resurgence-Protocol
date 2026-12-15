/**
 * deployVesting.js — deploy the premint vesting wallet and rehearse it on testnet.
 *
 * The wallet is an OpenZeppelin VestingWalletCliff: four-year linear vest, one-year cliff,
 * non-revocable, owned by the DAO timelock. The deployer temporarily owns it so it can
 * delegate the vesting votes before handing ownership to the timelock; the tokens never
 * leave the vesting contract after the transfer.
 *
 * Mainnet requires ALLOW_MAINNET_DEPLOY=1, explicit VESTING_TOKEN/VESTING_TIMELOCK, and an
 * explicit governance-controlled VESTING_DELEGATE (deployed contract, never the deployer signer).
 *
 * Env: VESTING_TOKEN, VESTING_TIMELOCK, VESTING_DELEGATE, VESTING_AMOUNT, VESTING_DURATION,
 *      VESTING_CLIFF, VESTING_START, VESTING_MANIFEST, DRY_RUN, ALLOW_MAINNET_DEPLOY.
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { requireMainnetEnvAddresses } = require("./lib/governanceGuard");

const log = (m) => console.log(`[vesting] ${m}`);
const YEAR = 365 * 24 * 60 * 60;

const TOKEN = (process.env.VESTING_TOKEN || "0x235dc81977E6293e0F4a5A57E7f52bE064c9397c").trim();
const TIMELOCK = (process.env.VESTING_TIMELOCK || "0xe404D4A415b956804383b0252C56C4aC8Fd7792B").trim();
const AMOUNT = hre.ethers.parseEther(process.env.VESTING_AMOUNT || "990000");
const DURATION = BigInt(process.env.VESTING_DURATION || String(4 * YEAR));
const CLIFF = BigInt(process.env.VESTING_CLIFF || String(YEAR));
const MANIFEST = process.env.VESTING_MANIFEST || "deployments/vesting-20261214.json";

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  const mainnet = isMainnetChainId(network.chainId);
  if (mainnet && process.env.ALLOW_MAINNET_DEPLOY !== "1") {
    throw new Error(
      "Refusing mainnet: set ALLOW_MAINNET_DEPLOY=1 only after the mainnet readiness gates pass and the production vesting plan is approved"
    );
  }
  requireMainnetEnvAddresses({
    mainnet,
    env: process.env,
    keys: ["VESTING_TOKEN", "VESTING_TIMELOCK", "VESTING_DELEGATE"],
  });

  const [signer] = await hre.ethers.getSigners();
  const delegateRaw = process.env.VESTING_DELEGATE;
  let DELEGATE = signer.address;
  if (delegateRaw !== undefined && delegateRaw !== "") {
    const trimmed = String(delegateRaw).trim();
    if (!hre.ethers.isAddress(trimmed) || /^0x0{40}$/i.test(trimmed)) {
      throw new Error("VESTING_DELEGATE must be a valid non-zero address");
    }
    DELEGATE = hre.ethers.getAddress(trimmed);
  }
  if (mainnet) {
    if (!hre.ethers.isAddress(TOKEN) || /^0x0{40}$/i.test(TOKEN)) {
      throw new Error("Refusing mainnet: VESTING_TOKEN must be a valid production address");
    }
    if (!hre.ethers.isAddress(TIMELOCK) || /^0x0{40}$/i.test(TIMELOCK)) {
      throw new Error("Refusing mainnet: VESTING_TIMELOCK must be a valid production address");
    }
    if (DELEGATE.toLowerCase() === signer.address.toLowerCase()) {
      throw new Error(
        "Refusing mainnet: VESTING_DELEGATE must not be the deployer signer; use a governance-controlled multisig/timelock"
      );
    }
    for (const [label, address] of [["VESTING_TOKEN", TOKEN], ["VESTING_TIMELOCK", TIMELOCK], ["VESTING_DELEGATE", DELEGATE]]) {
      const code = await hre.ethers.provider.getCode(address);
      if (!code || code === "0x") {
        throw new Error(`Refusing mainnet: ${label} ${address} has no deployed code`);
      }
    }
  }
  const token = await hre.ethers.getContractAt("ResurgeToken", TOKEN, signer);
  const start = process.env.VESTING_START
    ? BigInt(process.env.VESTING_START)
    : BigInt((await hre.ethers.provider.getBlock("latest")).timestamp) + 60n;

  log(`signer ${signer.address}`);
  log(`token ${TOKEN}, timelock ${TIMELOCK}, votes delegatee ${DELEGATE}`);
  log(`amount ${hre.ethers.formatEther(AMOUNT)}, start ${start}, cliff ${CLIFF}s, duration ${DURATION}s`);

  const balance = await token.balanceOf(signer.address);
  if (balance < AMOUNT) throw new Error(`signer holds ${balance}, need ${AMOUNT}`);
  if (process.env.DRY_RUN === "1") {
    log("dry run: not deploying");
    return;
  }

  const Factory = await hre.ethers.getContractFactory("ResurgeVesting", signer);
  const vesting = await Factory.deploy(signer.address, start, DURATION, CLIFF, TOKEN);
  await vesting.waitForDeployment();
  const address = await vesting.getAddress();
  const deployTx = vesting.deploymentTransaction();
  log(`deployed ${address} (tx ${deployTx ? deployTx.hash : "n/a"})`);

  // Delegate before moving the tokens: when the balance arrives, these votes follow it.
  const delegateTx = await vesting.connect(signer).delegate(DELEGATE);
  await delegateTx.wait();
  log(`delegated to ${DELEGATE} (tx ${delegateTx.hash})`);

  const transferOwnershipTx = await vesting.connect(signer).transferOwnership(TIMELOCK);
  await transferOwnershipTx.wait();
  log(`ownership -> ${TIMELOCK} (tx ${transferOwnershipTx.hash})`);

  const fundTx = await token.connect(signer).transfer(address, AMOUNT);
  await fundTx.wait();
  log(`funded ${hre.ethers.formatEther(AMOUNT)} (tx ${fundTx.hash})`);

  const manifest = {
    schema: "resurgence:vesting:v1",
    generated_at_utc: new Date().toISOString(),
    token: TOKEN,
    vesting: address,
    beneficiary: TIMELOCK,
    amount: AMOUNT.toString(),
    start: start.toString(),
    cliff_seconds: CLIFF.toString(),
    duration_seconds: DURATION.toString(),
    owner: await vesting.owner(),
    votes_delegatee: await token.delegates(address),
    deploy_tx: deployTx ? deployTx.hash : null,
    delegate_tx: delegateTx.hash,
    transfer_ownership_tx: transferOwnershipTx.hash,
    fund_tx: fundTx.hash,
  };
  const file = path.join(__dirname, "..", MANIFEST);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  log(`wrote ${MANIFEST}`);

  const votes = await token.getVotes(signer.address);
  const delegateVotes = await token.getVotes(DELEGATE);
  log(`vesting balance ${hre.ethers.formatEther(await token.balanceOf(address))}`);
  log(`signer balance ${hre.ethers.formatEther(await token.balanceOf(signer.address))}, votes ${hre.ethers.formatEther(votes)}`);
  log(`delegatee ${DELEGATE} votes ${hre.ethers.formatEther(delegateVotes)}`);
  if ((await vesting.owner()).toLowerCase() !== TIMELOCK.toLowerCase()) throw new Error("owner mismatch");
  if ((await token.delegates(address)).toLowerCase() !== DELEGATE.toLowerCase()) throw new Error("delegate mismatch");
  log("checks OK");
}

main().catch((e) => { console.error(e); process.exit(1); });
