const { expect } = require("chai");
const { ethers, upgrades } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

// Exit desk (phase 1): DeadTokenRegistry, ExitDesk, DeskVault, and the BuybackBurner that
// receives the buy-and-burn half of fees. Buyback behaviour is tested in BuybackBurner.test.js.
// All numbers below are placeholders for tests, not proposed production values.
describe("Exit desk", function () {
  const DAY = 24 * 60 * 60;
  const EVIDENCE = ethers.keccak256(ethers.toUtf8Bytes("listing evidence bundle"));
  const PRICE = ethers.parseUnits("0.01", 18); // price per lot, in the mock "USDC"
  const MAX_PRICE = ethers.parseUnits("1", 18);
  const USDC_FIRST = ethers.parseUnits("3", 18);
  const USDC_EXTRA = ethers.parseUnits("1", 18);
  const USDC_CAP = ethers.parseUnits("25", 18);
  const ETH_FIRST = ethers.parseEther("0.001");
  const ETH_EXTRA = ethers.parseEther("0.0003");
  const ETH_CAP = ethers.parseEther("0.01");
  const ETH = ethers.ZeroAddress;

  let deployer, timelock, guardian, treasury, seller, other;
  let resurge, rewardDistributor, usdc, deadA, deadB, deadC;
  let registry, vault, buyback, desk;

  async function deployCore() {
    [deployer, timelock, guardian, treasury, seller, other] = await ethers.getSigners();

    const ResurgeToken = await ethers.getContractFactory("ResurgeToken");
    resurge = await upgrades.deployProxy(ResurgeToken, [timelock.address, ethers.parseEther("1000000000")], { kind: "uups" });
    const RewardDistributor = await ethers.getContractFactory("RewardDistributor");
    rewardDistributor = await upgrades.deployProxy(
      RewardDistributor,
      [await resurge.getAddress(), ethers.parseEther("500000000"), timelock.address],
      { kind: "uups" }
    );

    const ERC20Mock = await ethers.getContractFactory("ERC20Mock");
    usdc = await ERC20Mock.deploy("USD Coin (mock)", "USDC", 0);
    deadA = await ERC20Mock.deploy("Dead A", "DEADA", 0);
    deadB = await ERC20Mock.deploy("Dead B", "DEADB", 0);
    deadC = await ERC20Mock.deploy("Dead C", "DEADC", 0);
  }

  async function deployDesk() {
    const Registry = await ethers.getContractFactory("DeadTokenRegistry");
    registry = await upgrades.deployProxy(
      Registry,
      [timelock.address, guardian.address, [await resurge.getAddress(), await usdc.getAddress()]],
      { kind: "uups" }
    );
    const Vault = await ethers.getContractFactory("DeskVault");
    vault = await upgrades.deployProxy(Vault, [timelock.address], { kind: "uups" });
    const Buyback = await ethers.getContractFactory("BuybackBurner");
    buyback = await upgrades.deployProxy(
      Buyback,
      [timelock.address, guardian.address, await resurge.getAddress(), treasury.address],
      { kind: "uups" }
    );
    const Desk = await ethers.getContractFactory("ExitDesk");
    desk = await upgrades.deployProxy(
      Desk,
      [
        {
          timelock: timelock.address,
          emergencyPauser: guardian.address,
          registry: await registry.getAddress(),
          vault: await vault.getAddress(),
          buyback: await buyback.getAddress(),
          treasury: treasury.address,
          priceToken: await usdc.getAddress(),
          pricePerLot: PRICE,
          maxPricePerLot: MAX_PRICE,
          burnBps: 5000,
          maxItemsPerSale: 25,
          maxLotsPerTokenPerDay: 2,
        },
      ],
      { kind: "uups" }
    );
    const deskAddr = await desk.getAddress();
    await desk.connect(timelock).configureFeeAsset(await usdc.getAddress(), true, USDC_FIRST, USDC_EXTRA, USDC_CAP);
    await desk.connect(timelock).configureFeeAsset(ETH, true, ETH_FIRST, ETH_EXTRA, ETH_CAP);

    // Fund the float and the seller.
    await usdc.mint(other.address, ethers.parseUnits("100", 18));
    await usdc.connect(other).approve(deskAddr, ethers.MaxUint256);
    await desk.connect(other).fundFloat(ethers.parseUnits("1", 18));

    await usdc.mint(seller.address, ethers.parseUnits("100", 18));
    await usdc.connect(seller).approve(deskAddr, ethers.MaxUint256);
    for (const t of [deadA, deadB, deadC]) {
      await t.mint(seller.address, ethers.parseEther("5000000"));
      await t.connect(seller).approve(deskAddr, ethers.MaxUint256);
    }
    await registry.connect(timelock).listToken(await deadA.getAddress(), EVIDENCE);
    await registry.connect(timelock).listToken(await deadB.getAddress(), EVIDENCE);
  }

  beforeEach(async function () {
    await deployCore();
    await deployDesk();
  });

  describe("DeadTokenRegistry", function () {
    it("lists only through the timelock, with evidence", async function () {
      const c = await deadC.getAddress();
      await expect(registry.connect(other).listToken(c, EVIDENCE)).to.be.reverted;
      await expect(registry.connect(guardian).listToken(c, EVIDENCE)).to.be.reverted;
      await expect(registry.connect(timelock).listToken(c, ethers.ZeroHash))
        .to.be.revertedWithCustomError(registry, "DeadTokenRegistry_MissingEvidence");
      await expect(registry.connect(timelock).listToken(c, EVIDENCE)).to.emit(registry, "TokenListed");
      expect(await registry.isEligible(c)).to.equal(true);
      expect((await registry.getListing(c)).evidenceHash).to.equal(EVIDENCE);
    });

    it("never lists RESURGE or the price token", async function () {
      await expect(registry.connect(timelock).listToken(await resurge.getAddress(), EVIDENCE))
        .to.be.revertedWithCustomError(registry, "DeadTokenRegistry_ForbiddenToken");
      await expect(registry.connect(timelock).listToken(await usdc.getAddress(), EVIDENCE))
        .to.be.revertedWithCustomError(registry, "DeadTokenRegistry_ForbiddenToken");
    });

    it("lets the guardian pause and delist, but only the timelock unpause", async function () {
      const a = await deadA.getAddress();
      await registry.connect(guardian).pauseToken(a);
      expect(await registry.isEligible(a)).to.equal(false);
      await expect(registry.connect(guardian).unpauseToken(a)).to.be.reverted;
      await registry.connect(timelock).unpauseToken(a);
      expect(await registry.isEligible(a)).to.equal(true);
      await registry.connect(guardian).delistToken(a, EVIDENCE);
      expect(await registry.isEligible(a)).to.equal(false);
    });
  });

  describe("ExitDesk selling", function () {
    it("buys one token: tokens to the vault, price to the seller, fee refills the float then splits 50/50", async function () {
      const a = await deadA.getAddress();
      const amount = ethers.parseEther("1234567");
      const usdcBefore = await usdc.balanceOf(seller.address);

      await expect(desk.connect(seller).sell([a], [amount], await usdc.getAddress()))
        .to.emit(desk, "Sale")
        .withArgs(0, seller.address, a, amount, await usdc.getAddress(), PRICE, await usdc.getAddress(), USDC_FIRST);

      expect(await deadA.balanceOf(await vault.getAddress())).to.equal(amount);
      expect(await deadA.balanceOf(await desk.getAddress())).to.equal(0);
      expect(await usdc.balanceOf(seller.address)).to.equal(usdcBefore - USDC_FIRST + PRICE);

      const u = await usdc.getAddress();
      // The fee first puts back the price paid, so the float is unchanged; the rest is split in half.
      expect(await desk.floatBalance(u)).to.equal(ethers.parseUnits("1", 18));
      const rest = USDC_FIRST - PRICE;
      expect(await desk.burnOwed(u)).to.equal(rest / 2n);
      expect(await desk.treasuryOwed(u)).to.equal(rest - rest / 2n);
    });

    it("charges first + extra fee for several tokens, paid in ETH", async function () {
      const tokens = [await deadA.getAddress(), await deadB.getAddress()];
      const fee = ETH_FIRST + ETH_EXTRA;
      expect(await desk.quoteFee(ETH, 2)).to.equal(fee);
      await expect(desk.connect(seller).sell(tokens, [1n, 2n], ETH, { value: fee - 1n }))
        .to.be.revertedWithCustomError(desk, "ExitDesk_WrongEthValue");
      await expect(desk.connect(seller).sell(tokens, [1n, 2n], ETH, { value: fee }))
        .to.emit(desk, "Sale").withArgs(1, seller.address, tokens[1], 2n, await usdc.getAddress(), PRICE, ETH, ETH_EXTRA);
      // An ETH fee can't refill the USDC float, so all of it is split in half.
      expect(await desk.burnOwed(ETH)).to.equal(fee / 2n);
      expect(await desk.treasuryOwed(ETH)).to.equal(fee - fee / 2n);
      expect(await desk.floatBalance(ETH)).to.equal(0);
      expect(await desk.nextSaleId()).to.equal(2);
    });

    it("rejects ETH sent with an ERC-20 fee", async function () {
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], await usdc.getAddress(), { value: 1n }))
        .to.be.revertedWithCustomError(desk, "ExitDesk_WrongEthValue");
    });

    it("rejects unlisted, paused, duplicate, zero-amount and too many tokens", async function () {
      const a = await deadA.getAddress();
      const c = await deadC.getAddress();
      const u = await usdc.getAddress();
      await expect(desk.connect(seller).sell([c], [1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_TokenNotEligible");
      await expect(desk.connect(seller).sell([a, a], [1n, 1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_DuplicateToken");
      await expect(desk.connect(seller).sell([a], [0n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_ZeroAmount");
      await expect(desk.connect(seller).sell([], [], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_BadLength");
      await expect(desk.connect(seller).sell([a], [1n, 2n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_BadLength");
      await desk.connect(timelock).setLimits(1, 2);
      await expect(desk.connect(seller).sell([a, await deadB.getAddress()], [1n, 1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_TooManyItems");
      await registry.connect(guardian).pauseToken(a);
      await expect(desk.connect(seller).sell([a], [1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_TokenNotEligible");
    });

    it("rejects an unaccepted fee asset", async function () {
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], await deadB.getAddress()))
        .to.be.revertedWithCustomError(desk, "ExitDesk_FeeAssetNotAccepted");
    });

    it("rejects tokens that take a transfer fee", async function () {
      const Fot = await ethers.getContractFactory("MockFeeOnTransferToken");
      const fot = await Fot.deploy();
      await fot.mint(seller.address, 1000n);
      await fot.connect(seller).approve(await desk.getAddress(), ethers.MaxUint256);
      await registry.connect(timelock).listToken(await fot.getAddress(), EVIDENCE);
      await expect(desk.connect(seller).sell([await fot.getAddress()], [1000n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ExitDesk_AmountMismatch");
    });

    it("blocks a token that calls back into the desk", async function () {
      const R = await ethers.getContractFactory("MockReentrantToken");
      const evil = await R.deploy();
      const evilAddr = await evil.getAddress();
      await evil.mint(seller.address, 1000n);
      await evil.connect(seller).approve(await desk.getAddress(), ethers.MaxUint256);
      await registry.connect(timelock).listToken(evilAddr, EVIDENCE);
      const payload = desk.interface.encodeFunctionData("sell", [[evilAddr], [1n], await usdc.getAddress()]);
      await evil.setAttack(await desk.getAddress(), payload);
      await expect(desk.connect(seller).sell([evilAddr], [10n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ReentrancyGuardReentrantCall");
      const drain = desk.interface.encodeFunctionData("forwardBurnShare", [await usdc.getAddress()]);
      await evil.setAttack(await desk.getAddress(), drain);
      await expect(desk.connect(seller).sell([evilAddr], [10n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ReentrancyGuardReentrantCall");
    });

    it("enforces the per-token daily lot cap", async function () {
      const a = await deadA.getAddress();
      const u = await usdc.getAddress();
      await desk.connect(seller).sell([a], [1n], u);
      await desk.connect(seller).sell([a], [1n], u);
      await expect(desk.connect(seller).sell([a], [1n], u))
        .to.be.revertedWithCustomError(desk, "ExitDesk_DailyCapReached");
      await time.increase(DAY);
      await desk.connect(seller).sell([a], [1n], u);
    });

    it("refuses to sell when the float can't pay the price", async function () {
      await desk.connect(timelock).withdrawFloat(await usdc.getAddress(), other.address, await desk.floatBalance(await usdc.getAddress()));
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], ETH, { value: ETH_FIRST }))
        .to.be.revertedWithCustomError(desk, "ExitDesk_FloatTooLow");
    });

    it("screens sellers when a sanctions list is set", async function () {
      const S = await ethers.getContractFactory("MockSanctionsList");
      const list = await S.deploy();
      await desk.connect(timelock).setSanctionsList(await list.getAddress());
      await list.setSanctioned(seller.address, true);
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ExitDesk_SellerSanctioned");
    });

    it("pauses on the emergency role and only the timelock unpauses", async function () {
      await desk.connect(guardian).pause();
      await expect(desk.connect(seller).sell([await deadA.getAddress()], [1n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "EnforcedPause");
      await expect(desk.connect(guardian).unpause()).to.be.reverted;
      await desk.connect(timelock).unpause();
    });

    it("refuses to buy its own price or fee assets even if the registry allowed them", async function () {
      // Registry forbids USDC already; this checks the desk's own guard with a fresh registry entry.
      await desk.connect(timelock).configureFeeAsset(await deadC.getAddress(), true, 1n, 1n, 10n);
      await registry.connect(timelock).listToken(await deadC.getAddress(), EVIDENCE);
      await expect(desk.connect(seller).sell([await deadC.getAddress()], [1n], await usdc.getAddress()))
        .to.be.revertedWithCustomError(desk, "ExitDesk_ForbiddenAsset");
    });
  });

  describe("ExitDesk limits on governance", function () {
    it("keeps fees, price and split within their limits", async function () {
      const u = await usdc.getAddress();
      await expect(desk.connect(timelock).configureFeeAsset(u, true, USDC_CAP + 1n, 0, 0))
        .to.be.revertedWithCustomError(desk, "ExitDesk_AboveHardCap");
      await expect(desk.connect(timelock).configureFeeAsset(u, true, 1n, 1n, USDC_CAP + 1n))
        .to.be.revertedWithCustomError(desk, "ExitDesk_FeeCapLocked");
      await desk.connect(timelock).configureFeeAsset(u, true, 1n, 1n, 5n); // lowering is fine
      expect((await desk.feeConfig(u)).maxFee).to.equal(5n);
      await expect(desk.connect(timelock).setPricePerLot(MAX_PRICE + 1n))
        .to.be.revertedWithCustomError(desk, "ExitDesk_AboveHardCap");
      await expect(desk.connect(timelock).setFeeSplit(10001)).to.be.revertedWithCustomError(desk, "ExitDesk_BadSplit");
      await expect(desk.connect(other).setFeeSplit(0)).to.be.reverted;
      await desk.connect(timelock).setFeeSplit(10000); // all to buy-and-burn is allowed
      await expect(desk.connect(timelock).setLimits(51, 1)).to.be.revertedWithCustomError(desk, "ExitDesk_TooManyItems");
      await expect(desk.connect(other).setPricePerLot(0)).to.be.reverted;
    });

    it("gives the deployer no role on any desk contract", async function () {
      for (const c of [registry, vault, buyback, desk]) {
        expect(await c.hasRole(await c.DEFAULT_ADMIN_ROLE(), deployer.address)).to.equal(false);
        expect(await c.hasRole(await c.TIMELOCK_ROLE(), deployer.address)).to.equal(false);
      }
    });

    it("gives no desk contract any minting power", async function () {
      const MINTER_ROLE = await resurge.MINTER_ROLE();
      const roles = [
        await rewardDistributor.DEFAULT_ADMIN_ROLE(),
        await rewardDistributor.TIMELOCK_ROLE(),
        await rewardDistributor.RELAY_MINTER_ROLE(),
        await rewardDistributor.SP1_VERIFIER_ROLE(),
        await rewardDistributor.DORMANCY_ORACLE_ROLE(),
        await rewardDistributor.ORACLE_MANAGER_ROLE(),
      ];
      for (const c of [registry, vault, buyback, desk]) {
        const addr = await c.getAddress();
        expect(await resurge.hasRole(MINTER_ROLE, addr)).to.equal(false);
        for (const r of roles) expect(await rewardDistributor.hasRole(r, addr)).to.equal(false);
        expect(await rewardDistributor.authorizedStakingPools(addr)).to.equal(false);
      }
      const supplyBefore = await resurge.totalSupply();
      await desk.connect(seller).sell([await deadA.getAddress()], [1n], await usdc.getAddress());
      expect(await resurge.totalSupply()).to.equal(supplyBefore);
    });
  });

  describe("Fees out", function () {
    it("pays the treasury and forwards the burn share to the BuybackBurner, in USDC and ETH", async function () {
      const u = await usdc.getAddress();
      const a = await deadA.getAddress();
      await desk.connect(seller).sell([a], [1n], u);
      await desk.connect(seller).sell([await deadB.getAddress()], [1n], ETH, { value: ETH_FIRST });

      const treasUsdc = await desk.treasuryOwed(u);
      const burnUsdc = await desk.burnOwed(u);
      const burnEth = await desk.burnOwed(ETH);
      await desk.connect(other).payTreasury(u);
      expect(await usdc.balanceOf(treasury.address)).to.equal(treasUsdc);

      const buybackAddr = await buyback.getAddress();
      await expect(desk.connect(other).forwardBurnShare(u)).to.emit(desk, "BurnShareForwarded").withArgs(u, burnUsdc);
      await expect(desk.connect(other).forwardBurnShare(ETH)).to.changeEtherBalance(buyback, burnEth);
      expect(await usdc.balanceOf(buybackAddr)).to.equal(burnUsdc);
      expect(await desk.burnOwed(u)).to.equal(0);
      expect(await desk.burnOwed(ETH)).to.equal(0);
      expect(await buyback.pending(u)).to.equal(burnUsdc);
      expect(await buyback.pending(ETH)).to.equal(burnEth);
      // Forwarding again does nothing.
      await desk.connect(other).forwardBurnShare(u);
      expect(await usdc.balanceOf(buybackAddr)).to.equal(burnUsdc);
    });

    it("only the timelock can point the burn share somewhere else", async function () {
      await expect(desk.connect(other).setBuyback(other.address)).to.be.reverted;
      await expect(desk.connect(timelock).setBuyback(ethers.ZeroAddress))
        .to.be.revertedWithCustomError(desk, "ExitDesk_ZeroAddress");
      await expect(desk.connect(timelock).setBuyback(other.address)).to.emit(desk, "BuybackUpdated");
    });

    it("keeps the float level when a fee smaller than the price is paid in USDC", async function () {
      const u = await usdc.getAddress();
      // Price $0.50 per lot, fee $0.30: the whole fee refills the float and nothing is split.
      await desk.connect(timelock).setPricePerLot(ethers.parseUnits("0.5", 18));
      await desk.connect(timelock).configureFeeAsset(u, true, ethers.parseUnits("0.3", 18), 0n, 0);
      const floatBefore = await desk.floatBalance(u);
      await desk.connect(seller).sell([await deadA.getAddress()], [1n], u);
      expect(await desk.floatBalance(u)).to.equal(floatBefore - ethers.parseUnits("0.2", 18));
      expect(await desk.burnOwed(u)).to.equal(0);
      expect(await desk.treasuryOwed(u)).to.equal(0);
    });
  });

  describe("DeskVault", function () {
    it("burns only through the timelock, with evidence", async function () {
      const a = await deadA.getAddress();
      await desk.connect(seller).sell([a], [1000n], await usdc.getAddress());
      await expect(vault.connect(other).burn(a, 10n, EVIDENCE)).to.be.reverted;
      await expect(vault.connect(timelock).burn(a, 10n, ethers.ZeroHash))
        .to.be.revertedWithCustomError(vault, "DeskVault_MissingEvidence");
      await expect(vault.connect(timelock).burn(a, 400n, EVIDENCE)).to.emit(vault, "Burned");
      expect(await vault.holdings(a)).to.equal(600n);
      expect(await deadA.balanceOf("0x000000000000000000000000000000000000dEaD")).to.equal(400n);
    });

    it("does not accept ETH", async function () {
      await expect(other.sendTransaction({ to: await vault.getAddress(), value: 1n })).to.be.reverted;
    });
  });
});
