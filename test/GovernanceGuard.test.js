const { expect } = require("chai");
const { requireMainnetEnvAddresses } = require("../scripts/lib/governanceGuard");

describe("Governance mainnet address guard", function () {
  const address = "0x1111111111111111111111111111111111111111";

  it("allows testnet scripts without explicit production overrides", function () {
    expect(requireMainnetEnvAddresses({
      mainnet: false,
      env: {},
      keys: ["GOVERNANCE_ADDRESS", "TOKEN_ADDRESS"],
    })).to.deep.equal({});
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
