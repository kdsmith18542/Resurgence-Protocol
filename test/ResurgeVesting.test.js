const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

describe("ResurgeVesting", function () {
  const YEAR = 365 * 24 * 60 * 60;
  const CLIFF = YEAR;
  const DURATION = 4 * YEAR;
  const AMOUNT = ethers.parseEther("990000");

  let token, vesting, owner, timelock, delegatee, other;

  beforeEach(async function () {
    [owner, timelock, delegatee, other] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    token = await upgrades.deployProxy(ResurgeToken, [owner.address, ethers.parseEther("1000000000")], {
      kind: "uups",
    });
    await token.waitForDeployment();
    await token.connect(owner).mint(owner.address, AMOUNT);

    const start = BigInt(await time.latest()) + 60n;
    const ResurgeVesting = await ethers.getContractFactory("ResurgeVesting");
    vesting = await ResurgeVesting.deploy(
      owner.address, start, DURATION, CLIFF, await token.getAddress()
    );
    await vesting.waitForDeployment();
  });

  it("stores the schedule, token and owner/beneficiary", async function () {
    expect(await vesting.token()).to.equal(await token.getAddress());
    // In OZ v5 the owner is the beneficiary (there is no separate beneficiary getter).
    expect(await vesting.owner()).to.equal(owner.address);
    expect(await vesting.cliff()).to.equal((await vesting.start()) + BigInt(CLIFF));
    expect(await vesting.duration()).to.equal(BigInt(DURATION));
  });

  it("vests nothing before the cliff", async function () {
    await token.connect(owner).transfer(await vesting.getAddress(), AMOUNT);
    const start = await vesting.start();
    await time.increaseTo(start + BigInt(CLIFF) - 1n);
    expect(await vesting["vestedAmount(address,uint64)"](await token.getAddress(), await time.latest())).to.equal(0n);
    expect(await vesting["releasable(address)"](await token.getAddress())).to.equal(0n);
  });

  it("vests 25% at the cliff and 100% at the end", async function () {
    await token.connect(owner).transfer(await vesting.getAddress(), AMOUNT);
    const start = Number(await vesting.start());

    expect(await vesting["vestedAmount(address,uint64)"](await token.getAddress(), start + CLIFF))
      .to.equal(AMOUNT / 4n);
    expect(await vesting["vestedAmount(address,uint64)"](await token.getAddress(), start + DURATION))
      .to.equal(AMOUNT);
    expect(await vesting["vestedAmount(address,uint64)"](await token.getAddress(), start + DURATION + YEAR))
      .to.equal(AMOUNT);
  });

  it("releases the vested amount to the beneficiary", async function () {
    await token.connect(owner).transfer(await vesting.getAddress(), AMOUNT);
    const start = Number(await vesting.start());
    await time.increaseTo(start + CLIFF);

    const before = await token.balanceOf(owner.address);
    await vesting.connect(other)["release(address)"](await token.getAddress()); // anyone may release
    const gained = (await token.balanceOf(owner.address)) - before;
    // The release block is a second or two past the exact cliff timestamp.
    expect(gained).to.be.closeTo(AMOUNT / 4n, ethers.parseEther("1"));
    expect(await vesting["released(address)"](await token.getAddress()))
      .to.be.closeTo(AMOUNT / 4n, ethers.parseEther("1"));
  });

  it("delegates the vesting balance without moving custody", async function () {
    await vesting.connect(owner).delegate(delegatee.address);
    await token.connect(owner).transfer(await vesting.getAddress(), AMOUNT);

    expect(await token.balanceOf(await vesting.getAddress())).to.equal(AMOUNT);
    expect(await token.getVotes(delegatee.address)).to.equal(AMOUNT);
    expect(await token.getVotes(owner.address)).to.equal(0n);
  });

  it("only the owner can change delegation", async function () {
    await expect(vesting.connect(other).delegate(other.address))
      .to.be.revertedWithCustomError(vesting, "OwnableUnauthorizedAccount");
  });

  it("moves ownership and beneficiary to the timelock", async function () {
    await vesting.connect(owner).delegate(owner.address);
    await vesting.connect(owner).transferOwnership(timelock.address);
    expect(await vesting.owner()).to.equal(timelock.address);

    await expect(vesting.connect(owner).delegate(owner.address))
      .to.be.revertedWithCustomError(vesting, "OwnableUnauthorizedAccount");
    await vesting.connect(timelock).delegate(delegatee.address);
    expect(await token.delegates(await vesting.getAddress())).to.equal(delegatee.address);
  });
});
