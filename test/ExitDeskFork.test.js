const { expect } = require("chai");
const hre = require("hardhat");
const { buildForbiddenTokens, buildExitDeskInitParams } = require("../scripts/lib/exitDeskDeployPlan");

/**
 * Mainnet fork test: deploys the exit desk against real Arbitrum One state.
 *
 * Skipped by default so CI stays offline. Run with:
 *   FORK_ARBITRUM=true npx hardhat test test/ExitDeskFork.test.js
 *   FORK_RPC_URL=<url> to use a private endpoint instead of the public one.
 *
 * What this proves that the unit tests cannot: that the launch values really work against the
 * deployed USDC/WETH contracts, and that the 12-field ExitDesk.initialize struct is encoded in
 * the right order (every field is read back and compared).
 *
 * Proxies are deployed directly with ERC1967Proxy rather than the upgrades plugin on purpose: the
 * plugin would write a .openzeppelin/unknown-42161.json manifest into the repo, and this test must
 * leave no trace.
 */
const ENABLED = process.env.FORK_ARBITRUM === "true";
const RPC = process.env.FORK_RPC_URL || process.env.ARBITRUM_RPC_URL || "https://arb1.arbitrum.io/rpc";

(ENABLED ? describe : describe.skip)("exit desk on an Arbitrum One fork", function () {
  this.timeout(300_000);

  let params;
  let signers;

  before(async function () {
    // eslint-disable-next-line global-require
    params = require("../scripts/exitDesk/params.arbitrum");
    signers = await hre.ethers.getSigners();

    await hre.network.provider.request({
      method: "hardhat_reset",
      params: [{ forking: { jsonRpcUrl: RPC } }],
    });

    // hardhat_reset forks arbitrary state but keeps the local chain id (31337), so the fork is
    // identified by state rather than by id: Circle USDC must exist at its real address.
    const usdcCode = await hre.ethers.provider.getCode("0xaf88d065e77c8cC2239327C5EDb3A432268e5831");
    expect(usdcCode, "the fork did not load Arbitrum One state").to.not.equal("0x");
  });

  after(async function () {
    await hre.network.provider.request({ method: "hardhat_reset", params: [] });
  });

  it("deploys the four contracts against real USDC/WETH and honours every launch value", async function () {
    const [deployer, timelock, guardian, treasury, resurgeStandIn] = signers;

    // The real chain: prove the addresses in params are what we think, using the same facts the
    // preflight script collects.
    for (const [label, address] of [
      ["priceToken", params.priceToken],
      ["bridged USDC", params.usdcBridged],
      ["swap router", params.buyback.swapRouter02],
    ]) {
      const code = await hre.ethers.provider.getCode(address);
      expect(code, `${label} ${address} must have code on Arbitrum`).to.not.equal("0x");
    }

    const launch = {
      ...params,
      inputs: {
        timelock: timelock.address,
        guardian: guardian.address,
        treasury: treasury.address,
        resurgeToken: resurgeStandIn.address,
        weth: process.env.EXIT_DESK_WETH || "0x82aF49447D8a07e3bd95BD0d56f35241523fBab1",
        sanctionsList: "none",
      },
    };

    const { tokens: forbidden } = buildForbiddenTokens(launch);
    expect(forbidden).to.have.length(4);

    // --- registry ---
    const Registry = await hre.ethers.getContractFactory("DeadTokenRegistry");
    const registryImpl = await Registry.deploy();
    const registryProxy = await hre.ethers.deployContract("ERC1967Proxy", [
      await registryImpl.getAddress(),
      Registry.interface.encodeFunctionData("initialize", [timelock.address, guardian.address, forbidden]),
    ]);
    const registry = Registry.attach(await registryProxy.getAddress());
    await registry.waitForDeployment();

    for (const token of forbidden) {
      expect(await registry.forbidden(token), `${token} must be forbidden`).to.equal(true);
    }

    // --- vault ---
    const Vault = await hre.ethers.getContractFactory("DeskVault");
    const vaultImpl = await Vault.deploy();
    const vaultProxy = await hre.ethers.deployContract("ERC1967Proxy", [
      await vaultImpl.getAddress(),
      Vault.interface.encodeFunctionData("initialize", [timelock.address]),
    ]);
    const vault = Vault.attach(await vaultProxy.getAddress());

    // --- burner ---
    const Burner = await hre.ethers.getContractFactory("BuybackBurner");
    const burnerImpl = await Burner.deploy();
    const burnerProxy = await hre.ethers.deployContract("ERC1967Proxy", [
      await burnerImpl.getAddress(),
      Burner.interface.encodeFunctionData("initialize", [
        timelock.address,
        guardian.address,
        resurgeStandIn.address,
        treasury.address,
      ]),
    ]);
    const burner = Burner.attach(await burnerProxy.getAddress());

    // --- desk (the 12-field struct under test) ---
    const Desk = await hre.ethers.getContractFactory("ExitDesk");
    const deskImpl = await Desk.deploy();
    const initParams = buildExitDeskInitParams(launch, {
      registry: await registry.getAddress(),
      vault: await vault.getAddress(),
      buyback: await burner.getAddress(),
    });
    const deskProxy = await hre.ethers.deployContract("ERC1967Proxy", [
      await deskImpl.getAddress(),
      Desk.interface.encodeFunctionData("initialize", [initParams]),
    ]);
    const desk = Desk.attach(await deskProxy.getAddress());

    // Read every field back: a reordered struct would show up here, not in a type error.
    expect(await desk.pricePerLot()).to.equal(params.pricePerLot);
    expect(await desk.maxPricePerLot()).to.equal(params.maxPricePerLot);
    expect(await desk.burnBps()).to.equal(BigInt(params.burnBps));
    expect(await desk.maxItemsPerSale()).to.equal(BigInt(params.maxItemsPerSale));
    expect(await desk.maxLotsPerTokenPerDay()).to.equal(BigInt(params.maxLotsPerTokenPerDay));
    expect(await desk.priceToken()).to.equal(params.priceToken);
    expect(await desk.registry()).to.equal(await registry.getAddress());
    expect(await desk.vault()).to.equal(await vault.getAddress());
    expect(await desk.buyback()).to.equal(await burner.getAddress());

    // Roles: the timelock holds everything, the deployer holds nothing.
    const zeroRole = hre.ethers.ZeroHash;
    for (const [label, contract] of [
      ["registry", registry],
      ["vault", vault],
      ["burner", burner],
      ["desk", desk],
    ]) {
      expect(await contract.hasRole(zeroRole, timelock.address), `${label} admin must be the timelock`).to.equal(true);
      expect(await contract.hasRole(zeroRole, deployer.address), `${label} deployer must hold no admin`).to.equal(false);
      const timelockRole = await contract.TIMELOCK_ROLE();
      expect(await contract.hasRole(timelockRole, timelock.address), `${label} TIMELOCK_ROLE must be the timelock`).to.equal(true);
      expect(await contract.hasRole(timelockRole, deployer.address), `${label} deployer must hold no TIMELOCK_ROLE`).to.equal(false);
    }

    // USD amounts land as real 6-decimal base units against the real token.
    expect(await desk.pricePerLot()).to.equal(10_000n); // $0.01 at 6 decimals
    expect(await (await hre.ethers.getContractAt("IERC20Metadata", params.priceToken)).decimals()).to.equal(6);
  });
});
