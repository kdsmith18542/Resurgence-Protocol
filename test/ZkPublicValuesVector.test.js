const { expect } = require("chai");
const { ethers } = require("hardhat");

/**
 * Pins the exact public values the SP1 dormancy guest must commit.
 *
 * `SP1DormancyVerifier._checkClaim` reverts unless
 * `keccak256(publicInputs) == keccak256(expectedPublicValues(...))`, so the guest program in
 * chrononode has to emit these bytes verbatim. Everything here is deliberately brittle: if the
 * Solidity layout changes, this test fails and the Rust encoder must be updated in lockstep
 * rather than the mismatch being discovered on a live claim.
 *
 * The values below are a fixed vector; chrononode asserts the same bytes in its own test so the
 * two sides can be diffed whenever either changes.
 */
describe("SP1 dormancy public values (golden vector)", function () {
  // Fixed vector — keep in sync with chrononode's encoder test.
  const CHAIN_ID = ethers.encodeBytes32String("bitcoin");
  const WALLET = "bc1qexamplewallettest000000000000000000000";
  const DORMANT_SINCE_BLOCK = 800000n;
  const CURRENT_BLOCK = 850000n;
  const THRESHOLD_BLOCKS = 144n;
  const RECIPIENT = "0x1234567890AbcdEF1234567890aBcdef12345678";

  // Pinned outputs for the vector above.
  const EXPECTED_BYTES = 288;
  const EXPECTED_OFFSET_WORD = "0".repeat(62) + "c0";
  const EXPECTED_KECCAK = "0xac0bd894506a94d562fba4477a741743be5750f0a7cefee7b5be30124a68ca00";

  const ABI_TYPES = ["bytes32", "string", "uint64", "uint64", "uint64", "address"];
  const ABI_VALUES = [CHAIN_ID, WALLET, DORMANT_SINCE_BLOCK, CURRENT_BLOCK, THRESHOLD_BLOCKS, RECIPIENT];

  let verifier;

  beforeEach(async function () {
    const [deployer] = await ethers.getSigners();
    const Verifier = await ethers.getContractFactory("SP1DormancyVerifier");
    // The SP1 gate and program id are irrelevant to the encoding test; only expectedPublicValues matters.
    verifier = await Verifier.deploy(deployer.address, ethers.id("dormancy-program"));
    await verifier.waitForDeployment();
  });

  it("matches the ABI encoding of the six claim fields", async function () {
    const onChain = await verifier.expectedPublicValues(...ABI_VALUES);
    const offChain = ethers.AbiCoder.defaultAbiCoder().encode(ABI_TYPES, ABI_VALUES);
    expect(onChain).to.equal(offChain);
  });

  it("produces the pinned byte length and keccak256", async function () {
    const encoded = await verifier.expectedPublicValues(...ABI_VALUES);
    expect((encoded.length - 2) / 2).to.equal(EXPECTED_BYTES);
    expect(ethers.keccak256(encoded)).to.equal(EXPECTED_KECCAK);
  });

  it("encodes the wallet address as a dynamic string behind a 0xc0 offset", async function () {
    // Six head slots of 32 bytes: chainId, the offset, and the four uint64/address words.
    // Because `walletAddress` is a `string`, abi.encode writes a pointer to it here instead of
    // inlining the value -- this is exactly what a guest that commits separate bincode values
    // cannot reproduce.
    const encoded = await verifier.expectedPublicValues(...ABI_VALUES);
    expect(encoded.slice(2 + 64, 2 + 128)).to.equal(EXPECTED_OFFSET_WORD);
    expect(encoded.slice(2, 2 + 64)).to.equal(ethers.zeroPadValue(CHAIN_ID, 32).slice(2));
  });

  it("places the recipient in the final head word so the proof covers it", async function () {
    const encoded = await verifier.expectedPublicValues(...ABI_VALUES);
    const lastHeadWord = encoded.slice(2 + 64 * 5, 2 + 64 * 6);
    expect(ethers.getAddress("0x" + lastHeadWord.slice(24))).to.equal(ethers.getAddress(RECIPIENT));
  });

  it("changes when the recipient changes, so a proof cannot be replayed to another wallet", async function () {
    const encoded = await verifier.expectedPublicValues(...ABI_VALUES);
    const otherRecipient = "0x000000000000000000000000000000000000dEaD";
    const changed = await verifier.expectedPublicValues(
      CHAIN_ID,
      WALLET,
      DORMANT_SINCE_BLOCK,
      CURRENT_BLOCK,
      THRESHOLD_BLOCKS,
      otherRecipient
    );

    expect(changed).to.not.equal(encoded);
    expect(ethers.keccak256(changed)).to.not.equal(ethers.keccak256(encoded));
  });

  it("cannot be reproduced by committing the five values separately", async function () {
    // The previous guest committed chain_id, address, dormant_since_block, current_block and
    // threshold_blocks as separate values and never committed the recipient. Both differences
    // are fatal, and this test documents them so the naive layout is not reintroduced.
    const naive = ethers.concat([
      CHAIN_ID,
      ethers.toUtf8Bytes(WALLET),
      ethers.toBeHex(DORMANT_SINCE_BLOCK, 8),
      ethers.toBeHex(CURRENT_BLOCK, 8),
      ethers.toBeHex(THRESHOLD_BLOCKS, 8)
    ]);

    const encoded = await verifier.expectedPublicValues(...ABI_VALUES);
    expect(naive.length).to.not.equal(encoded.length);
    expect(ethers.keccak256(naive)).to.not.equal(ethers.keccak256(encoded));
  });
});
