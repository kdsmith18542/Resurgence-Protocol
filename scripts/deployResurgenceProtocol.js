const hre = require("hardhat");
const { upgrades } = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");
const { resolveTimelockDelay } = require("./lib/timelockDelay");
const { resolveGovernanceTiming, formatGovernanceTiming } = require("./lib/governanceTiming");
const { assertTrustModel } = require("./lib/trustModel");

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  if (isMainnetChainId(network.chainId) && process.env.ALLOW_MAINNET_DEPLOY !== "1") {
    throw new Error(
      "Refusing mainnet: set ALLOW_MAINNET_DEPLOY=1 only after the mainnet readiness gates pass and the launch runbook is approved"
    );
  }
  const [deployer] = await hre.ethers.getSigners();

  console.log("Deploying contracts with the account:", deployer.address);
  console.log("");

  // 1. Deploy ResurgeToken (UUPS Proxy)
  console.log("1. Deploying ResurgeToken (UUPS proxy)...");
  const ResurgeToken = await hre.ethers.getContractFactory("ResurgeToken");
  const maxSupply = 1000000000000000000000000000n; // 1 billion tokens
  const resurgenceToken = await upgrades.deployProxy(
    ResurgeToken,
    [deployer.address, maxSupply],
    { kind: 'uups' }
  );
  await resurgenceToken.waitForDeployment();
  console.log("   ResurgeToken proxy:", await resurgenceToken.getAddress());
  console.log("");

  // 2. Deploy TimelockController
  console.log("2. Deploying TimelockController...");
  const ResurgenceTimelockController = await hre.ethers.getContractFactory("ResurgenceTimelockController");
  // Mainnet timelocks are floored at 2 days (TODO.md Phase B); testnets stay short.
  const { delay: minDelay } = resolveTimelockDelay({
    chainId: (await hre.ethers.provider.getNetwork()).chainId,
    networkName: hre.network.name,
    requestedDelay: process.env.TIMELOCK_MIN_DELAY,
  });
  const proposers = [deployer.address];
  const executors = [deployer.address];
  const admin = deployer.address;
  const timelockController = await ResurgenceTimelockController.deploy(minDelay, proposers, executors, admin);
  await timelockController.waitForDeployment();
  console.log("   TimelockController:", await timelockController.getAddress());
  console.log("");

  // 3. Deploy RewardDistributor (UUPS Proxy)
  console.log("3. Deploying RewardDistributor (UUPS proxy)...");
  const RewardDistributor = await hre.ethers.getContractFactory("RewardDistributor");
  const initialMaxMintSupply = 500000000n * 10n**18n; // 500 million tokens
  const rewardDistributor = await upgrades.deployProxy(
    RewardDistributor,
    [await resurgenceToken.getAddress(), initialMaxMintSupply, await timelockController.getAddress()],
    { kind: 'uups' }
  );
  await rewardDistributor.waitForDeployment();
  console.log("   RewardDistributor proxy:", await rewardDistributor.getAddress());
  console.log("");

  // 4. Grant MINTER_ROLE to RewardDistributor and TIMELOCK_ROLE to TimelockController
  console.log("4. Granting MINTER_ROLE to RewardDistributor and TIMELOCK_ROLE to Timelock...");
  const MINTER_ROLE = await resurgenceToken.MINTER_ROLE();
  const TIMELOCK_ROLE = await resurgenceToken.TIMELOCK_ROLE();
  await resurgenceToken.grantRole(MINTER_ROLE, await rewardDistributor.getAddress());
  await resurgenceToken.grantRole(TIMELOCK_ROLE, await timelockController.getAddress());
  console.log("   Done");
  console.log("");

  // 5. Deploy DeadCoinStakingPool implementation (logic contract)
  console.log("5. Deploying DeadCoinStakingPool implementation...");
  const DeadCoinStakingPool = await hre.ethers.getContractFactory("DeadCoinStakingPool");
  const stakingPoolImplementation = await DeadCoinStakingPool.deploy();
  await stakingPoolImplementation.waitForDeployment();
  console.log("   Implementation:", await stakingPoolImplementation.getAddress());
  console.log("");

  // 6. Deploy StakingPoolManager (UUPS Proxy)
  console.log("6. Deploying StakingPoolManager (UUPS proxy)...");
  const StakingPoolManager = await hre.ethers.getContractFactory("StakingPoolManager");
  const stakingPoolManager = await upgrades.deployProxy(
    StakingPoolManager,
    [
      await resurgenceToken.getAddress(),
      await rewardDistributor.getAddress(),
      await stakingPoolImplementation.getAddress(),
      await timelockController.getAddress()
    ],
    { kind: 'uups' }
  );
  await stakingPoolManager.waitForDeployment();
  console.log("   StakingPoolManager proxy:", await stakingPoolManager.getAddress());
  console.log("");

  // 6.5. Deploy ResurgeStakingPool (UUPS Proxy)
  console.log("6.5. Deploying ResurgeStakingPool (UUPS proxy)...");
  const ResurgeStakingPool = await hre.ethers.getContractFactory("ResurgeStakingPool");
  const nativeRewardRate = 1000000000000000000n; // 1 RESURGE/sec
  const resurgeStakingPool = await upgrades.deployProxy(
    ResurgeStakingPool,
    [
      await resurgenceToken.getAddress(),
      await rewardDistributor.getAddress(),
      await timelockController.getAddress(),
      nativeRewardRate
    ],
    { kind: 'uups' }
  );
  await resurgeStakingPool.waitForDeployment();
  console.log("   ResurgeStakingPool proxy:", await resurgeStakingPool.getAddress());
  console.log("");

  // 6.6. Authorize ResurgeStakingPool in RewardDistributor
  console.log("6.6. Authorizing ResurgeStakingPool in RewardDistributor...");
  await rewardDistributor.authorizeStakingPool(await resurgeStakingPool.getAddress());
  console.log("   Done");
  console.log("");

  // 7. Deploy ResurgenceGovernance (not upgradeable by design)
  console.log("7. Deploying ResurgenceGovernance...");
  const ResurgenceGovernance = await hre.ethers.getContractFactory("ResurgenceGovernance");
  // Windows are stored in blocks and governance is not upgradeable, so convert the intended
  // durations per chain instead of copying Ethereum block counts (see scripts/lib/governanceTiming.js).
  const governanceTiming = resolveGovernanceTiming({
    chainId: (await hre.ethers.provider.getNetwork()).chainId,
    networkName: hre.network.name,
    votingDelaySeconds: process.env.VOTING_DELAY_SECONDS,
    votingPeriodSeconds: process.env.VOTING_PERIOD_SECONDS,
    votingDelayBlocks: process.env.VOTING_DELAY,
    votingPeriodBlocks: process.env.VOTING_PERIOD,
    blockTimeSeconds: process.env.BLOCK_TIME_SECONDS,
  });
  const votingDelay = governanceTiming.votingDelayBlocks;
  const votingPeriod = governanceTiming.votingPeriodBlocks;
  console.log(`   ${formatGovernanceTiming(governanceTiming)}`);
  const quorumPercentage = 4; // 4%
  const proposalThreshold = 1000n * 10n**18n; // 1000 RESURGE
  const resurgenceGovernance = await ResurgenceGovernance.deploy(
    await resurgenceToken.getAddress(),
    await timelockController.getAddress(),
    await resurgeStakingPool.getAddress(),
    votingDelay,
    votingPeriod,
    quorumPercentage,
    proposalThreshold
  );
  await resurgenceGovernance.waitForDeployment();
  console.log("   ResurgenceGovernance:", await resurgenceGovernance.getAddress());
  console.log("");

  // 8. Configure governance roles in Timelock
  console.log("8. Configuring Timelock roles for Governance...");
  const PROPOSER_ROLE = await timelockController.PROPOSER_ROLE();
  const EXECUTOR_ROLE = await timelockController.EXECUTOR_ROLE();
  const DEFAULT_ADMIN_ROLE = await timelockController.DEFAULT_ADMIN_ROLE();

  const CANCELLER_ROLE = await timelockController.CANCELLER_ROLE();
  await timelockController.grantRole(PROPOSER_ROLE, await resurgenceGovernance.getAddress());
  await timelockController.grantRole(EXECUTOR_ROLE, await resurgenceGovernance.getAddress());
  await timelockController.grantRole(CANCELLER_ROLE, await resurgenceGovernance.getAddress());
  await timelockController.revokeRole(PROPOSER_ROLE, deployer.address);
  await timelockController.revokeRole(EXECUTOR_ROLE, deployer.address);
  await timelockController.revokeRole(CANCELLER_ROLE, deployer.address);
  console.log("   Governance is now proposer and executor");
  console.log("");

  // 8.5. Premint RESURGE for testnet governance bootstrap (deployer still holds MINTER_ROLE)
  const premintAmount = process.env.PREMINT_AMOUNT ? BigInt(process.env.PREMINT_AMOUNT) : 0n;
  if (premintAmount > 0n) {
    const premintTo = process.env.PREMINT_ADDRESS || deployer.address;
    console.log(`8.5. Preminting ${hre.ethers.formatEther(premintAmount)} RESURGE to ${premintTo}...`);
    await resurgenceToken.mint(premintTo, premintAmount);
    if (premintTo.toLowerCase() === deployer.address.toLowerCase()) {
      await resurgenceToken.delegate(deployer.address);
      console.log("     Self-delegated voting power");
    }
    console.log("   Done");
    console.log("");
  }

  // 8.6. Deploy CrossChainReceiver inline (optional — requires CCIP_ROUTER_ADDRESS)
  let crossChainReceiverAddress = null;
  const ccipRouter = process.env.CCIP_ROUTER_ADDRESS;
  if (ccipRouter) {
    console.log("8.6. Deploying CrossChainReceiver on hub (deployer still holds TIMELOCK_ROLE on RewardDistributor)...");
    const CrossChainReceiver = await hre.ethers.getContractFactory("CrossChainReceiver");
    const receiver = await CrossChainReceiver.deploy(
      ccipRouter,
      await rewardDistributor.getAddress(),
      await timelockController.getAddress(),
    );
    await receiver.waitForDeployment();
    crossChainReceiverAddress = await receiver.getAddress();
    console.log(`   CrossChainReceiver: ${crossChainReceiverAddress}`);

    await rewardDistributor.authorizeBridge(crossChainReceiverAddress);
    console.log("   Authorized in RewardDistributor");

    const DEFAULT_ADMIN_ROLE_CCR = await receiver.DEFAULT_ADMIN_ROLE();
    const TIMELOCK_ROLE_CCR = await receiver.TIMELOCK_ROLE();
    await receiver.renounceRole(TIMELOCK_ROLE_CCR, deployer.address);
    await receiver.renounceRole(DEFAULT_ADMIN_ROLE_CCR, deployer.address);
    console.log("   Deployer roles renounced — Timelock governs");
    console.log("");
  }

  // 9. Transfer all admin roles to Timelock
  console.log("9. Transferring admin roles to Timelock...");
  await resurgenceToken.grantRole(DEFAULT_ADMIN_ROLE, await timelockController.getAddress());
  // Revoke deployer's privileged roles before losing DEFAULT_ADMIN_ROLE.
  // Without this the deployer EOA retains unconstrained minting and pause power forever.
  const PAUSER_ROLE = await resurgenceToken.PAUSER_ROLE();
  await resurgenceToken.revokeRole(MINTER_ROLE, deployer.address);
  await resurgenceToken.revokeRole(PAUSER_ROLE, deployer.address);
  await resurgenceToken.revokeRole(TIMELOCK_ROLE, deployer.address);
  await resurgenceToken.renounceRole(DEFAULT_ADMIN_ROLE, deployer.address);
  console.log("   ResurgeToken admin -> Timelock (MINTER_ROLE + PAUSER_ROLE revoked from deployer)");
  console.log("");

  // 9.5. Grant manager TIMELOCK_ROLE on the distributor so addStakingPool can authorize/deauthorize pools
  console.log("9.5. Granting StakingPoolManager TIMELOCK_ROLE on RewardDistributor...");
  await rewardDistributor.grantRole(await rewardDistributor.TIMELOCK_ROLE(), await stakingPoolManager.getAddress());
  console.log("   Done");
  console.log("");

  // 10. Renounce temporary deployer roles in other contracts
  console.log("10. Renouncing temporary deployer roles...");
  await rewardDistributor.renounceRole(DEFAULT_ADMIN_ROLE, deployer.address);
  await rewardDistributor.renounceRole(await rewardDistributor.TIMELOCK_ROLE(), deployer.address);
  
  await stakingPoolManager.renounceRole(DEFAULT_ADMIN_ROLE, deployer.address);
  await stakingPoolManager.renounceRole(await stakingPoolManager.TIMELOCK_ROLE(), deployer.address);
  
  await resurgeStakingPool.renounceRole(DEFAULT_ADMIN_ROLE, deployer.address);
  await resurgeStakingPool.renounceRole(await resurgeStakingPool.TIMELOCK_ROLE(), deployer.address);

  // Renounce the deployer's admin over the Timelock itself (Timelock self-administers in OZ v5)
  await timelockController.renounceRole(DEFAULT_ADMIN_ROLE, deployer.address);
  console.log("    Done");
  console.log("");

  // 11. Prove the trust model rather than assuming it. A deployment that leaves admin on an EOA
  // must fail loudly here, not months later during a role review.
  console.log("11. Verifying the post-deployment trust model...");
  await assertTrustModel({
    timelockAddress: await timelockController.getAddress(),
    deployerAddress: deployer.address,
    getCode: (addr) => hre.ethers.provider.getCode(addr),
    probes: [
      { label: "ResurgeToken", contract: resurgenceToken, roleName: "TIMELOCK_ROLE" },
      { label: "ResurgeToken", contract: resurgenceToken, roleName: "DEFAULT_ADMIN_ROLE" },
      { label: "RewardDistributor", contract: rewardDistributor, roleName: "TIMELOCK_ROLE" },
      { label: "RewardDistributor", contract: rewardDistributor, roleName: "DEFAULT_ADMIN_ROLE" },
      { label: "StakingPoolManager", contract: stakingPoolManager, roleName: "TIMELOCK_ROLE" },
      { label: "StakingPoolManager", contract: stakingPoolManager, roleName: "DEFAULT_ADMIN_ROLE" },
      { label: "ResurgeStakingPool", contract: resurgeStakingPool, roleName: "TIMELOCK_ROLE" },
      { label: "ResurgeStakingPool", contract: resurgeStakingPool, roleName: "DEFAULT_ADMIN_ROLE" },
    ],
  });
  console.log("    Trust model verified: timelock holds every privileged role, deployer holds none");
  console.log("");

  console.log("=== Deployment Complete ===");
  console.log("ResurgeToken (proxy):        ", await resurgenceToken.getAddress());
  console.log("TimelockController:           ", await timelockController.getAddress());
  console.log("RewardDistributor (proxy):    ", await rewardDistributor.getAddress());
  console.log("DeadCoinStakingPool (impl):   ", await stakingPoolImplementation.getAddress());
  console.log("ResurgeStakingPool (proxy):  ", await resurgeStakingPool.getAddress());
  console.log("StakingPoolManager (proxy):   ", await stakingPoolManager.getAddress());
  console.log("ResurgenceGovernance:         ", await resurgenceGovernance.getAddress());
  if (crossChainReceiverAddress) {
    console.log("CrossChainReceiver:           ", crossChainReceiverAddress);
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
