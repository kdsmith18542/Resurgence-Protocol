/**
 * submitZkV2Claim.js — relay a checkpoint-anchored v2 dormancy proof.
 *
 * The claim is permissionless: any funded EOA can pay gas. This script exists so an operator
 * can reuse a proof whose original BaaLS relay attempt failed (for example, because the V2
 * verifier pointed at a no-code SP1 verifier) by pairing the proof with a fresh BaaLS-signed
 * checkpoint for the same tip/root. It validates every hash and public value before sending.
 *
 * Required:
 *   ZK_PROOF_PATH             ChronoNode v2 proof JSON
 *   ZK_CHECKPOINT_JSON        file containing {checkpoint:{...}, signature:"0x..."} from BaaLS
 * Optional:
 *   CLAIM_SUBMITTER_PRIVATE_KEY  signer key; defaults to the Hardhat network account
 *   ZK_CLAIM_EVIDENCE         path to write tx/receipt JSON
 *
 * Testnet only (chain 421614).
 */

const fs = require("fs");
const hre = require("hardhat");

const REGISTRY = "0x6fa40E3c126cF2D4d10a4ce46c9093378539303E";
const CONTROLLER = "0x381866a63B43918B968ddF2F659abbe9c72919aB";
const CHAIN = "bitcoin";
const CHAIN_ID = hre.ethers.encodeBytes32String(CHAIN);
const REGISTRY_ABI = [
  "function submitZkDormancyClaimV2(bytes groth16Proof, bytes publicInputs, (bytes32 sourceChainId, string walletAddress, uint64 dormantSince, uint64 current, uint64 threshold, address recipient, uint64 lastActivity, uint64 firstSeen) zkClaim, (bytes32 sourceChainId, uint64 tipHeight, bytes32 tipHash, uint64 indexedFromHeight, uint64 indexedHeight, bytes32 activityRoot, uint64 checkpointTime, uint64 nonce) checkpoint, bytes checkpointSignature, (bytes32 sourceChainId, bytes32 sourceAddressHash, address evmWallet, bytes32 proofHash, bytes32 sourceTxHash, uint8 claimType, uint8 confidenceTier, uint256 lastSeenTimestamp, uint256 dormancySeconds, uint256 rewardAmount, uint256 campaignId) claim)",
  "function zkProofVersion(bytes32) view returns (uint8)",
  "function zkRewardPerClaim(bytes32) view returns (uint256)",
  "function claimPolicies(bytes32) view returns (bool,bool,bool,bool,bool,bool,bool,bool,uint256,uint256,uint256,uint256,uint8)",
];
const CONTROLLER_ABI = ["function isWalletClaimed(bytes32,string) view returns (bool)"];

const hexBytes = (value) => hre.ethers.getBytes(value.startsWith("0x") ? value : `0x${value}`);
const eq = (a, b, label) => {
  if (String(a).toLowerCase() !== String(b).toLowerCase()) {
    throw new Error(`${label} mismatch: ${a} != ${b}`);
  }
};

