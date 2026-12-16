const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { loadFixture, mine, time } = require("@nomicfoundation/hardhat-network-helpers");
const {
  BOOTSTRAP_SIGNER,
  validateVestingDelegate,
  validateLiveVestingDelegate,
  buildVestingDelegateProposal,
} = require("../scripts/lib/vestingDelegate");

describe("Vesting delegate governance proposal", function () {
  it("validates delegate targets and refuses bootstrap/zero/EOA delegates", async function () {
    const [owner, timelock, safe, other] = await ethers.getSigners();
    expect(validateVestingDelegate({
      delegatee: timelock.address,
      timelock: timelock.address,
      isContract: true,
    }).isTimelock).to.equal(true);
    expect(validateVestingDelegate({
      delegatee: safe.address,
      timelock: timelock.address,
      isContract: true,
    }).isTimelock).to.equal(false);
    expect(() => validateVestingDelegate({
      delegatee: BOOTSTRAP_SIGNER,
      timelock: timelock.address,
      isContract: true,
    })).to.throw("bootstrap signer");
    expect(() => validateVestingDelegate({
      delegatee: ethers.ZeroAddress,
      timelock: timelock.address,
      isContract: true,
    })).to.throw("zero address");
    expect(() => validateVestingDelegate({
      delegatee: other.address,
      timelock: timelock.address,
      isContract: false,
    })).to.throw("governance-controlled contract");
    expect(validateVestingDelegate({
      delegatee: other.address,
      timelock: timelock.address,
      isContract: false,
      allowEoa: true,
    }).delegate).to.equal(other.address);
  });

  it("validates live vesting delegates and fails closed on EOA/mismatch/bootstrap", function () {
    const delegate = "0x1111111111111111111111111111111111111111";
    const other = "0x2222222222222222222222222222222222222222";
    expect(validateLiveVestingDelegate({
      delegate,
      isContract: true,
    }).delegate).to.equal(delegate);
    expect(validateLiveVestingDelegate({
      delegate,
      expectedDelegate: delegate,
      isContract: true,
    }).delegate).to.equal(delegate);
    expect(validateLiveVestingDelegate({
      delegate,
      timelock: delegate,
      isContract: true,
    }).delegate).to.equal(delegate);
    expect(() => validateLiveVestingDelegate({
      delegate,
      timelock: other,
      isContract: true,
    })).to.throw("not the timelock");
    expect(validateLiveVestingDelegate({
      delegate,
      timelock: other,
      expectedDelegate: delegate,
      isContract: true,
    }).delegate).to.equal(delegate);
    expect(() => validateLiveVestingDelegate({
      delegate: ethers.ZeroAddress,
      isContract: true,
    })).to.throw("unset");
    expect(() => validateLiveVestingDelegate({
      delegate: BOOTSTRAP_SIGNER,
      isContract: true,
    })).to.throw("bootstrap signer");
    expect(() => validateLiveVestingDelegate({
      delegate,
      isContract: false,
    })).to.throw("is an EOA");
    expect(() => validateLiveVestingDelegate({
      delegate,
      expectedDelegate: other,
      isContract: true,
    })).to.throw("expected governance delegate");
  });

  async function fixture() {
    const [owner, timelock, voter, delegate, other] = await ethers.getSigners();
    const Token = await ethers.getContractFactory("ResurgeToken");
    const token = await upgrades.deployProxy(Token, [owner.address, ethers.parseEther("1000000000")], { kind: "uups" });
    await token.waitForDeployment();

    const start = BigInt(await time.latest()) + 60n;
    const YEAR = 365 * 24 * 60 * 60;
    const Vesting = await ethers.getContractFactory("ResurgeVesting");
    const vesting = await Vesting.deploy(owner.address, start, 4 * YEAR, YEAR, await token.getAddress());
    await vesting.waitForDeployment();

    // Minimal governance + timelock so the proposal executes the real delegate() call.
    const Timelock = await ethers.getContractFactory("ResurgenceTimelockController");
    const timelockController = await Timelock.deploy(60, [], [], owner.address);
    await timelockController.waitForDeployment();
    const Governance = await ethers.getContractFactory("ResurgenceGovernance");
    const governance = await Governance.deploy(
      await token.getAddress(),
      await timelockController.getAddress(),
      ethers.ZeroAddress,
      1,
      50,
      4,
      ethers.parseEther("1000")
    );
    await governance.waitForDeployment();
    await timelockController.grantRole(await timelockController.PROPOSER_ROLE(), await governance.getAddress());
    await timelockController.grantRole(await timelockController.EXECUTOR_ROLE(), await governance.getAddress());

    // Test bootstrap delegation then hand ownership to the timelock controller, mirroring testnet.
    await vesting.connect(owner).delegate(owner.address);
    await token.connect(owner).mint(owner.address, ethers.parseEther("990000"));
    await token.connect(owner).transfer(await vesting.getAddress(), ethers.parseEther("990000"));
    await vesting.connect(owner).transferOwnership(await timelockController.getAddress());

    await token.grantRole(await token.MINTER_ROLE(), owner.address);
    await token.connect(owner).mint(voter.address, ethers.parseEther("100000"));
    await token.connect(voter).delegate(voter.address);
    return { token, vesting, governance, timelockController, owner, timelock, voter, delegate, other };
  }

  it("executes the proposal through governance and re-delegates without moving tokens", async function () {
    const { token, vesting, governance, voter, delegate, owner } = await loadFixture(fixture);
    const vestingAddress = await vesting.getAddress();
    expect(await token.delegates(vestingAddress)).to.equal(owner.address);
    expect(await vesting.owner()).to.equal(await (await ethers.getContractAt("ResurgenceTimelockController", await governance.timelock())).getAddress());
    const proposal = buildVestingDelegateProposal({
      vestingInterface: vesting.interface,
      vesting: vestingAddress,
      delegatee: delegate.address,
    });
    expect(proposal.targets).to.deep.equal([vestingAddress]);
    expect(proposal.calldatas[0]).to.equal(vesting.interface.encodeFunctionData("delegate", [delegate.address]));

    const balanceBefore = await token.balanceOf(vestingAddress);
    const tx = await governance.connect(voter).propose(
      proposal.targets,
      proposal.values,
      proposal.calldatas,
      proposal.description
    );
    const receipt = await tx.wait();
    const proposalId = receipt.logs
      .map((l) => { try { return governance.interface.parseLog(l); } catch { return null; } })
      .find((e) => e && e.name === "ProposalCreated").args[0];
    await mine(2);
    await governance.connect(voter).castVote(proposalId, 1);
    await mine(51);
    expect(Number(await governance.state(proposalId))).to.equal(4);
    await governance.connect(voter).queue(
      proposal.targets, proposal.values, proposal.calldatas, proposal.descriptionHash
    );
    await time.increase(61);
    await governance.connect(voter).execute(
      proposal.targets, proposal.values, proposal.calldatas, proposal.descriptionHash
    );

    expect(await token.delegates(vestingAddress)).to.equal(delegate.address);
    expect(await token.balanceOf(vestingAddress)).to.equal(balanceBefore);
    expect(await token.getVotes(delegate.address)).to.equal(balanceBefore);
  });
});
