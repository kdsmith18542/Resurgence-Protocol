const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { loadFixture, mine, time } = require("@nomicfoundation/hardhat-network-helpers");
const {
  RESOLUTION_ID,
  RETIRED_EXPOSED_KEY,
  loadResolutionText,
  validateSubmitterRoles,
  validateAttestationSignoff,
  buildAttestationResolutionProposal,
} = require("../scripts/lib/attestationResolution");

describe("Attestation Option A governance resolution", function () {
  it("loads the exact resolution text without adoption placeholders", function () {
    const text = loadResolutionText();
    expect(text).to.include(`**Resolution ID:** ${RESOLUTION_ID}`);
    expect(text).to.include("Now therefore");
    expect(text).to.include("DORMANCY_ORACLE_ROLE");
    expect(text).to.include("RELAY_MINTER_ROLE");
    expect(text).to.not.include("**Adopted by:**");
  });

  it("validates completed ATTESTATION_SIGNOFF evidence and rejects drafts/placeholders", function () {
    const resolution = loadResolutionText();
    const tx = "0x" + "ab".repeat(32);
    const adopted =
      `${resolution}\n\n` +
      `**Adopted by:** proposal 12345\n` +
      `**Vote / execution transactions:** propose ${tx}, execute ${tx}\n` +
      `**Date (UTC):** 2026-12-15T00:00:00Z\n`;
    const validated = validateAttestationSignoff(adopted);
    expect(validated.resolutionId).to.equal(RESOLUTION_ID);
    expect(validated.txHashes).to.have.length(2);
    expect(validated.date).to.include("2026-12-15");

    const blockquoted = adopted
      .split("\n")
      .map((line) => `> ${line}`)
      .join("\n");
    expect(validateAttestationSignoff(blockquoted).txHashes).to.have.length(2);

    const templateWithPlaceholders =
      `${resolution}\n\n` +
      `**Adopted by:** _<governance proposal id / Safe resolution reference>_\n` +
      `**Vote / execution transactions:** _<propose tx, vote tx, queue tx, execute tx>_\n` +
      `**Date (UTC):** _<adoption timestamp>_\n`;
    expect(() => validateAttestationSignoff(templateWithPlaceholders)).to.throw("placeholders");
    expect(() => validateAttestationSignoff(resolution)).to.throw("Adopted by");
    expect(() =>
      validateAttestationSignoff(
        adopted.replace(`propose ${tx}, execute ${tx}`, "pending")
      )
    ).to.throw("Vote / execution transactions");
    expect(() =>
      validateAttestationSignoff(
        adopted.replace(`propose ${tx}, execute ${tx}`, "proposal only, no tx hash")
      )
    ).to.throw("at least one non-zero 32-byte tx/proposal hash");
    expect(() =>
      validateAttestationSignoff(adopted.replace("2026-12-15T00:00:00Z", "pending"))
    ).to.throw("Date (UTC)");
    expect(() =>
      validateAttestationSignoff(adopted.replace("2026-12-15T00:00:00Z", "9999-99-99"))
    ).to.throw("Date (UTC)");
    expect(() =>
      validateAttestationSignoff(adopted.replaceAll(tx, "0x" + "00".repeat(32)))
    ).to.throw("at least one non-zero");
    expect(() =>
      validateAttestationSignoff(adopted.replace("Adopt Option A", "Choose a path"))
    ).to.throw("required Option A clause");
  });

  it("rejects privileged or retired submitters", function () {
    const submitter = "0x01DDa2030eb2FD5864131aaf9e4e2853fc1eB6Bc";
    expect(validateSubmitterRoles({
      submitter,
      registryOracle: false,
      distributorOracle: false,
      distributorRelay: false,
    }).submitter).to.equal(submitter);
    expect(() => validateSubmitterRoles({
      submitter: RETIRED_EXPOSED_KEY,
    })).to.throw("exposed retired key");
    expect(() => validateSubmitterRoles({
      submitter,
      registryOracle: true,
    })).to.throw("LegacyClaimRegistry.DORMANCY_ORACLE_ROLE");
    expect(() => validateSubmitterRoles({
      submitter,
      distributorOracle: true,
    })).to.throw("RewardDistributor.DORMANCY_ORACLE_ROLE");
    expect(() => validateSubmitterRoles({
      submitter,
      distributorRelay: true,
    })).to.throw("RewardDistributor.RELAY_MINTER_ROLE");
  });

  async function fixture() {
    const [owner, voter] = await ethers.getSigners();
    const Token = await ethers.getContractFactory("ResurgeToken");
    const token = await upgrades.deployProxy(
      Token,
      [owner.address, ethers.parseEther("1000000000")],
      { kind: "uups" }
    );
    await token.waitForDeployment();

    const Timelock = await ethers.getContractFactory("ResurgenceTimelockController");
    const timelock = await Timelock.deploy(60, [], [], owner.address);
    await timelock.waitForDeployment();
    const Governance = await ethers.getContractFactory("ResurgenceGovernance");
    const governance = await Governance.deploy(
      await token.getAddress(),
      await timelock.getAddress(),
      ethers.ZeroAddress,
      1,
      50,
      4,
      ethers.parseEther("1000")
    );
    await governance.waitForDeployment();
    await timelock.grantRole(await timelock.PROPOSER_ROLE(), await governance.getAddress());
    await timelock.grantRole(await timelock.EXECUTOR_ROLE(), await governance.getAddress());

    await token.grantRole(await token.MINTER_ROLE(), owner.address);
    await token.connect(owner).mint(voter.address, ethers.parseEther("100000"));
    await token.connect(voter).delegate(voter.address);
    return { token, governance, timelock, voter };
  }

  it("builds and executes the record-only resolution through governance", async function () {
    const { token, governance, voter } = await loadFixture(fixture);
    const tokenAddress = await token.getAddress();
    const resolutionText = loadResolutionText();
    const proposal = buildAttestationResolutionProposal({
      tokenInterface: token.interface,
      tokenAddress,
      resolutionText,
    });
    expect(proposal.targets).to.deep.equal([tokenAddress]);
    expect(proposal.values).to.deep.equal([0n]);
    expect(proposal.calldatas[0]).to.equal(token.interface.encodeFunctionData("totalSupply"));
    expect(proposal.description).to.include(RESOLUTION_ID);
    expect(proposal.description).to.include(resolutionText);
    expect(proposal.descriptionHash).to.equal(ethers.id(proposal.description));

    const supplyBefore = await token.totalSupply();
    const tx = await governance.connect(voter).propose(
      proposal.targets,
      proposal.values,
      proposal.calldatas,
      proposal.description
    );
    const receipt = await tx.wait();
    const created = receipt.logs
      .map((l) => { try { return governance.interface.parseLog(l); } catch { return null; } })
      .find((e) => e && e.name === "ProposalCreated");
    expect(created.args.description).to.equal(proposal.description);
    const proposalId = created.args[0];
    await mine(2);
    await governance.connect(voter).castVote(proposalId, 1);
    await mine(51);
    expect(Number(await governance.state(proposalId))).to.equal(4);
    await governance.connect(voter).queue(
      proposal.targets,
      proposal.values,
      proposal.calldatas,
      proposal.descriptionHash
    );
    await time.increase(61);
    await governance.connect(voter).execute(
      proposal.targets,
      proposal.values,
      proposal.calldatas,
      proposal.descriptionHash
    );
    expect(Number(await governance.state(proposalId))).to.equal(7);
    expect(await token.totalSupply()).to.equal(supplyBefore);
  });
});
