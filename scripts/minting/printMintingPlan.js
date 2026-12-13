/**
 * printMintingPlan.js
 *
 * READ-ONLY. Prints the minting-limit plan for the connected chain, the contract setter each
 * value maps to, and the governance calldata to schedule it on the timelock.
 *
 * Usage:
 *   npx hardhat run scripts/minting/printMintingPlan.js --network arbitrumSepolia
 *   npx hardhat run scripts/minting/printMintingPlan.js --network arbitrum
 *
 * Options come from the environment because Hardhat 2 does not forward script arguments:
 *   MINTING_REWARD_DISTRIBUTOR     RewardDistributor proxy address
 *   MINTING_DORMANCY_CONTROLLER    DormancyRewardController proxy address
 *   MINTING_CLAIM_REGISTRY         LegacyClaimRegistry proxy address
 *   MINTING_SP1_VERIFIER           SP1DormancyVerifier address
 *   MINTING_PROPOSAL_DESCRIPTION   Overrides the default proposal description
 *
 * The script never sends a transaction. It takes no signer, makes no state-changing call, and
 * reads only the chain id from the provider. It refuses to run when the provider's chain id has
 * no params file (for example the in-process "hardhat" network, chain 31337) or when the hardhat
 * network config disagrees with the RPC it points at.
 *
 * The launch numbers in params.<network>.js keep every non-staking claim path off. The JSON this
 * prints is what a human copies into the repo's existing propose/queue tooling
 * (scripts/proposeRelayMinterRole.js:42-55 shows the governance.propose shape).
 */

const hre = require("hardhat");

const PARAM_SETS = [require("./params.testnet.js"), require("./params.mainnet.js")];
const BY_CHAIN_ID = new Map(PARAM_SETS.map((p) => [Number(p.chainId), p]));
const CHAINS = ["bitcoin", "dogecoin"];
const ZERO = "0";

function log(msg) {
  console.log(`[printMintingPlan] ${msg}`);
}

/** Render a wei/seconds/blocks value for a human table. */
function render(unit, value) {
  if (unit === "wei") {
    const wei = BigInt(value);
    if (wei === 0n) return "0 RESURGE (off)";
    const whole = wei / 10n ** 18n;
    const frac = wei % 10n ** 18n;
    const decimals = frac ? `.${frac.toString().padStart(18, "0").replace(/0+$/, "")}` : "";
    return `${whole}${decimals} RESURGE`;
  }
  if (unit === "seconds") {
    const s = Number(value);
    if (s === 0) return "0 s (off)";
    const spell = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
    const human =
      s % 86400 === 0 ? spell(s / 86400, "day") : s % 3600 === 0 ? spell(s / 3600, "hour") : null;
    return human ? `${s} s (${human})` : `${s} s`;
  }
  return `${value} blocks`;
}

function printTable(headers, rows) {
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (cells) => `| ${cells.map((c, i) => String(c).padEnd(widths[i])).join(" | ")} |`;
  console.log(line(headers));
  console.log(`|${widths.map((w) => "-".repeat(w + 2)).join("|")}|`);
  for (const row of rows) console.log(line(row));
}

function resolveAddresses(params) {
  const out = {};
  for (const [key, envName] of Object.entries(params.addressEnv)) {
    const raw = params.addresses[key];
    if (!raw) {
      throw new Error(
        `Missing ${envName}: ${params.paramsFile} carries no ${key} address for ${params.network}. ` +
          "Set the env var to the address you have verified; this script will not guess one."
      );
    }
    if (!hre.ethers.isAddress(raw)) throw new Error(`${envName} is not an address: ${raw}`);
    out[key] = hre.ethers.getAddress(raw); // checksummed
  }
  return out;
}

async function loadContracts(addresses) {
  const [rewardDistributor, controller, registry, verifier] = await Promise.all([
    hre.ethers.getContractAt("RewardDistributor", addresses.rewardDistributor),
    hre.ethers.getContractAt("DormancyRewardController", addresses.dormancyController),
    hre.ethers.getContractAt("LegacyClaimRegistry", addresses.claimRegistry),
    hre.ethers.getContractAt("SP1DormancyVerifier", addresses.sp1DormancyVerifier),
  ]);
  return { rewardDistributor, controller, registry, verifier };
}

/**
 * Build the timelock calls for one set of values (launch or whenEnabled).
 * `label` only appears in per-call descriptions.
 */
