const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const {
  DEFAULT_ADMIN_ROLE,
  buildDeployerRoleRevocationPlan,
  formatPlan,
} = require("../scripts/lib/roleRevocationPlan");

describe("roleRevocationPlan", function () {
  const RECEIVER = "0x00000000000000000000000000000000000000A1";
  const DISTRIBUTOR = "0x00000000000000000000000000000000000000B2";
  const DEPLOYER = "0x00000000000000000000000000000000000000C3";
  const ORACLE = "0x00000000000000000000000000000000000000D4";
  const MULTISIG = "0x00000000000000000000000000000000000000E5";

  const TL_ROLE = ethers.keccak256(ethers.toUtf8Bytes("TIMELOCK_ROLE"));
  const PAUSER_ROLE = ethers.keccak256(ethers.toUtf8Bytes("EMERGENCY_PAUSER"));
  const DORMANCY_ROLE = ethers.keccak256(ethers.toUtf8Bytes("DORMANCY_ORACLE_ROLE"));

  const iface = () =>
    new ethers.Interface([
      "function grantRole(bytes32 role, address account)",
      "function revokeRole(bytes32 role, address account)",
    ]);

  function build(overrides = {}) {
    return buildDeployerRoleRevocationPlan({
      receiver: { address: RECEIVER, iface: iface() },
      distributor: { address: DISTRIBUTOR, iface: iface() },
      deployerEoa: DEPLOYER,
      dormancyOracleEoa: ORACLE,
      roles: {
        receiverTimelock: TL_ROLE,
        receiverPauser: PAUSER_ROLE,
        distributorDormancy: DORMANCY_ROLE,
      },
      ...overrides,
    });
  }

  it("builds the four revocations with the right target per call", function () {
    const p = build();
    expect(p.calls).to.have.length(4);
    expect(p.targets).to.deep.equal([RECEIVER, RECEIVER, RECEIVER, DISTRIBUTOR]);

    const decoded = p.calldatas.map((d) => {
      const tx = iface().parseTransaction({ data: d });
      return { fn: tx.name, role: tx.args[0], account: tx.args[1] };
    });

    expect(decoded[0]).to.deep.include({ fn: "revokeRole", role: TL_ROLE });
    expect(decoded[1]).to.deep.include({ fn: "revokeRole", role: DEFAULT_ADMIN_ROLE });
    expect(decoded[2]).to.deep.include({ fn: "revokeRole", role: PAUSER_ROLE });
    expect(decoded[3]).to.deep.include({ fn: "revokeRole", role: DORMANCY_ROLE });
    expect(ethers.getAddress(decoded[3].account)).to.equal(ethers.getAddress(ORACLE));
    expect(p.values.every((v) => v === 0n)).to.equal(true);
  });

  it("grants the replacement pause role before revoking the EOA's", function () {
    const p = build({ emergencyPauserReplacement: MULTISIG });
    expect(p.calls).to.have.length(5);
    expect(p.calls[0].fn).to.equal("grantRole");
    expect(p.calls[0].label).to.include("EMERGENCY_PAUSER");
    expect(p.calls[0].label).to.include(MULTISIG);
    // The revoke of the deployer's pause role comes later, never before the grant.
    const pauserRevokeIndex = p.calls.findIndex(
      (c) => c.fn === "revokeRole" && c.args[0] === PAUSER_ROLE
    );
    expect(pauserRevokeIndex).to.be.greaterThan(0);
  });

  it("can skip the pause role and the dead dormancy grant", function () {
    const p = build({ revokeEmergencyPauser: false, revokeDormancyOracle: false });
    expect(p.calls).to.have.length(2);
    expect(p.targets.every((t) => t === RECEIVER)).to.equal(true);
  });

  it("describes the batch and explains the ordering rule", function () {
    const p = build({ emergencyPauserReplacement: MULTISIG });
    expect(p.description).to.include(RECEIVER);
    expect(p.description).to.include(DISTRIBUTOR);
    expect(p.description).to.include(DEPLOYER);
    expect(p.description.toLowerCase()).to.include("never left without an emergency pauser");
    expect(formatPlan(p)).to.include("revoke TIMELOCK_ROLE");
  });

  it("rejects malformed addresses and missing interfaces", function () {
    expect(() => build({ deployerEoa: "0xnope" })).to.throw(/20-byte hex address/);
    expect(() => build({ receiver: { address: RECEIVER } })).to.throw(/encodeFunctionData/);
  });

  it("executes against real contracts and strips the deployer's roles", async function () {
    const [timelock, deployer, oracle, multisig, router] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    const token = await upgrades.deployProxy(
      ResurgeToken,
      [timelock.address, ethers.parseEther("1000000000")],
      { kind: "uups" }
    );
    await token.waitForDeployment();

    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    const distributor = await upgrades.deployProxy(
      RewardDistributor,
      [await token.getAddress(), ethers.parseEther("500000000"), timelock.address],
      { kind: "uups" }
    );
    await distributor.waitForDeployment();

    const CrossChainReceiver = await ethers.getContractFactory("CrossChainReceiver");
    // Deploy from the "deployer" signer so the constructor grants reach msg.sender too.
    const receiver = await CrossChainReceiver.connect(deployer).deploy(
      router.address,
      await distributor.getAddress(),
      timelock.address
    );
    await receiver.waitForDeployment();

    // The receiver's constructor grants the roles to both the timelock and msg.sender (the
    // deployer here) — exactly the state the live deployment is in.
    const dormancyRole = await distributor.DORMANCY_ORACLE_ROLE();
    await distributor.connect(timelock).grantRole(dormancyRole, oracle.address);

    const receiverTimelock = await receiver.TIMELOCK_ROLE();
    const receiverPauser = await receiver.EMERGENCY_PAUSER();
    expect(await receiver.hasRole(receiverTimelock, deployer.address)).to.equal(true);
    expect(await receiver.hasRole(await receiver.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(true);
    expect(await distributor.hasRole(dormancyRole, oracle.address)).to.equal(true);

    const plan = buildDeployerRoleRevocationPlan({
      receiver: { address: await receiver.getAddress(), iface: receiver.interface },
      distributor: { address: await distributor.getAddress(), iface: distributor.interface },
      deployerEoa: deployer.address,
      dormancyOracleEoa: oracle.address,
      roles: {
        receiverTimelock,
        receiverPauser,
        distributorDormancy: dormancyRole,
      },
      emergencyPauserReplacement: multisig.address,
    });

    // Execute as the timelock would.
    for (let i = 0; i < plan.calldatas.length; i += 1) {
      const tx = await timelock.sendTransaction({ to: plan.targets[i], data: plan.calldatas[i] });
      await tx.wait();
    }

    expect(await receiver.hasRole(receiverTimelock, deployer.address)).to.equal(false);
    expect(await receiver.hasRole(await receiver.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(false);
    expect(await receiver.hasRole(receiverPauser, deployer.address)).to.equal(false);
    expect(await distributor.hasRole(dormancyRole, oracle.address)).to.equal(false);

    // The timelock keeps everything, and the replacement really can pause.
    expect(await receiver.hasRole(receiverTimelock, timelock.address)).to.equal(true);
    expect(await receiver.hasRole(receiverPauser, multisig.address)).to.equal(true);
    await expect(receiver.connect(multisig).pause()).to.not.be.reverted;
  });
});
