const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const vectors = require("./vectors/zk-v2-vectors.json");

const TYPES = vectors.eip712.types;
const ABI = ethers.AbiCoder.defaultAbiCoder();
const PUBLIC_VALUE_TYPES = [
  "bytes32",
  "string",
  "uint64",
  "uint64",
  "uint64",
  "address",
  "bytes32",
  "bytes32",
  "uint64",
  "uint64",
];
const PROOF_HASH_TYPES = ["bytes32", "string", "uint64", "uint64", "uint64", "bytes32", "bytes32"];

describe("SP1DormancyVerifierV2", function () {
  let owner;
  let caller;
  let other;
  let checkpointSigner;
  let recipient;
  let mockSp1;
  let verifier;
  let chainId;
  let tipHash;
  let activityRoot;
  let now;

  const PROGRAM_ID = ethers.keccak256(ethers.toUtf8Bytes("chrononode-zkvm-program-v2-test"));
  const WALLET = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq";
  const PROOF = "0x1234";

  before(async function () {
    [owner, caller, other, checkpointSigner, recipient] = await ethers.getSigners();
    chainId = ethers.encodeBytes32String("bitcoin");
    tipHash = "0x" + "11".repeat(32);
    activityRoot = "0x" + "22".repeat(32);
  });

  beforeEach(async function () {
    const Mock = await ethers.getContractFactory("MockSP1Groth16Verifier");
    mockSp1 = await Mock.deploy();

    const Verifier = await ethers.getContractFactory("SP1DormancyVerifierV2");
    verifier = await Verifier.deploy(await mockSp1.getAddress(), PROGRAM_ID);

    await verifier.setMinThresholdBlocks(chainId, 10);
    await verifier.setCheckpointSigner(checkpointSigner.address);
    await verifier.setAuthorizedCaller(caller.address, true);
    now = await time.latest();
  });

  function buildClaim(overrides = {}) {
    return {
      sourceChainId: chainId,
      walletAddress: WALLET,
      dormantSince: 800000,
      current: 800010,
      threshold: 10,
      recipient: recipient.address,
      lastActivity: 790000,
      firstSeen: 1000,
      ...overrides,
    };
  }

  function buildCheckpoint(overrides = {}) {
    return {
      sourceChainId: chainId,
      tipHeight: 800010,
      tipHash,
      indexedFromHeight: 0,
      indexedHeight: 800010,
      activityRoot,
      checkpointTime: now - 5,
      nonce: 1,
      ...overrides,
    };
  }

  function encodePublicValues(claim, checkpoint) {
    return ABI.encode(PUBLIC_VALUE_TYPES, [
      claim.sourceChainId,
      claim.walletAddress,
      claim.dormantSince,
      claim.current,
      claim.threshold,
      claim.recipient,
      checkpoint.tipHash,
      checkpoint.activityRoot,
      claim.lastActivity,
      claim.firstSeen,
    ]);
  }

  async function domain() {
    return {
      name: "BaaLSCheckpoint",
      version: "1",
      chainId: (await ethers.provider.getNetwork()).chainId,
      verifyingContract: await verifier.getAddress(),
    };
  }

  async function signCheckpoint(checkpoint, signer = checkpointSigner) {
    return signer.signTypedData(await domain(), TYPES, checkpoint);
  }

  async function registerProof(claim, checkpoint, proof = PROOF) {
    const publicValues = encodePublicValues(claim, checkpoint);
    await mockSp1.setValidProof(PROGRAM_ID, publicValues, proof);
    return publicValues;
  }

  function expectedProofHash(claim, checkpoint) {
    return ethers.keccak256(
      ABI.encode(PROOF_HASH_TYPES, [
        claim.sourceChainId,
        claim.walletAddress,
        claim.dormantSince,
        claim.current,
        claim.threshold,
        checkpoint.tipHash,
        checkpoint.activityRoot,
      ])
    );
  }

  describe("EIP-712 checkpoint", function () {
    it("matches the ethers typed-data digest and domain separator", async function () {
      const checkpoint = buildCheckpoint();
      const expectedDigest = ethers.TypedDataEncoder.hash(await domain(), TYPES, checkpoint);
      expect(await verifier.checkpointDigest(checkpoint)).to.equal(expectedDigest);
      expect(await verifier.domainSeparator()).to.equal(
        ethers.TypedDataEncoder.hashDomain(await domain())
      );
    });

    it("accepts an EOA checkpoint signature and records the proof", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);
      const hash = expectedProofHash(claim, checkpoint);

      const returned = await verifier
        .connect(caller)
        .verifyDormancyProofV2.staticCall(PROOF, publicValues, claim, checkpoint, signature);
      expect(returned).to.equal(hash);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      )
        .to.emit(verifier, "DormancyProofVerifiedV2")
        .withArgs(
          hash,
          chainId,
          WALLET,
          claim.dormantSince,
          claim.current,
          claim.threshold,
          claim.lastActivity,
          claim.firstSeen,
          checkpoint.nonce,
          checkpoint.activityRoot
        );

      expect(await verifier.verifiedProofsV2(hash)).to.equal(true);
      expect(await verifier.latestNonce(chainId)).to.equal(checkpoint.nonce);
    });

    it("accepts a contract signer that implements EIP-1271", async function () {
      const MockWallet = await ethers.getContractFactory("MockERC1271Wallet");
      const smartWallet = await MockWallet.deploy(checkpointSigner.address);
      await verifier.setCheckpointSigner(await smartWallet.getAddress());

      const claim = buildClaim();
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.emit(verifier, "DormancyProofVerifiedV2");
    });

    it("rejects an EIP-1271 contract whose signature is from another key", async function () {
      const MockWallet = await ethers.getContractFactory("MockERC1271Wallet");
      const smartWallet = await MockWallet.deploy(other.address);
      await verifier.setCheckpointSigner(await smartWallet.getAddress());

      const claim = buildClaim();
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidCheckpointSignature");
    });

    it("rejects a checkpoint signed by a different EOA", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint, other);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidCheckpointSignature");
    });

    it("rejects a future checkpoint time", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint({ checkpointTime: now + 600 });
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidCheckpointTime");
    });

    it("rejects a checkpoint older than maxCheckpointAge", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint({ checkpointTime: now - 3601 });
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_StaleCheckpoint");
    });

    it("rejects a checkpoint nonce outside the lag window, then accepts one inside it", async function () {
      // First checkpoint: nonce 5 is recorded.
      const firstClaim = buildClaim();
      const firstCheckpoint = buildCheckpoint({ nonce: 5 });
      const firstSig = await signCheckpoint(firstCheckpoint);
      const firstPv = await registerProof(firstClaim, firstCheckpoint);
      await verifier
        .connect(caller)
        .verifyDormancyProofV2(PROOF, firstPv, firstClaim, firstCheckpoint, firstSig);

      // nonce 1 is 4 behind latest 5; nonceLag is 3, so reject.
      const staleClaim = buildClaim({ current: 800011, threshold: 11 });
      const staleCheckpoint = buildCheckpoint({
        tipHeight: 800011,
        indexedHeight: 800011,
        nonce: 1,
      });
      const staleSig = await signCheckpoint(staleCheckpoint);
      const stalePv = await registerProof(staleClaim, staleCheckpoint);
      await expect(
        verifier
          .connect(caller)
          .verifyDormancyProofV2(PROOF, stalePv, staleClaim, staleCheckpoint, staleSig)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_CheckpointNonceOutOfWindow");

      // nonce 2 is exactly 3 behind latest 5, so it is inside the window.
      const okCheckpoint = buildCheckpoint({
        tipHeight: 800012,
        indexedHeight: 800012,
        nonce: 2,
      });
      const okSig = await signCheckpoint(okCheckpoint);
      const okPv = await registerProof(
        buildClaim({ current: 800012, threshold: 12 }),
        okCheckpoint
      );
      await expect(
        verifier
          .connect(caller)
          .verifyDormancyProofV2(
            PROOF,
            okPv,
            buildClaim({ current: 800012, threshold: 12 }),
            okCheckpoint,
            okSig
          )
      ).to.emit(verifier, "DormancyProofVerifiedV2");
      expect(await verifier.latestNonce(chainId)).to.equal(5);
    });
  });

  describe("checkpoint coverage and binding", function () {
    it("rejects a checkpoint for another chain", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint({ sourceChainId: ethers.encodeBytes32String("dogecoin") });
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidCheckpointChain");
    });

    it("rejects tipHeight != indexedHeight", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint({ tipHeight: 800009 });
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidCheckpointTip");
    });

    it("rejects a root that does not cover currentBlock", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint({
        tipHeight: 800009,
        indexedHeight: 800009,
      });
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidCheckpointCoverage");
    });

    it("rejects a root that starts after dormantSince", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint({ indexedFromHeight: 800001 });
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidCheckpointCoverage");
    });

    it("rejects an empty tip hash or activity root", async function () {
      const claim = buildClaim();

      for (const overrides of [{ tipHash: ethers.ZeroHash }, { activityRoot: ethers.ZeroHash }]) {
        const checkpoint = buildCheckpoint(overrides);
        const signature = await signCheckpoint(checkpoint);
        const publicValues = await registerProof(claim, checkpoint);
        await expect(
          verifier
            .connect(caller)
            .verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
        ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidCheckpointHash");
      }
    });

    it("rejects a different signed checkpoint under the same claim (root substitution)", async function () {
      const claim = buildClaim();
      const checkpointA = buildCheckpoint();
      const checkpointB = buildCheckpoint({ activityRoot: "0x" + "33".repeat(32) });
      const signatureA = await signCheckpoint(checkpointA);
      await registerProof(claim, checkpointA);
      const publicValuesB = await registerProof(claim, checkpointB);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValuesB, claim, checkpointA, signatureA)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_PublicValuesMismatch");
    });
  });

  describe("claim validation", function () {
    it("rejects an unauthorized caller", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(other).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_UnauthorizedCaller");
    });

    it("rejects a chain with no configured threshold", async function () {
      const claim = buildClaim({ sourceChainId: ethers.encodeBytes32String("litecoin") });
      const checkpoint = buildCheckpoint({ sourceChainId: claim.sourceChainId });
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_ChainNotEnabled");
    });

    it("rejects a threshold below the chain minimum", async function () {
      const claim = buildClaim({ threshold: 9, current: 800009 });
      const checkpoint = buildCheckpoint({ tipHeight: 800009, indexedHeight: 800009 });
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_ThresholdTooLow");
    });

    it("rejects a window shorter than the claimed threshold", async function () {
      const claim = buildClaim({ current: 800009 });
      const checkpoint = buildCheckpoint({ tipHeight: 800009, indexedHeight: 800009 });
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidBlockRange");
    });

    it("rejects a zero recipient", async function () {
      const claim = buildClaim({ recipient: ethers.ZeroAddress });
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidRecipient");
    });

    it("rejects an empty or oversized wallet string", async function () {
      for (const walletAddress of ["", "x".repeat(129)]) {
        const claim = buildClaim({ walletAddress });
        const checkpoint = buildCheckpoint();
        const signature = await signCheckpoint(checkpoint);
        const publicValues = await registerProof(claim, checkpoint);
        await expect(
          verifier
            .connect(caller)
            .verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
        ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidWalletLength");
      }
    });

    it("rejects an empty leaf (firstSeen = 0) and post-dormancy activity", async function () {
      const cases = [
        { lastActivity: 790000, firstSeen: 0 },
        { lastActivity: 790000, firstSeen: 800001 },
        { lastActivity: 800001, firstSeen: 1000 },
      ];
      for (const overrides of cases) {
        const claim = buildClaim(overrides);
        const checkpoint = buildCheckpoint();
        const signature = await signCheckpoint(checkpoint);
        const publicValues = await registerProof(claim, checkpoint);
        await expect(
          verifier
            .connect(caller)
            .verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
        ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidActivity");
      }
    });

    it("rejects public values that do not match the claim and checkpoint", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint);
      await registerProof(claim, checkpoint);
      const wrongPublicValues = encodePublicValues(buildClaim({ recipient: other.address }), checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, wrongPublicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_PublicValuesMismatch");
    });

    it("rejects an invalid SP1 proof and a proof under another program id", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint);
      const publicValues = encodePublicValues(claim, checkpoint);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidProof");

      await mockSp1.setValidProof(
        ethers.keccak256(ethers.toUtf8Bytes("wrong-program")),
        publicValues,
        PROOF
      );
      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_InvalidProof");
    });

    it("rejects replay of the same v2 proof hash", async function () {
      const claim = buildClaim();
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await verifier
        .connect(caller)
        .verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature);

      await expect(
        verifier.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(verifier, "SP1DormancyVerifierV2_ProofAlreadyVerified");
    });
  });

  describe("admin bounds", function () {
    it("restricts every setter to the owner", async function () {
      await expect(
        verifier.connect(other).setCheckpointSigner(other.address)
      ).to.be.revertedWithCustomError(verifier, "OwnableUnauthorizedAccount");
      await expect(
        verifier.connect(other).setMaxCheckpointAge(600)
      ).to.be.revertedWithCustomError(verifier, "OwnableUnauthorizedAccount");
      await expect(
        verifier.connect(other).setNonceLag(1)
      ).to.be.revertedWithCustomError(verifier, "OwnableUnauthorizedAccount");
      await expect(
        verifier.connect(other).setAuthorizedCaller(other.address, true)
      ).to.be.revertedWithCustomError(verifier, "OwnableUnauthorizedAccount");
    });

    it("bounds maxCheckpointAge to 5 minutes..1 hour", async function () {
      await expect(verifier.setMaxCheckpointAge(299)).to.be.revertedWithCustomError(
        verifier,
        "SP1DormancyVerifierV2_InvalidCheckpointAge"
      );
      await expect(verifier.setMaxCheckpointAge(3601)).to.be.revertedWithCustomError(
        verifier,
        "SP1DormancyVerifierV2_InvalidCheckpointAge"
      );
      await verifier.setMaxCheckpointAge(300);
      expect(await verifier.maxCheckpointAge()).to.equal(300);
      await verifier.setMaxCheckpointAge(3600);
      expect(await verifier.maxCheckpointAge()).to.equal(3600);
    });

    it("bounds nonceLag to 10 and rejects zero addresses", async function () {
      await expect(verifier.setNonceLag(11)).to.be.revertedWithCustomError(
        verifier,
        "SP1DormancyVerifierV2_InvalidNonceLag"
      );
      await expect(verifier.setCheckpointSigner(ethers.ZeroAddress)).to.be.revertedWithCustomError(
        verifier,
        "SP1DormancyVerifierV2_InvalidAddress"
      );
      await expect(verifier.setAuthorizedCaller(ethers.ZeroAddress, true)).to.be.revertedWithCustomError(
        verifier,
        "SP1DormancyVerifierV2_InvalidAddress"
      );
      await expect(verifier.setDormancyProgramIdV2(ethers.ZeroHash)).to.be.revertedWithCustomError(
        verifier,
        "SP1DormancyVerifierV2_InvalidProgramId"
      );
    });

    it("rejects verification while the checkpoint signer is unset", async function () {
      const fresh = await (await ethers.getContractFactory("SP1DormancyVerifierV2")).deploy(
        await mockSp1.getAddress(),
        PROGRAM_ID
      );
      await fresh.setMinThresholdBlocks(chainId, 10);
      await fresh.setAuthorizedCaller(caller.address, true);

      const claim = buildClaim();
      const checkpoint = buildCheckpoint();
      const signature = await signCheckpoint(checkpoint);
      const publicValues = await registerProof(claim, checkpoint);

      await expect(
        fresh.connect(caller).verifyDormancyProofV2(PROOF, publicValues, claim, checkpoint, signature)
      ).to.be.revertedWithCustomError(fresh, "SP1DormancyVerifierV2_CheckpointSignerNotSet");
    });
  });
});

