const { expect } = require("chai");
const crypto = require("crypto");
const {
  CANONICAL_SAFE_SINGLETONS,
  CANONICAL_SAFE_PROXY_CODE_HASHES,
  classifySafe,
  unexpectedRoleHolders,
  adoptionExecuted,
  parseVkeyFile,
  checkGuestElf,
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

  describe("checkGuestElf", function () {
    const elf = Buffer.from("not really an elf");
    const sha = crypto.createHash("sha256").update(elf).digest("hex");
    const manifest = { guestElfSha256: sha, programIdV2: `0x${"ab".repeat(32)}` };
    const vkey = `program_id=${manifest.programIdV2}\nelf_sha256=${sha}\ntarget=riscv32im\n`;

    it("passes when the ELF and VKEY match the manifest", function () {
      expect(parseVkeyFile(vkey).elf_sha256).to.equal(sha);
      expect(checkGuestElf({ elfBytes: elf, manifest, vkeyText: vkey })).to.deep.equal({ ok: true, sha256: sha });
      expect(checkGuestElf({ elfBytes: elf, manifest }).ok).to.equal(true);
    });

    it("fails on a different ELF, VKEY hash or program id", function () {
      expect(checkGuestElf({ elfBytes: Buffer.from("other"), manifest }).reason).to.match(/!= manifest guestElfSha256/);
      expect(
        checkGuestElf({ elfBytes: elf, manifest, vkeyText: vkey.replace(sha, "0".repeat(64)) }).reason
      ).to.match(/VKEY elf_sha256/);
      expect(
        checkGuestElf({ elfBytes: elf, manifest, vkeyText: vkey.replace("ab", "cd") }).reason
      ).to.match(/VKEY program_id/);
      expect(checkGuestElf({ elfBytes: elf, manifest: {} }).reason).to.match(/no guestElfSha256/);
    });
  });
});