function buildCalls({ contracts, addresses, values, label }) {
  const calls = [];
  const add = (entry) => calls.push(entry);

  add({
    key: "epochDuration",
    unit: "seconds",
    value: BigInt(values.epochDuration),
    setter: "DormancyRewardController.setEpochDuration(uint256)",
    target: addresses.dormancyController,
    calldata: contracts.controller.interface.encodeFunctionData("setEpochDuration", [values.epochDuration]),
    description: `${label} epochDuration = ${values.epochDuration} s`,
    note: "Takes effect at the next epoch reset, not immediately (DormancyRewardController.sol:310-314).",
  });

  for (const [key, setter] of [
    ["maxRewardPerWalletPerEpoch", "setMaxRewardPerWalletPerEpoch"],
    ["maxRewardPerChainPerEpoch", "setMaxRewardPerChainPerEpoch"],
    ["maxRewardGlobalPerEpoch", "setMaxRewardGlobalPerEpoch"],
  ]) {
    add({
      key,
      unit: "wei",
      value: BigInt(values[key]),
      setter: `DormancyRewardController.${setter}(uint256)`,
      target: addresses.dormancyController,
      calldata: contracts.controller.interface.encodeFunctionData(setter, [values[key]]),
      description: `${label} ${key} = ${values[key]} wei`,
      note: key === "maxRewardGlobalPerEpoch" ? "0 blocks minting through the controller (:297-298)." : "",
    });
  }

  add({
    key: "relay",
    unit: "wei",
    // Three numbers in one call, so the table shows them as one string rather than a sum.
    display: `perTx ${render("wei", values.relay.maxRelayMintPerTx)} / period ${render(
      "wei",
      values.relay.maxRelayMintPerPeriod
    )} / ${render("seconds", values.relay.relayPeriodDuration)}`,
    value: BigInt(values.relay.maxRelayMintPerPeriod),
    setter: "RewardDistributor.setRelayLimits(uint256,uint256,uint256)",
    target: addresses.rewardDistributor,
    calldata: contracts.rewardDistributor.interface.encodeFunctionData("setRelayLimits", [
      values.relay.maxRelayMintPerTx,
      values.relay.maxRelayMintPerPeriod,
      values.relay.relayPeriodDuration,
    ]),
    description:
      `${label} relay limits = (${values.relay.maxRelayMintPerTx}, ` +
      `${values.relay.maxRelayMintPerPeriod}, ${values.relay.relayPeriodDuration}s)`,
    note: "Any zero disables mintForRelay; per-tx <= per-period and period <= 30 days (:290-292, :318-319).",
  });

  add({
    key: "sp1RewardAmount",
    unit: "wei",
    value: BigInt(values.sp1RewardAmount),
    setter: "RewardDistributor.setSP1RewardAmount(uint256)",
    target: addresses.rewardDistributor,
    calldata: contracts.rewardDistributor.interface.encodeFunctionData("setSP1RewardAmount", [values.sp1RewardAmount]),
    description: `${label} sp1RewardAmount = ${values.sp1RewardAmount} wei`,
    note: "verifyAndMint has no epoch cap (:491-493); keep this and the role at 0/unheld.",
  });

  for (const chain of CHAINS) {
    add({
      key: `zkRewardPerClaim.${chain}`,
      unit: "wei",
      value: BigInt(values.zkRewardPerClaim[chain]),
      setter: "LegacyClaimRegistry.setZkRewardPerClaim(bytes32,uint256)",
      target: addresses.claimRegistry,
      calldata: contracts.registry.interface.encodeFunctionData("setZkRewardPerClaim", [
        hre.ethers.encodeBytes32String(chain),
        values.zkRewardPerClaim[chain],
      ]),
      description: `${label} zkRewardPerClaim(${chain}) = ${values.zkRewardPerClaim[chain]} wei`,
      note: "0 makes submitZkDormancyClaim revert ZkRewardNotSet (LegacyClaimRegistry.sol:404-406).",
    });
  }

  for (const chain of CHAINS) {
    add({
      key: `minThresholdBlocks.${chain}`,
      unit: "blocks",
      value: BigInt(values.minThresholdBlocks[chain]),
      setter: "SP1DormancyVerifier.setMinThresholdBlocks(bytes32,uint64)",
      target: addresses.sp1DormancyVerifier,
      calldata: contracts.verifier.interface.encodeFunctionData("setMinThresholdBlocks", [
        hre.ethers.encodeBytes32String(chain),
        values.minThresholdBlocks[chain],
      ]),
      description: `${label} minThresholdBlocks(${chain}) = ${values.minThresholdBlocks[chain]} blocks`,
      note: "OnlyOwner: the SP1DormancyVerifier owner must already be the timelock (SP1Verifier.sol:20-26, :260-265).",
    });
  }

  return calls;
}

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  const chainId = Number(network.chainId);
  const configured = hre.network.config.chainId === undefined ? undefined : Number(hre.network.config.chainId);

  if (configured !== undefined && configured !== chainId) {
    throw new Error(
      `Hardhat network "${hre.network.name}" is configured for chain ${configured} but the RPC reports ` +
        `chain ${chainId}. Refusing to print a plan for the wrong chain.`
    );
  }

  const params = BY_CHAIN_ID.get(chainId);
  if (!params) {
    throw new Error(
      `No minting params for chainId ${chainId} (network "${hre.network.name}"). ` +
        `Supported: ${[...BY_CHAIN_ID.keys()].map((id) => `${id} (${BY_CHAIN_ID.get(id).network})`).join(", ")}. ` +
        "Refusing to print a plan or build calldata for an unknown chain."
    );
  }

  const addresses = resolveAddresses(params);
  const contracts = await loadContracts(addresses);
  const description =
    process.env.MINTING_PROPOSAL_DESCRIPTION ||
    `Set minting limits and keep zk/relay/bridge/SP1 claim paths off on ${params.network} (chain ${chainId})`;

  const launchCalls = buildCalls({ contracts, addresses, values: params, label: "launch" });
  const enableCalls = buildCalls({ contracts, addresses, values: params.whenEnabled, label: "enable" });

  log(`network: ${hre.network.name}  chainId: ${chainId}  params: ${params.paramsFile}`);
  log("read-only: no signer, no transaction; calldata is for the timelock/governance to schedule");
  log(`claim paths at launch: ${JSON.stringify(params.claimPaths, null, 0)}`);

  console.log("\nLaunch values (what governance should set now)\n");
  printTable(
    ["Setting", "Value", "Contract setter", "Call #"],
    launchCalls.map((c, i) => [c.key, c.display || render(c.unit, c.value), c.setter, i + 1])
  );

  console.log("\nProposed values once the zk program ships and the relay is audited (NOT scheduled now)\n");
  printTable(
    ["Setting", "Value", "Contract setter"],
    enableCalls.map((c) => [c.key, c.display || render(c.unit, c.value), c.setter])
  );

  console.log("\nTargets\n");
  printTable(
    ["Contract", "Address"],
    Object.entries(addresses).map(([k, v]) => [k, v])
  );

  const values = launchCalls.map(() => ZERO);
  const calldatas = launchCalls.map((c) => c.calldata);
  const targets = launchCalls.map((c) => c.target);

  const plan = {
    readOnly: true,
    network: hre.network.name,
    chainId,
    paramsFile: params.paramsFile,
    generatedAt: new Date().toISOString(),
    launchState: {
      enabledPaths: Object.entries(params.claimPaths)
        .filter(([, v]) => v === true)
        .map(([k]) => k),
      claimPaths: params.claimPaths,
    },
    calls: launchCalls.map((c) => ({
      target: c.target,
      value: ZERO,
      calldata: c.calldata,
      description: c.description,
      setting: c.key,
      setter: c.setter,
      note: c.note,
    })),
    governance: {
      tooling: "governance.propose(targets, values, calldatas, description) then queue/execute",
      targets,
      values,
      calldatas,
      description,
      descriptionHash: hre.ethers.id(description),
    },
    timelock: {
      tooling: "timelock.schedule(target, 0, calldata, predecessor, salt, delay) per call",
      note: "delay comes from timelock.getMinDelay(); predecessor and salt are zero for independent calls",
      operations: launchCalls.map((c) => ({
        target: c.target,
        value: ZERO,
        data: c.calldata,
        predecessor: hre.ethers.ZeroHash,
        salt: hre.ethers.ZeroHash,
        delay: "<timelock.getMinDelay()>",
      })),
    },
  };

  console.log("\nGovernance calldata (copy the JSON below)\n");
  console.log(JSON.stringify(plan, (_, v) => (typeof v === "bigint" ? v.toString() : v), 2));
}

main().catch((err) => {
  console.error(`[printMintingPlan] REFUSED: ${err.message}`);
  process.exit(1);
});