describe("zk v2 golden vectors", function () {
  it("reproduces the canonical hashes and public values in Solidity", async function () {
    const [owner, , recipient] = await ethers.getSigners();
    const Mock = await ethers.getContractFactory("MockSP1Groth16Verifier");
    const mock = await Mock.deploy();
    const Verifier = await ethers.getContractFactory("SP1DormancyVerifierV2");
    const verifier = await Verifier.deploy(
      await mock.getAddress(),
      ethers.keccak256(ethers.toUtf8Bytes("chrononode-zkvm-program-v2-test"))
    );

    const claim = vectors.claim;
    const checkpoint = vectors.checkpoint;

    expect(await verifier.computeSourceAddressHash(claim.walletAddress)).to.equal(
      vectors.sourceAddressHash
    );
    expect(
      await verifier.computeProofHashV2(
        claim.sourceChainId,
        claim.walletAddress,
        claim.dormantSince,
        claim.current,
        claim.threshold,
        checkpoint.tipHash,
        checkpoint.activityRoot
      )
    ).to.equal(vectors.proofHashV2);
    expect(
      await verifier.expectedPublicValuesV2(
        claim.sourceChainId,
        claim.walletAddress,
        claim.dormantSince,
        claim.current,
        claim.threshold,
        claim.recipient,
        checkpoint.tipHash,
        checkpoint.activityRoot,
        claim.lastActivity,
        claim.firstSeen
      )
    ).to.equal(vectors.publicValues);
    expect(ethers.keccak256(vectors.publicValues)).to.equal(vectors.publicValuesKeccak);

    const domain = vectors.eip712.domain;
    expect(ethers.TypedDataEncoder.hash(domain, TYPES, checkpoint)).to.equal(
      vectors.checkpointDigest
    );
    expect(
      ethers.verifyTypedData(domain, TYPES, checkpoint, vectors.checkpointSignature)
    ).to.equal(vectors.signer);
  });
});