async function main() {
  const network = await hre.ethers.provider.getNetwork();
  if (Number(network.chainId) !== 421614) throw new Error(`refusing chain ${network.chainId}; testnet 421614 only`);
  if (!process.env.ZK_PROOF_PATH) throw new Error("ZK_PROOF_PATH is required");
  if (!process.env.ZK_CHECKPOINT_JSON) throw new Error("ZK_CHECKPOINT_JSON is required");

  const proof = JSON.parse(fs.readFileSync(process.env.ZK_PROOF_PATH, "utf8"));
  const fresh = JSON.parse(fs.readFileSync(process.env.ZK_CHECKPOINT_JSON, "utf8"));
  const checkpoint = fresh.checkpoint || fresh;
  const signature = fresh.signature;
  if (!signature || hexBytes(signature).length !== 65) throw new Error("checkpoint signature must be 65 bytes");

  if (proof.version !== "chrononode:dormancy:v2") throw new Error("not a v2 proof");
  if (proof.chain_id !== CHAIN) throw new Error(`unexpected chain ${proof.chain_id}`);
  if (!proof.zk_proof || !proof.public_inputs) throw new Error("proof is missing zk_proof/public_inputs");
  if (checkpoint.source_chain_id !== CHAIN) throw new Error("fresh checkpoint chain mismatch");
  if (checkpoint.tip_height !== checkpoint.indexed_height) throw new Error("fresh checkpoint tip != indexed height");

  const wallet = proof.address;
  const recipient = hre.ethers.getAddress(proof.evm_wallet);
  const dormantSince = BigInt(proof.dormant_since_block);
  const current = BigInt(proof.current_block);
  const threshold = BigInt(proof.threshold_blocks);
  if (current < dormantSince || current - dormantSince < threshold) throw new Error("dormancy window invalid");

  eq(checkpoint.tip_height, current, "checkpoint tip/current");
  eq(checkpoint.indexed_height, current, "checkpoint indexedHeight/current");
  eq(checkpoint.indexed_from_height, dormantSince, "checkpoint indexedFrom/dormantSince");
  eq(checkpoint.tip_hash, proof.checkpoint.tip_hash, "checkpoint tip hash");
  eq(checkpoint.activity_root, proof.checkpoint.activity_root, "checkpoint activity root");
  eq(proof.source_address_hash, hre.ethers.keccak256(hre.ethers.toUtf8Bytes(wallet)), "sourceAddressHash");

  // The proof JSON does not expose lastActivity/firstSeen at the top level; decode them from
  // the public values instead of guessing.
  const claimTuple = {};
  const abi = hre.ethers.AbiCoder.defaultAbiCoder();
  const pub = hexBytes(proof.public_inputs);
  const decoded = abi.decode(
    ["bytes32", "string", "uint64", "uint64", "uint64", "address", "bytes32", "bytes32", "uint64", "uint64"],
    pub
  );
  claimTuple.sourceChainId = decoded[0];
  claimTuple.walletAddress = decoded[1];
  claimTuple.dormantSince = BigInt(decoded[2]);
  claimTuple.current = BigInt(decoded[3]);
  claimTuple.threshold = BigInt(decoded[4]);
  claimTuple.recipient = decoded[5];
  claimTuple.lastActivity = BigInt(decoded[8]);
  claimTuple.firstSeen = BigInt(decoded[9]);
  eq(claimTuple.walletAddress, wallet, "public wallet");
  eq(claimTuple.recipient, recipient, "public recipient");
  eq(claimTuple.sourceChainId, CHAIN_ID, "public chain");

  const expectedPublic = abi.encode(
    ["bytes32", "string", "uint64", "uint64", "uint64", "address", "bytes32", "bytes32", "uint64", "uint64"],
    [claimTuple.sourceChainId, wallet, dormantSince, current, threshold, recipient,
      checkpoint.tip_hash, checkpoint.activity_root, claimTuple.lastActivity, claimTuple.firstSeen]
  );
  eq(hre.ethers.keccak256(pub), hre.ethers.keccak256(expectedPublic), "public values");

  const proofHash = hre.ethers.keccak256(
    abi.encode(
      ["bytes32", "string", "uint64", "uint64", "uint64", "bytes32", "bytes32"],
      [CHAIN_ID, wallet, dormantSince, current, threshold, checkpoint.tip_hash, checkpoint.activity_root]
    )
  );
  eq(proofHash, proof.proof_hash_v2, "proofHashV2");

  const registry = await hre.ethers.getContractAt("LegacyClaimRegistry", REGISTRY);
  if (Number(await registry.zkProofVersion(CHAIN_ID)) !== 2) throw new Error("zkProofVersion(bitcoin) != 2");
  const policy = await registry.claimPolicies(CHAIN_ID);
  if (!policy[7]) throw new Error("zkProofEnabled(bitcoin) is false");
  const reward = await registry.zkRewardPerClaim(CHAIN_ID);
  if (reward === 0n) throw new Error("zkRewardPerClaim is zero");

  const controller = new hre.ethers.Contract(CONTROLLER, CONTROLLER_ABI, hre.ethers.provider);
  if (await controller.isWalletClaimed(CHAIN_ID, wallet)) throw new Error("wallet already claimed");

  const now = (await hre.ethers.provider.getBlock("latest")).timestamp;
  if (BigInt(checkpoint.checkpoint_time) > BigInt(now) || BigInt(now) - BigInt(checkpoint.checkpoint_time) > 3600n) {
    throw new Error("fresh checkpoint is not fresh");
  }

  const claim = {
    sourceChainId: CHAIN_ID,
    sourceAddressHash: proof.source_address_hash,
    evmWallet: recipient,
    proofHash,
    sourceTxHash: hre.ethers.ZeroHash,
    claimType: 8,
    confidenceTier: 1,
    lastSeenTimestamp: BigInt(checkpoint.checkpoint_time),
    dormancySeconds: 0n,
    rewardAmount: reward,
    campaignId: 0n,
  };

  let signer;
  if (process.env.CLAIM_SUBMITTER_PRIVATE_KEY) {
    const raw = process.env.CLAIM_SUBMITTER_PRIVATE_KEY.trim();
    signer = new hre.ethers.Wallet(raw.startsWith("0x") ? raw : `0x${raw}`, hre.ethers.provider);
  } else {
    [signer] = await hre.ethers.getSigners();
  }
  console.log(`submitter ${signer.address}`);
  console.log(`wallet ${wallet} -> ${recipient}; tip ${current}; nonce ${checkpoint.nonce}; reward ${hre.ethers.formatEther(reward)}`);

  const data = registry.interface.encodeFunctionData("submitZkDormancyClaimV2", [
    hexBytes(proof.zk_proof), hexBytes(proof.public_inputs), claimTuple, {
      sourceChainId: CHAIN_ID,
      tipHeight: BigInt(checkpoint.tip_height),
      tipHash: checkpoint.tip_hash,
      indexedFromHeight: BigInt(checkpoint.indexed_from_height),
      indexedHeight: BigInt(checkpoint.indexed_height),
      activityRoot: checkpoint.activity_root,
      checkpointTime: BigInt(checkpoint.checkpoint_time),
      nonce: BigInt(checkpoint.nonce),
    }, hexBytes(signature), claim,
  ]);
  // Verify the encoded selector/arguments decode before sending.
  const decodedCall = registry.interface.parseTransaction({ data });
  if (decodedCall.name !== "submitZkDormancyClaimV2") throw new Error("calldata encoding failed");
  if (process.env.DRY_RUN === "1") {
    console.log(`dry-run OK: selector ${decodedCall.selector}, calldata ${data.length / 2 - 1} bytes`);
    return;
  }

  const tx = await signer.sendTransaction({ to: REGISTRY, data, gasLimit: 3_000_000 });
  console.log(`tx ${tx.hash}`);
  const receipt = await tx.wait();
  console.log(`block ${receipt.blockNumber} status ${receipt.status} gasUsed ${receipt.gasUsed}`);
  const out = {
    txHash: receipt.hash,
    blockNumber: receipt.blockNumber,
    status: receipt.status,
    gasUsed: receipt.gasUsed.toString(),
    submitter: signer.address,
    wallet,
    recipient,
    amount: reward.toString(),
    checkpoint,
    proofHash,
  };
  if (process.env.ZK_CLAIM_EVIDENCE) fs.writeFileSync(process.env.ZK_CLAIM_EVIDENCE, JSON.stringify(out, null, 2));
  if (receipt.status !== 1) throw new Error("claim transaction reverted");
}

main().catch((e) => { console.error(e); process.exit(1); });
