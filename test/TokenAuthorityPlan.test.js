const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const {
  DEFAULT_ADMIN_ROLE,
  buildTokenAuthorityPlan,
  formatPlan,
} = require("../scripts/lib/tokenAuthorityPlan");

describe("tokenAuthorityPlan", function () {
  const OLD_TL = "0x00000000000000000000000000000000000000A1";
  const NEW_TL = "0x00000000000000000000000000000000000000B2";
  const TOKEN = "0x00000000000000000000000000000000000000C3";
  const TIMELOCK_ROLE = ethers.keccak256(ethers.toUtf8Bytes("TIMELOCK_ROLE"));

  function plan(overrides = {}) {
    const iface = new ethers.Interface([
      "function grantRole(bytes32 role, address account)",
      "function revokeRole(bytes32 role, address account)",
    ]);
    return buildTokenAuthorityPlan({
      tokenAddress: TOKEN,
      oldTimelock: OLD_TL,
      newTimelock: NEW_TL,
      timelockRole: TIMELOCK_ROLE,
      iface,
      ...overrides,
    });
  }

  it("revokes the executor's admin role only in the final call", function () {
    const p = plan();
    expect(p.calls).to.have.length(4);

    const decoded = p.calldatas.map((d) => {
      const tx = new ethers.Interface([
        "function grantRole(bytes32 role, address account)",
        "function revokeRole(bytes32 role, address account)",
      ]).parseTransaction({ data: d });
      return { fn: tx.name, role: tx.args[0], account: tx.args[1] };
    });

    expect(decoded.map((c) => c.fn)).to.deep.equal(["grantRole", "grantRole", "revokeRole", "revokeRole"]);
    expect(decoded[0].role).to.equal(TIMELOCK_ROLE);
    expect(ethers.getAddress(decoded[0].account)).to.equal(ethers.getAddress(NEW_TL));
    expect(decoded[1].role).to.equal(DEFAULT_ADMIN_ROLE);
    expect(ethers.getAddress(decoded[1].account)).to.equal(ethers.getAddress(NEW_TL));
    expect(decoded[2].role).to.equal(TIMELOCK_ROLE);
    expect(ethers.getAddress(decoded[2].account)).to.equal(ethers.getAddress(OLD_TL));
    // The last call removes the executor's own power, so nothing may follow it.
    expect(decoded[3].role).to.equal(DEFAULT_ADMIN_ROLE);
    expect(ethers.getAddress(decoded[3].account)).to.equal(ethers.getAddress(OLD_TL));

    expect(p.targets.every((t) => t === TOKEN)).to.equal(true);
    expect(p.values.every((v) => v === 0n)).to.equal(true);
  });

  it("mentions both timelocks and the ordering rationale in the description", function () {
    const p = plan();
    expect(p.description).to.include(TOKEN);
    expect(p.description).to.include(OLD_TL);
    expect(p.description).to.include(NEW_TL);
    expect(p.description.toLowerCase()).to.include("last");
    expect(formatPlan(p)).to.include("revoke DEFAULT_ADMIN_ROLE");
  });

  it("refuses identical old and new timelocks", function () {
    expect(() => plan({ newTimelock: OLD_TL })).to.throw(/same address/);
  });

  it("rejects malformed addresses and roles", function () {
    expect(() => plan({ oldTimelock: "0x1234" })).to.throw(/20-byte hex address/);
    expect(() => plan({ timelockRole: "0xdead" })).to.throw(/32-byte hex role/);
  });

  it("adds the optional pauser calls when asked", function () {
    const pauserRole = ethers.keccak256(ethers.toUtf8Bytes("PAUSER_ROLE"));
    const p = plan({ pauserRole, pauserFrom: "0x00000000000000000000000000000000000000D4" });
    expect(p.calls).to.have.length(6);
    expect(p.calls[4].label).to.include("PAUSER_ROLE");
    expect(p.calls[5].label).to.include("0x00000000000000000000000000000000000000D4");
  });

  describe("executed against a real token", function () {
    it("moves both roles from the old timelock to the new one", async function () {
      const [oldTimelock, newTimelock, other] = await ethers.getSigners();

      const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
      const token = await upgrades.deployProxy(
        ResurgeToken,
        [oldTimelock.address, ethers.parseEther("1000000000")],
        { kind: "uups" }
      );
      await token.waitForDeployment();

      const timelockRole = await token.TIMELOCK_ROLE();

      // The deploy role really is in the state this migration is written for.
      expect(await token.hasRole(timelockRole, oldTimelock.address)).to.equal(true);
      expect(await token.hasRole(DEFAULT_ADMIN_ROLE, oldTimelock.address)).to.equal(true);
      expect(await token.hasRole(timelockRole, newTimelock.address)).to.equal(false);

      const p = buildTokenAuthorityPlan({
        tokenAddress: await token.getAddress(),
        oldTimelock: oldTimelock.address,
        newTimelock: newTimelock.address,
        timelockRole,
        iface: token.interface,
      });

      // Execute the batch exactly as the timelock would: in order, from the old timelock.
      for (let i = 0; i < p.calldatas.length; i += 1) {
        const tx = await oldTimelock.sendTransaction({ to: p.targets[i], data: p.calldatas[i] });
        await tx.wait();
      }

      expect(await token.hasRole(timelockRole, newTimelock.address)).to.equal(true);
      expect(await token.hasRole(DEFAULT_ADMIN_ROLE, newTimelock.address)).to.equal(true);
      expect(await token.hasRole(timelockRole, oldTimelock.address)).to.equal(false);
      expect(await token.hasRole(DEFAULT_ADMIN_ROLE, oldTimelock.address)).to.equal(false);

      // The new admin really can administer the token (proves the admin grant landed, not just the event).
      await expect(
        token.connect(newTimelock).grantRole(await token.PAUSER_ROLE(), other.address)
      ).to.not.be.reverted;

      // And the old timelock can no longer do anything.
      await expect(
        token.connect(oldTimelock).grantRole(timelockRole, other.address)
      ).to.be.revertedWithCustomError(token, "AccessControlUnauthorizedAccount");
    });
  });
});
