const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time, mine } = require("@nomicfoundation/hardhat-network-helpers");

// Full governance cycle: propose → vote → queue → execute → verify on-chain effect.
describe("Governance Full Cycle Integration", function () {
  let token, timelock, governance;
  let rewardDistributor;
  let owner, proposer, voter1, voter2, voter3, nonHolder;

  const VOTING_DELAY = 1;    // blocks
  const VOTING_PERIOD = 100; // blocks
  const MIN_DELAY = 3600;    // seconds (timelock)
  const QUORUM_PCT = 4;
  const PROPOSAL_THRESHOLD = ethers.parseEther("1000");

  async function deployAll() {
    [owner, proposer, voter1, voter2, voter3, nonHolder] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    token = await upgrades.deployProxy(ResurgeToken, [owner.address, ethers.parseEther("1000000000")], { kind: "uups" });

    const TimelockFactory = await ethers.getContractFactory("ResurgenceTimelockController");
    timelock = await TimelockFactory.deploy(MIN_DELAY, [], [], owner.address);

    const Governance = await ethers.getContractFactory("ResurgenceGovernance");
    governance = await Governance.deploy(
      await token.getAddress(),
      await timelock.getAddress(),
      ethers.ZeroAddress,
      VOTING_DELAY,
      VOTING_PERIOD,
      QUORUM_PCT,
      PROPOSAL_THRESHOLD,
    );

    // Roles
    const PROPOSER_ROLE = await timelock.PROPOSER_ROLE();
    const EXECUTOR_ROLE = await timelock.EXECUTOR_ROLE();
    await timelock.grantRole(PROPOSER_ROLE, await governance.getAddress());
    await timelock.grantRole(EXECUTOR_ROLE, await governance.getAddress());

    // Grant minter role to timelock for execution tests
    await token.grantRole(await token.MINTER_ROLE(), await timelock.getAddress());

    // Distribute voting power
    await token.mint(proposer.address, ethers.parseEther("10000"));
    await token.mint(voter1.address, ethers.parseEther("40000000")); // big voter for quorum
    await token.mint(voter2.address, ethers.parseEther("1000000"));
    await token.mint(voter3.address, ethers.parseEther("500000"));

    // Delegate to activate voting weight
    await token.connect(proposer).delegate(proposer.address);
    await token.connect(voter1).delegate(voter1.address);
    await token.connect(voter2).delegate(voter2.address);
    await token.connect(voter3).delegate(voter3.address);

    await mine(2); // let delegation take effect

    // Deploy distributor for live execution tests
    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    rewardDistributor = await upgrades.deployProxy(RewardDistributor, [
      await token.getAddress(),
      ethers.parseEther("500000000"),
      await timelock.getAddress(),
    ], { kind: "uups" });
  }

  async function proposeAndPass(targets, values, calldatas, description) {
    const tx = await governance.connect(proposer).propose(targets, values, calldatas, description);
    const receipt = await tx.wait();
    const event = receipt.logs.find(l => {
      try { return governance.interface.parseLog(l)?.name === "ProposalCreated"; } catch { return false; }
    });
    const proposalId = governance.interface.parseLog(event).args.proposalId;

    await mine(VOTING_DELAY + 1);
    await governance.connect(voter1).castVote(proposalId, 1); // For
    await mine(VOTING_PERIOD + 1);

    return proposalId;
  }

  before(deployAll);

  describe("Core Governance Flow", function () {
    it("Full cycle: propose → vote → queue → time-advance → execute minting", async function () {
      const recipient = voter3.address;
      const mintAmount = ethers.parseEther("999");

      const mintCalldata = token.interface.encodeFunctionData("mint", [recipient, mintAmount]);
      const description = "Mint test allocation via governance";

      const proposalId = await proposeAndPass(
        [await token.getAddress()],
        [0n],
        [mintCalldata],
        description,
      );

      // State should be Succeeded (4)
      expect(await governance.state(proposalId)).to.equal(4);

      // Queue in timelock
      const descHash = ethers.id(description);
      await governance.connect(proposer).queue(
        [await token.getAddress()], [0n], [mintCalldata], descHash,
      );
      expect(await governance.state(proposalId)).to.equal(5); // Queued

      // Advance past timelock delay
      await time.increase(MIN_DELAY + 1);

      const balBefore = await token.balanceOf(recipient);
      await governance.connect(proposer).execute(
        [await token.getAddress()], [0n], [mintCalldata], descHash,
      );
      expect(await governance.state(proposalId)).to.equal(7); // Executed
      expect(await token.balanceOf(recipient)).to.equal(balBefore + mintAmount);
    });

    it("Proposal defeated when against votes exceed for votes", async function () {
      const description = "Bad proposal - should be defeated";
      const calldata = token.interface.encodeFunctionData("mint", [nonHolder.address, ethers.parseEther("1")]);

      const tx = await governance.connect(proposer).propose(
        [await token.getAddress()], [0n], [calldata], description,
      );
      const receipt = await tx.wait();
      const log = receipt.logs.find(l => {
        try { return governance.interface.parseLog(l)?.name === "ProposalCreated"; } catch { return false; }
      });
      const proposalId = governance.interface.parseLog(log).args.proposalId;

      await mine(VOTING_DELAY + 1);
      await governance.connect(voter1).castVote(proposalId, 0); // Against
      await governance.connect(voter2).castVote(proposalId, 1); // For (fewer votes)
      await mine(VOTING_PERIOD + 1);

      expect(await governance.state(proposalId)).to.equal(3); // Defeated
    });

    it("Quorum not met defeats proposal", async function () {
      const description = "Low-participation proposal";
      const calldata = token.interface.encodeFunctionData("mint", [nonHolder.address, ethers.parseEther("1")]);

      const tx = await governance.connect(proposer).propose(
        [await token.getAddress()], [0n], [calldata], description,
      );
      const receipt = await tx.wait();
      const log = receipt.logs.find(l => {
        try { return governance.interface.parseLog(l)?.name === "ProposalCreated"; } catch { return false; }
      });
      const proposalId = governance.interface.parseLog(log).args.proposalId;

      await mine(VOTING_DELAY + 1);
      // Only voter3 (small holdings) votes — well below 4% quorum
      await governance.connect(voter3).castVote(proposalId, 1);
      await mine(VOTING_PERIOD + 1);

      expect(await governance.state(proposalId)).to.equal(3); // Defeated (quorum not met)
    });

    it("Cannot execute before timelock delay", async function () {
      const description = "Early execute attempt";
      const mintCalldata = token.interface.encodeFunctionData("mint", [voter3.address, ethers.parseEther("1")]);

      const proposalId = await proposeAndPass(
        [await token.getAddress()], [0n], [mintCalldata], description,
      );

      const descHash = ethers.id(description);
      await governance.connect(proposer).queue(
        [await token.getAddress()], [0n], [mintCalldata], descHash,
      );

      // Do NOT advance time — should fail
      await expect(
        governance.connect(proposer).execute(
          [await token.getAddress()], [0n], [mintCalldata], descHash,
        )
      ).to.be.reverted;
    });

    it("Cannot vote twice on the same proposal", async function () {
      const description = "Double vote test";
      const calldata = token.interface.encodeFunctionData("mint", [voter2.address, ethers.parseEther("1")]);
      const tx = await governance.connect(proposer).propose(
        [await token.getAddress()], [0n], [calldata], description,
      );
      const receipt = await tx.wait();
      const log = receipt.logs.find(l => {
        try { return governance.interface.parseLog(l)?.name === "ProposalCreated"; } catch { return false; }
      });
      const proposalId = governance.interface.parseLog(log).args.proposalId;

      await mine(VOTING_DELAY + 1);
      await governance.connect(voter2).castVote(proposalId, 1);
      await expect(governance.connect(voter2).castVote(proposalId, 0)).to.be.reverted;
    });

    it("Non-holder below threshold cannot propose", async function () {
      const calldata = token.interface.encodeFunctionData("mint", [nonHolder.address, ethers.parseEther("1")]);
      await expect(
        governance.connect(nonHolder).propose(
          [await token.getAddress()], [0n], [calldata], "Unauthorized proposal",
        )
      ).to.be.reverted;
    });
  });

  describe("Governance → RewardDistributor Parameter Change", function () {
    it("Governance can update max mint supply on RewardDistributor via timelock", async function () {
      const newCap = ethers.parseEther("999999999");
      const calldata = rewardDistributor.interface.encodeFunctionData("setMaxMintSupply", [newCap]);
      const description = "Update max mint supply via governance";

      const proposalId = await proposeAndPass(
        [await rewardDistributor.getAddress()], [0n], [calldata], description,
      );

      const descHash = ethers.id(description);
      await governance.connect(proposer).queue(
        [await rewardDistributor.getAddress()], [0n], [calldata], descHash,
      );
      await time.increase(MIN_DELAY + 1);
      await governance.connect(proposer).execute(
        [await rewardDistributor.getAddress()], [0n], [calldata], descHash,
      );

      expect(await rewardDistributor.maxMintSupply()).to.equal(newCap);
    });
  });
});
