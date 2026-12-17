const { expect } = require("chai");
const fs = require("fs");
const path = require("path");
const {
  stripSolidityComments,
  localSourceClosure,
  readBaselines,
  baselineProblems,
} = require("../scripts/lib/storageBaseline");

describe("storage-layout baselines", function () {
  it("ignores comments and whitespace but not code", function () {
    const a = "uint256 x; // count\n/* note */ function f() {}";
    const b = "uint256   x;\n\n/// @notice changed docs\nfunction f() {}";
    expect(stripSolidityComments(a)).to.equal(stripSolidityComments(b));
    expect(stripSolidityComments("uint256 x;")).to.not.equal(stripSolidityComments("uint128 x;"));
  });

  it("keeps comment markers inside string literals", function () {
    const src = 'string s = "http://x"; // tail';
    expect(stripSolidityComments(src)).to.equal('string s = "http://x";');
    expect(stripSolidityComments("bytes b = '/*'; uint y;")).to.equal("bytes b = '/*'; uint y;");
  });

  it("follows relative imports only", function () {
    const files = {
      "contracts/A.sol": 'import "./lib/B.sol";\nimport "@openzeppelin/x.sol";\nimport {C} from "../contracts/C.sol";',
      "contracts/lib/B.sol": 'import "../C.sol";',
      "contracts/C.sol": "",
    };
    expect(localSourceClosure("contracts/A.sol", (f) => files[f])).to.deep.equal([
      "contracts/A.sol",
      "contracts/C.sol",
      "contracts/lib/B.sol",
    ]);
  });

  it("every committed baseline is well formed and names a live proxy", function () {
    const baselines = readBaselines();
    expect(baselines.map((b) => b.file)).to.include.members([
      "DeadCoinStakingPool.json",
      "NonEvmStakingPool.json",
    ]);
    for (const { file, data } of baselines) {
      expect(baselineProblems(file, data), file).to.deep.equal([]);
      for (const d of data.deployments) {
        expect(d.proxy, file).to.match(/^0x[0-9a-fA-F]{40}$/);
        expect(d.implementation, file).to.match(/^0x[0-9a-fA-F]{40}$/);
      }
    }
  });

  it("rejects a baseline whose file name does not match its contract", function () {
    const data = JSON.parse(
      fs.readFileSync(path.join(__dirname, "..", "storage-layouts", "NonEvmStakingPool.json"), "utf8"),
    );
    expect(baselineProblems("Other.json", data).join("\n")).to.match(/file name must match/);
  });
});
