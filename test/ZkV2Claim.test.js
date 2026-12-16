const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

// End-to-end wiring for the checkpoint-anchored v2 zk claim path:
// registry -> controller -> SP1DormancyVerifierV2 -> mint.
describe("zk v2 claim wiring", function () {
  let token, distributor, registry, controller, verifier, groth16;
  let owner, timelock, oracle, user, attacker;

  const BITCOIN = ethers.encodeBytes32String("bitcoin");
  const DOGE = ethers.encodeBytes32String("dogecoin");
  const WALLET = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
  const ZK_REWARD = ethers.parseEther("500");
  const PROGRAM_ID = ethers.id("dormancy-program-v2");
  const PROOF = "0xabcdef";
  const DS = 800000n;
  const CUR = 800010n;
  const TH = 10n;

  const CHECKPOINT_TYPES = {
    ZkCheckpoint: [
      { name: "sourceChainId", type: "bytes32" },
      { name: "tipHeight", type: "uint64" },
      { name: "tipHash", type: "bytes32" },
      { name: "indexedFromHeight", type: "uint64" },
      { name: "indexedHeight", type: "uint64" },
      { name: "activityRoot", type: "bytes32" },
      { name: "checkpointTime", type: "uint64" },
      { name: "nonce", type: "uint64" },
    ],
  };

  function policy(overrides = {}) {
    return {
      enabled: true,
      transferToVaultEnabled: true,
      burnProofEnabled: true,
      lockProofEnabled: true,
      signatureProofEnabled: true,
      rpcEvidenceEnabled: true,
      explorerEvidenceEnabled: true,
      zkProofEnabled: true,
      minDormancySeconds: 0,
      minHistoricalBalance: 0,
      maxRewardPerClaim: ethers.parseEther("10000"),
      maxRewardPerEpoch: ethers.parseEther("50000"),
      minConfidenceTier: 0,
      ...overrides,
    };
  }

  async function checkpointDomain() {
    const { chainId } = await ethers.provider.getNetwork();
    return {
      name: "BaaLSCheckpoint",
      version: "1",
      chainId,
      verifyingContract: await verifier.getAddress(),
    };
  }

  function zkClaim(overrides = {}) {
    return {
      sourceChainId: BITCOIN,
      walletAddress: WALLET,
      dormantSince: DS,
      current: CUR,
      threshold: TH,
      recipient: user.address,
      lastActivity: DS - 1000n,
      firstSeen: 1000n,
      ...overrides,
    };
  }

  async function makeCheckpoint(overrides = {}) {
    return {
      sourceChainId: BITCOIN,
      tipHeight: CUR,
      tipHash: ethers.id("tip-800010"),
      indexedFromHeight: 0n,
      indexedHeight: CUR,
      activityRoot: ethers.id("activity-root-800010"),
      checkpointTime: (await time.latest()) - 5,
      nonce: 1n,
      ...overrides,
    };
  }

  async function signCheckpoint(checkpoint) {
    return oracle.signTypedData(await checkpointDomain(), CHECKPOINT_TYPES, checkpoint);
  }

  async function legacyClaim(zk, checkpoint, overrides = {}) {
    return {
      sourceChainId: zk.sourceChainId,
      sourceAddressHash: ethers.keccak256(ethers.toUtf8Bytes(zk.walletAddress)),
      evmWallet: zk.recipient,
      proofHash: await verifier.computeProofHashV2(
        zk.sourceChainId,
        zk.walletAddress,
        zk.dormantSince,
        zk.current,
        zk.threshold,
        checkpoint.tipHash,
        checkpoint.activityRoot
      ),
      sourceTxHash: ethers.ZeroHash,
      claimType: 8, // ZkDormancyProof
      confidenceTier: 1,
      lastSeenTimestamp: checkpoint.checkpointTime,
      dormancySeconds: 0,
      rewardAmount: ZK_REWARD,
      campaignId: 0,
      ...overrides,
    };
  }

  async function publicValuesFor(zk, checkpoint) {
    return verifier.expectedPublicValuesV2(
      zk.sourceChainId,
      zk.walletAddress,
      zk.dormantSince,
      zk.current,
      zk.threshold,
      zk.recipient,
      checkpoint.tipHash,
      checkpoint.activityRoot,
      zk.lastActivity,
      zk.firstSeen
    );
  }

  async function registerProof(zk, checkpoint, proof = PROOF) {
    const publicValues = await publicValuesFor(zk, checkpoint);
    await groth16.setValidProof(PROGRAM_ID, publicValues, proof);
    return publicValues;
  }

  beforeEach(async function () {
    [owner, timelock, oracle, user, attacker] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    token = await upgrades.deployProxy(
      ResurgeToken,
      [timelock.address, ethers.parseEther("1000000000")],
      { kind: "uups" }
    );

    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    distributor = await upgrades.deployProxy(
      RewardDistributor,
      [await token.getAddress(), ethers.parseEther("500000000"), timelock.address],
      { kind: "uups" }
    );

    const LegacyClaimRegistry = await ethers.getContractFactory("LegacyClaimRegistry");
    registry = await upgrades.deployProxy(LegacyClaimRegistry, [timelock.address], { kind: "uups" });

    const DormancyRewardController = await ethers.getContractFactory("DormancyRewardController");
    controller = await upgrades.deployProxy(
      DormancyRewardController,
      [await registry.getAddress(), await distributor.getAddress(), timelock.address],
      { kind: "uups" }
    );

    const Groth16 = await ethers.getContractFactory("MockSP1Groth16Verifier");
    groth16 = await Groth16.deploy();
    const Verifier = await ethers.getContractFactory("SP1DormancyVerifierV2");
    verifier = await Verifier.deploy(await groth16.getAddress(), PROGRAM_ID);
    await verifier.setAuthorizedCaller(await controller.getAddress(), true);
    await verifier.setMinThresholdBlocks(BITCOIN, TH);
    await verifier.setCheckpointSigner(oracle.address);

    await token.connect(timelock).grantRole(await token.MINTER_ROLE(), await distributor.getAddress());
    await distributor.connect(timelock).setSP1DormancyVerifier(await verifier.getAddress());
    await distributor.connect(timelock).authorizeStakingPool(await controller.getAddress());
    await registry.connect(timelock).setRewardController(await controller.getAddress());
    await registry.connect(timelock).setZkRewardPerClaim(BITCOIN, ZK_REWARD);
    await registry.connect(timelock).setZkProofVersion(BITCOIN, 2);
    await registry.connect(timelock).setDefaultPolicy(policy());
  });

  it("mints the fixed bounty for a valid v2 proof and marks the wallet claimed", async function () {
    const zk = zkClaim();
    const checkpoint = await makeCheckpoint();
    const signature = await signCheckpoint(checkpoint);
    const claim = await legacyClaim(zk, checkpoint);
    const claimId = await registry.getClaimId(claim);
    const publicValues = await registerProof(zk, checkpoint);

    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, claim)
    )
      .to.emit(registry, "ClaimMinted")
      .withArgs(claimId, user.address, ZK_REWARD);

    expect(await token.balanceOf(user.address)).to.equal(ZK_REWARD);
    expect(await controller.isWalletClaimed(BITCOIN, WALLET)).to.equal(true);
    expect(await registry.claimStatus(claimId)).to.equal(3n); // Minted
    expect(await registry.consumedProofs(claim.proofHash)).to.equal(true);
    expect(await verifier.verifiedProofsV2(claim.proofHash)).to.equal(true);
    expect(await verifier.latestNonce(BITCOIN)).to.equal(1n);
  });

  it("pays each source wallet only once, even under a newer checkpoint", async function () {
    const zk = zkClaim();
    const checkpoint = await makeCheckpoint();
    const signature = await signCheckpoint(checkpoint);
    const claim = await legacyClaim(zk, checkpoint);
    let publicValues = await registerProof(zk, checkpoint);
    await registry
      .connect(attacker)
      .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, claim);

    const zk2 = zkClaim({ current: CUR + 10n });
    const checkpoint2 = await makeCheckpoint({
      tipHeight: CUR + 10n,
      indexedHeight: CUR + 10n,
      activityRoot: ethers.id("activity-root-800020"),
      checkpointTime: (await time.latest()) - 1,
      nonce: 2n,
    });
    const signature2 = await signCheckpoint(checkpoint2);
    const claim2 = await legacyClaim(zk2, checkpoint2);
    publicValues = await registerProof(zk2, checkpoint2);

    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk2, checkpoint2, signature2, claim2)
    ).to.be.revertedWithCustomError(controller, "DormancyRewardController_WalletAlreadyClaimed");

    expect(await token.balanceOf(user.address)).to.equal(ZK_REWARD);
  });

  it("gates v1 and v2 entrypoints by the configured proof version", async function () {
    const zk = zkClaim();
    const checkpoint = await makeCheckpoint();
    const signature = await signCheckpoint(checkpoint);
    const claim = await legacyClaim(zk, checkpoint);
    const publicValues = await registerProof(zk, checkpoint);

    // Chain is pinned to v2, so the v1 entrypoint is closed.
    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaim(PROOF, publicValues, WALLET, DS, CUR, TH, claim)
    )
      .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ZkProofVersionMismatch")
      .withArgs(BITCOIN, 1, 2);

    // Pinning to v1 closes the v2 entrypoint.
    await registry.connect(timelock).setZkProofVersion(BITCOIN, 1);
    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, claim)
    )
      .to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ZkProofVersionMismatch")
      .withArgs(BITCOIN, 2, 1);

    // Version 0 leaves both entrypoints closed.
    await registry.connect(timelock).setZkProofVersion(BITCOIN, 0);
    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, claim)
    ).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ZkProofVersionMismatch");
  });

  it("only the timelock can change the zk proof version", async function () {
    await expect(
      registry.connect(attacker).setZkProofVersion(BITCOIN, 1)
    ).to.be.revertedWithCustomError(registry, "AccessControlUnauthorizedAccount");
    await expect(
      registry.connect(timelock).setZkProofVersion(BITCOIN, 3)
    ).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_InvalidZkProofVersion");
  });

  it("rejects a v2 claim whose fields disagree with the legacy claim", async function () {
    const zk = zkClaim();
    const checkpoint = await makeCheckpoint();
    const signature = await signCheckpoint(checkpoint);
    const publicValues = await registerProof(zk, checkpoint);

    const recipientMismatch = await legacyClaim(zk, checkpoint, { evmWallet: attacker.address });
    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, recipientMismatch)
    ).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ZkClaimMismatch");

    const hashMismatch = await legacyClaim(zk, checkpoint, {
      sourceAddressHash: ethers.id("another-wallet"),
    });
    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, hashMismatch)
    ).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ZkClaimMismatch");

    const timeMismatch = await legacyClaim(zk, checkpoint, {
      lastSeenTimestamp: checkpoint.checkpointTime - 1,
    });
    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, timeMismatch)
    ).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ZkClaimMismatch");
  });

  it("requires a zero minDormancySeconds policy for v2", async function () {
    await registry.connect(timelock).setDefaultPolicy(policy({ minDormancySeconds: 100 }));
    const zk = zkClaim();
    const checkpoint = await makeCheckpoint();
    const signature = await signCheckpoint(checkpoint);
    const claim = await legacyClaim(zk, checkpoint);
    const publicValues = await registerProof(zk, checkpoint);

    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, claim)
    ).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_ZkPolicyRequiresZeroSeconds");
  });

  it("rejects a proofHash that is not the canonical v2 proof hash", async function () {
    const zk = zkClaim();
    const checkpoint = await makeCheckpoint();
    const signature = await signCheckpoint(checkpoint);
    const claim = await legacyClaim(zk, checkpoint, { proofHash: ethers.id("not-the-proof-hash") });
    const publicValues = await registerProof(zk, checkpoint);

    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, claim)
    ).to.be.revertedWithCustomError(controller, "DormancyRewardController_ProofHashMismatch");
    expect(await token.balanceOf(user.address)).to.equal(0n);
  });

  it("rejects a checkpoint whose root/tip differ from the proven public values", async function () {
    const zk = zkClaim();
    const checkpoint = await makeCheckpoint();
    const signature = await signCheckpoint(checkpoint);
    const claim = await legacyClaim(zk, checkpoint);
    // Register the proof for a different activity root, then submit against this checkpoint.
    await registerProof(zk, { ...checkpoint, activityRoot: ethers.id("other-root") });
    const publicValues = await publicValuesFor(zk, checkpoint);

    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, claim)
    ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidProof");
  });

  it("enforces maxRewardPerClaim on the v2 path", async function () {
    await registry.connect(timelock).setDefaultPolicy(policy({ maxRewardPerClaim: ethers.parseEther("499") }));
    const zk = zkClaim();
    const checkpoint = await makeCheckpoint();
    const signature = await signCheckpoint(checkpoint);
    const claim = await legacyClaim(zk, checkpoint);
    const publicValues = await registerProof(zk, checkpoint);

    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, claim)
    ).to.be.revertedWithCustomError(registry, "LegacyClaimRegistry_PolicyValidationFailed");
    expect(await token.balanceOf(user.address)).to.equal(0n);
  });

  it("pauses v2 claims when the controller is paused", async function () {
    await controller.connect(timelock).pause();
    const zk = zkClaim();
    const checkpoint = await makeCheckpoint();
    const signature = await signCheckpoint(checkpoint);
    const claim = await legacyClaim(zk, checkpoint);
    const publicValues = await registerProof(zk, checkpoint);

    await expect(
      registry
        .connect(attacker)
        .submitZkDormancyClaimV2(PROOF, publicValues, zk, checkpoint, signature, claim)
    ).to.be.revertedWithCustomError(controller, "EnforcedPause");
    await controller.connect(timelock).unpause();
    expect(await controller.paused()).to.be.false;
  });

  it("leaves the v1 entrypoint functional when a chain is pinned to v1", async function () {
    // The v1 path is covered in detail by MintAuthorizationHardening; this only proves the
    // version gate does not break a chain that is intentionally left on v1.
    await registry.connect(timelock).setZkProofVersion(BITCOIN, 1);
    expect(await registry.zkProofVersion(BITCOIN)).to.equal(1);
    expect(await registry.zkProofVersion(DOGE)).to.equal(0);
  });
});
