/**
 * deployCheckpointSafe.js — testnet rehearsal of the EIP-1271 checkpoint Safe signer.
 *
 * Deploys a Safe v1.4.1 proxy via the canonical SafeProxyFactory with the compatibility fallback
 * handler, so `SP1DormancyVerifierV2` can call `isValidSignature(bytes32,bytes)` through Safe's
 * EIP-1271 path. Refuses mainnet: the production Safe needs independently held owner keys,
 * governance configuration, and the mainnet readiness gates in docs/mainnet-readiness.md.
 *
 * Env:
 *   SAFE_OWNER_ADDRESSES  comma-separated owner addresses (at least 3)
 *   SAFE_THRESHOLD        signature threshold (default 2, must be >=2 and <= owners.length)
 *   SAFE_SALT_NONCE      optional salt nonce (default current timestamp ms)
 *
 * Usage:
 *   SAFE_OWNER_ADDRESSES=0x...,0x...,0x... \
 *     npx hardhat run scripts/deployCheckpointSafe.js --network arbitrumSepolia
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { isMainnetChainId } = require("./guardMainnetDeploys");

const SAFE_DEPLOYMENTS = {
  421614: {
    network: "arbitrumSepolia",
    singleton: "0x41675C099F32341bf84BFc5382aF534df5C7461a",
    proxyFactory: "0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67",
    fallbackHandler: "0xfd0732Dc9E303f09fCEf3a7388Ad10A83459Ec99",
  },
};

const FACTORY_ABI = [
  "function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)",
  "event ProxyCreation(address indexed proxy, address singleton)",
];
const SAFE_ABI = [
  "function setup(address[] _owners,uint256 _threshold,address to,bytes data,address fallbackHandler,address paymentToken,uint256 payment,address payable paymentReceiver)",
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function nonce() view returns (uint256)",
  "function isValidSignature(bytes32 digest, bytes signature) view returns (bytes4)",
  "function getMessageHash(bytes message) view returns (bytes32)",
];
const ROOT = path.resolve(__dirname, "..");

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  if (isMainnetChainId(network.chainId)) {
    throw new Error("Refusing mainnet: deploy the production checkpoint Safe only with the readiness gates open");
  }
  const cfg = SAFE_DEPLOYMENTS[Number(network.chainId)];
  if (!cfg) throw new Error(`No canonical Safe deployment recorded for chainId ${network.chainId}`);

  const ownerEnv = process.env.SAFE_OWNER_ADDRESSES;
  if (!ownerEnv) throw new Error("SAFE_OWNER_ADDRESSES is required");
  const owners = ownerEnv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((a) => {
      if (!hre.ethers.isAddress(a)) throw new Error(`invalid Safe owner address: ${a}`);
      return hre.ethers.getAddress(a);
    });
  if (owners.length < 3) throw new Error("Rehearsal requires at least 3 Safe owners");
  if (new Set(owners.map((a) => a.toLowerCase())).size !== owners.length) {
    throw new Error("duplicate Safe owner address");
  }
  const threshold = Number(process.env.SAFE_THRESHOLD || "2");
  if (!Number.isInteger(threshold) || threshold < 2 || threshold > owners.length) {
    throw new Error(`SAFE_THRESHOLD must be an integer in 2..${owners.length}`);
  }
  const saltNonce = process.env.SAFE_SALT_NONCE ? BigInt(process.env.SAFE_SALT_NONCE) : BigInt(Date.now());
  if (saltNonce < 0n) throw new Error("SAFE_SALT_NONCE must be non-negative");

  const provider = hre.ethers.provider;
  for (const [name, address] of [
    ["singleton", cfg.singleton],
    ["proxyFactory", cfg.proxyFactory],
    ["fallbackHandler", cfg.fallbackHandler],
  ]) {
    const code = await provider.getCode(address);
    if (!code || code === "0x") throw new Error(`canonical Safe ${name} ${address} has no code`);
  }

  const [deployer] = await hre.ethers.getSigners();
  const factory = new hre.ethers.Contract(cfg.proxyFactory, FACTORY_ABI, deployer);
  const safeInterface = new hre.ethers.Interface(SAFE_ABI);
  const initializer = safeInterface.encodeFunctionData("setup", [
    owners,
    threshold,
    hre.ethers.ZeroAddress,
    "0x",
    cfg.fallbackHandler,
    hre.ethers.ZeroAddress,
    0n,
    hre.ethers.ZeroAddress,
  ]);

  console.log(`[checkpoint-safe] deployer ${deployer.address}`);
  console.log(`[checkpoint-safe] owners ${owners.join(", ")} threshold ${threshold}`);
  console.log(`[checkpoint-safe] factory ${cfg.proxyFactory} saltNonce ${saltNonce}`);
  const tx = await factory.createProxyWithNonce(cfg.singleton, initializer, saltNonce);
  const receipt = await tx.wait();
  const created = receipt.logs
    .map((log) => {
      try {
        return factory.interface.parseLog(log);
      } catch {
        return null;
      }
    })
    .find((ev) => ev && ev.name === "ProxyCreation");
  if (!created) throw new Error("ProxyCreation event not found");
  const safeAddress = hre.ethers.getAddress(created.args.proxy ?? created.args[0]);

  const safe = new hre.ethers.Contract(safeAddress, SAFE_ABI, provider);
  const actualThreshold = Number(await safe.getThreshold());
  const actualOwners = await safe.getOwners();
  if (actualThreshold !== threshold) throw new Error(`threshold mismatch: ${actualThreshold}`);
  if (
    actualOwners.length !== owners.length ||
    actualOwners.some((o, i) => hre.ethers.getAddress(o) !== owners[i])
  ) {
    throw new Error("owner list mismatch after Safe deployment");
  }
  // The compatibility fallback handler must answer a view call through Safe's fallback.
  let fallbackOk = false;
  try {
    const digest = hre.ethers.keccak256(hre.ethers.toUtf8Bytes("checkpoint-safe-probe"));
    const encoded = hre.ethers.AbiCoder.defaultAbiCoder().encode(["bytes32"], [digest]);
    const result = await safe.getMessageHash(encoded);
    fallbackOk = /^0x[0-9a-fA-F]{64}$/.test(result) && !/^0x0{64}$/.test(result);
  } catch {
    fallbackOk = false;
  }
  if (!fallbackOk) throw new Error("Safe compatibility fallback handler probe failed");

  const record = {
    network: cfg.network,
    chainId: Number(network.chainId),
    deployedAt: new Date().toISOString(),
    deployer: deployer.address,
    safeAddress,
    owners,
    threshold,
    singleton: cfg.singleton,
    proxyFactory: cfg.proxyFactory,
    fallbackHandler: cfg.fallbackHandler,
    saltNonce: saltNonce.toString(),
    deploymentTx: receipt.hash,
    blockNumber: receipt.blockNumber,
    note: "Testnet rehearsal Safe. Not a production signer; production requires independently held owners, governance approval, and the mainnet readiness gates.",
  };
  const out = path.join(ROOT, "deployments", `checkpoint-safe-${network.chainId}.json`);
  fs.writeFileSync(out, JSON.stringify(record, null, 2) + "\n");
  console.log(`[checkpoint-safe] deployed ${safeAddress} tx ${receipt.hash} block ${receipt.blockNumber}`);
  console.log(`[checkpoint-safe] wrote ${out}`);
}

main().catch((err) => {
  console.error(`[checkpoint-safe] ${err.message}`);
  process.exit(1);
});
