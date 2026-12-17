const { expect } = require("chai");
const {
  CANONICAL_SAFE_SINGLETONS,
  CANONICAL_SAFE_PROXY_CODE_HASHES,
  classifySafe,
  unexpectedRoleHolders,
  adoptionExecuted,
  RETIRED_BOUNTY_SELECTORS,
  exposedSelectors,
} = require("../scripts/lib/readinessChecks");

const SAFE_141 = "0x41675c099f32341bf84bfc5382af534df5c7461a";
const PROXY_HASH = Object.keys(CANONICAL_SAFE_PROXY_CODE_HASHES)[0];
const slotFor = (address) => `0x${"0".repeat(24)}${address.slice(2)}`;
const canonical = () => ({
  proxyCodeHash: PROXY_HASH,
  slot0: slotFor(SAFE_141),
  singletonCodeHash: CANONICAL_SAFE_SINGLETONS[SAFE_141].codeHash,
  version: "1.4.1",
});

describe("mainnet readiness checks", function () {
  describe("classifySafe", function () {
    it("accepts the canonical Safe 1.4.1 proxy and singleton", function () {
      const result = classifySafe(canonical());
      expect(result.ok, result.reason).to.equal(true);
      expect(result.summary).to.contain("Safe 1.4.1");
    });

    it("rejects look-alikes", function () {
      const cases = [
        [{ proxyCodeHash: `0x${"11".repeat(32)}` }, /not a canonical Safe proxy/],
        [{ slot0: slotFor("0x000000000000000000000000000000000000dead") }, /not a canonical Safe singleton/],
        [{ slot0: `0x${"ff".repeat(32)}` }, /does not hold a singleton address/],
        [{ singletonCodeHash: `0x${"22".repeat(32)}` }, /not the canonical Safe 1.4.1 code/],
        [{ version: "1.3.0" }, /VERSION\(\) is 1.3.0/],
      ];
      for (const [change, pattern] of cases) {
        const result = classifySafe({ ...canonical(), ...change });
        expect(result.ok).to.equal(false);
        expect(result.reason).to.match(pattern);
      }
    });
  });

  it("flags every role holder except the allowed ones", function () {
    const timelock = "0xe404D4A415b956804383b0252C56C4aC8Fd7792B";
    const submitter = "0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc";
    expect(unexpectedRoleHolders([timelock.toLowerCase()], [timelock])).to.deep.equal([]);
    expect(unexpectedRoleHolders([timelock, submitter], [timelock])).to.deep.equal([submitter]);
  });

  describe("adoptionExecuted", function () {
    const governance = "0x3BA4330730b49d4ceD2FEc76eEdD755cA180c3f3";
    const hash = (n) => `0x${String(n).repeat(64)}`;

    it("needs a successful transaction to governance or the timelock", function () {
      const result = adoptionExecuted(
        { [hash(1)]: null, [hash(2)]: { status: 1, to: governance.toLowerCase() } },
        [governance]
      );
      expect(result.ok).to.equal(true);
      expect(result.executed).to.deep.equal([hash(2)]);
    });

    it("rejects proposal ids alone, reverted transactions and other targets", function () {
      const result = adoptionExecuted(
        {
          [hash(1)]: null,
          [hash(2)]: { status: 0, to: governance },
          [hash(3)]: { status: 1, to: "0x0000000000000000000000000000000000000001" },
        },
        [governance]
      );
      expect(result.ok).to.equal(false);
      expect(result.reason).to.match(/not a transaction/).and.to.match(/reverted/).and.to.match(/not governance/);
      expect(adoptionExecuted({}, [governance]).ok).to.equal(false);
    });
  });

  describe("exposedSelectors", function () {
    const selectors = Object.values(RETIRED_BOUNTY_SELECTORS);

    it("finds a retired entry point in dispatcher code", function () {
      const code = `0x6080604052${"63"}${selectors[1].slice(2)}8114610040575b`;
      expect(exposedSelectors(code, selectors)).to.deep.equal([selectors[1]]);
    });

    it("ignores selectors that are absent or not on a byte boundary", function () {
      expect(exposedSelectors("0x6080604052", selectors)).to.deep.equal([]);
      const shifted = `0x0${"63"}${selectors[0].slice(2)}0`;
      expect(exposedSelectors(shifted, selectors)).to.deep.equal([]);
    });

    it("pins the selectors to the removed function signatures", function () {
      const { ethers } = require("ethers");
      for (const [signature, selector] of Object.entries(RETIRED_BOUNTY_SELECTORS)) {
        expect(ethers.id(signature).slice(0, 10)).to.equal(selector);
      }
    });
  });
});
