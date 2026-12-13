const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { verifyTrustModel, assertTrustModel } = require("../scripts/lib/trustModel");

describe("trustModel", function () {
  async function deployToken(admin) {
    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    const token = await upgrades.deployProxy(
      ResurgeToken,
      [admin, ethers.parseEther("1000000000")],
      { kind: "uups" }
    );
    await token.waitForDeployment();
    return token;
  }

  const getCode = (addr) => ethers.provider.getCode(addr);

  /** A deployed contract to stand in for the governance timelock (must have code). */
  async function deployTimelockStandIn() {
    const ERC20Mock = await ethers.getContractFactory("ERC20Mock");
    const stand = await ERC20Mock.deploy("Timelock Stand-In", "TLS", 0n);
    await stand.waitForDeployment();
    return stand;
  }

  it("passes when the timelock holds every role and the deployer holds none", async function () {
    const [admin, deployer] = await ethers.getSigners();
    const token = await deployToken(admin.address);
    const timelock = await deployTimelockStandIn();
    const timelockAddress = await timelock.getAddress();

    // Hand the roles over exactly as a real deploy does.
    await token.connect(admin).grantRole(await token.TIMELOCK_ROLE(), timelockAddress);
    await token.connect(admin).grantRole(await token.DEFAULT_ADMIN_ROLE(), timelockAddress);
    await token.connect(admin).renounceRole(await token.DEFAULT_ADMIN_ROLE(), admin.address);

    const result = await verifyTrustModel({
      probes: [
        { label: "ResurgeToken", contract: token, roleName: "TIMELOCK_ROLE" },
        { label: "ResurgeToken", contract: token, roleName: "DEFAULT_ADMIN_ROLE" },
      ],
      timelockAddress,
      deployerAddress: deployer.address,
      getCode,
    });

    expect(result.ok).to.equal(true);
    expect(result.violations).to.deep.equal([]);
    expect(result.checked).to.equal(2);
  });

  it("flags a role that the deployer EOA still holds", async function () {
    const [deployer, other] = await ethers.getSigners();
    const token = await deployToken(deployer.address);

    const result = await verifyTrustModel({
      probes: [{ label: "ResurgeToken", contract: token, roleName: "TIMELOCK_ROLE" }],
      timelockAddress: other.address,
      deployerAddress: deployer.address,
      getCode,
    });

    expect(result.ok).to.equal(false);
    expect(result.violations.join("\n")).to.match(/still held by the deployer EOA/);
    // It is also not on the configured timelock, which is reported too.
    expect(result.violations.join("\n")).to.match(/NOT held by the timelock/);
  });

  it("flags a privileged role that never reached the timelock", async function () {
    const [holder, deployer] = await ethers.getSigners();
    const token = await deployToken(holder.address);
    const timelock = await deployTimelockStandIn();

    const result = await verifyTrustModel({
      probes: [{ label: "ResurgeToken", contract: token, roleName: "DEFAULT_ADMIN_ROLE" }],
      timelockAddress: await timelock.getAddress(),
      deployerAddress: deployer.address,
      getCode,
    });

    expect(result.ok).to.equal(false);
    expect(result.violations).to.have.length(1);
    expect(result.violations[0]).to.include("DEFAULT_ADMIN_ROLE");
    expect(result.violations[0]).to.include("NOT held by the timelock");
  });

  it("flags a timelock address that is an EOA", async function () {
    const [timelock, deployer] = await ethers.getSigners();
    const token = await deployToken(deployer.address);

    const result = await verifyTrustModel({
      probes: [{ label: "ResurgeToken", contract: token, roleName: "TIMELOCK_ROLE" }],
      timelockAddress: timelock.address,
      deployerAddress: deployer.address,
      getCode,
    });

    expect(result.violations.join("\n")).to.match(/has no code \(it is an EOA\)/);
  });

  it("throws from assertTrustModel with an actionable message", async function () {
    const [deployer, other] = await ethers.getSigners();
    const token = await deployToken(deployer.address);

    await expect(
      assertTrustModel({
        probes: [{ label: "ResurgeToken", contract: token, roleName: "TIMELOCK_ROLE" }],
        timelockAddress: other.address,
        deployerAddress: deployer.address,
        getCode,
      })
    ).to.be.rejectedWith(/trust model violated/);
  });

  it("requires probes and both addresses", async function () {
    await expect(
      verifyTrustModel({ probes: [], timelockAddress: "0x1", deployerAddress: "0x2", getCode })
    ).to.be.rejectedWith(/at least one role probe/);

    await expect(
      verifyTrustModel({ probes: [{ label: "x" }], timelockAddress: "0x1", deployerAddress: "", getCode })
    ).to.be.rejectedWith(/timelockAddress and deployerAddress/);
  });
});
