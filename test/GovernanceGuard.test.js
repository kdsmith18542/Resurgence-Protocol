const { expect } = require("chai");
const { assertNotMainnet, requireMainnetEnvAddresses } = require("../scripts/lib/governanceGuard");

describe("Governance mainnet address guard", function () {
  const address = "0x1111111111111111111111111111111111111111";

  it("allows testnet scripts and refuses testnet-only scripts on mainnet", function () {
    expect(requireMainnetEnvAddresses({
      mainnet: false,
      env: {},
      keys: ["GOVERNANCE_ADDRESS", "TOKEN_ADDRESS"],
    })).to.deep.equal({});
    expect(assertNotMainnet({
      mainnet: false,
      script: "proposeZkDisable",
      reason: "testnet only",
    })).to.equal(true);
    expect(() => assertNotMainnet({
      mainnet: true,
      script: "proposeZkDisable",
      reason: "testnet only",
    })).to.throw("Refusing mainnet: proposeZkDisable is testnet-only (testnet only)");
    expect(() => assertNotMainnet({ mainnet: true })).to.throw("script name is required");
  });

  it("requires explicit valid non-zero addresses on mainnet", function () {
    expect(requireMainnetEnvAddresses({
      mainnet: true,
      env: { GOVERNANCE_ADDRESS: address, TOKEN_ADDRESS: address },
      keys: ["GOVERNANCE_ADDRESS", "TOKEN_ADDRESS"],
    })).to.deep.equal({ GOVERNANCE_ADDRESS: address, TOKEN_ADDRESS: address });

    expect(() => requireMainnetEnvAddresses({
      mainnet: true,
      env: { GOVERNANCE_ADDRESS: address },
      keys: ["GOVERNANCE_ADDRESS", "TOKEN_ADDRESS"],
    })).to.throw("TOKEN_ADDRESS (missing)");

    expect(() => requireMainnetEnvAddresses({
      mainnet: true,
      env: { GOVERNANCE_ADDRESS: "not-an-address", TOKEN_ADDRESS: "0x" + "0".repeat(40) },
      keys: ["GOVERNANCE_ADDRESS", "TOKEN_ADDRESS"],
    })).to.throw("GOVERNANCE_ADDRESS (invalid address), TOKEN_ADDRESS (invalid address)");
  });
});
