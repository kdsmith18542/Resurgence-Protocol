// Launch values for the exit desk on Arbitrum One.
//
// These are the values the desk is meant to launch with. Nothing here has been deployed.
// The reasoning for each value is in docs/exit-desk-launch-values.md.
//
// Addresses of people, multisigs and the timelock are deploy-time inputs. They are read
// from the environment so that no key holder is named in this public repo. A deploy must
// fail if any required input is missing; see `requireInputs()` below.
//
// Units: USDC on Arbitrum has 6 decimals, ETH has 18.

const USDC = (n) => BigInt(Math.round(n * 1e6));
const ETHER = (s) => {
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole) * 10n ** 18n + BigInt((frac + "0".repeat(18)).slice(0, 18));
};

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

module.exports = {
  network: "arbitrum",
  chainId: 42161,

  // Circle's native USDC on Arbitrum One (from Circle's published address list).
  // The bridged USDC.e is a different token and is not used.
  priceToken: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831",
  usdcBridged: "0xFF970A61A04b1cA14834A43f5dE4533eBDDB5CC8",

  // What the desk pays for one lot (one token per sale line).
  pricePerLot: USDC(0.01),
  // Hard cap fixed at initialization. Governance can never raise the price above it.
  maxPricePerLot: USDC(1),

  // Fees. ETH is address(0) in the contracts. A sale costs firstTokenFee for its first
  // token and extraTokenFee for each further one. maxFee is the most governance can ever
  // set either fee to; it can be lowered later but never raised.
  // The ETH figures match the USDC ones at about $1,460 per ETH (13 Dec 2026).
  fees: {
    usdc: { firstTokenFee: USDC(3), extraTokenFee: USDC(1), maxFee: USDC(10) },
    eth: { firstTokenFee: ETHER("0.002"), extraTokenFee: ETHER("0.0007"), maxFee: ETHER("0.007") },
  },

  // Fee split. A USDC fee first refills the float by exactly the price the sale paid out,
  // so the float stays level. What is left goes half to buy-and-burn, half to the treasury.
  // Stakers get no share of fees.
  burnBps: 5000,

  // Limits.
  maxItemsPerSale: 25,
  maxLotsPerTokenPerDay: 500,

  // Buy-and-burn limits for the BuybackBurner. Buys can't run until the timelock approves a
  // swap route and a price source, which needs a RESURGE market first. Until then the burn
  // half of fees waits in the BuybackBurner.
  buyback: {
    // Uniswap SwapRouter02 on Arbitrum One, from Uniswap's deployment list. Check again before use.
    swapRouter02: "0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45",
    usdc: { maxAmountPerBuy: USDC(50), minInterval: HOUR, maxSlippageBps: 200, minResurgePerUnit: 0n },
    eth: { maxAmountPerBuy: ETHER("0.03"), minInterval: HOUR, maxSlippageBps: 200, minResurgePerUnit: 0n },
  },

  // Float the treasury puts in at launch (10,000 lots at the launch price).
  initialFloat: USDC(100),

  // Timelock that holds every admin role. TODO.md Phase B asks for at least 2 days.
  timelockMinDelay: 2 * DAY,

  // Deploy-time inputs. Read from the environment; never commit real values here.
  inputs: {
    // Timelock controller. Its proposer and executor should be a multisig smart account.
    timelock: process.env.EXIT_DESK_TIMELOCK,
    // Separate multisig for the guardian (pause or delist a token) and emergency pause.
    guardian: process.env.EXIT_DESK_GUARDIAN,
    // Treasury multisig that receives the treasury share.
    treasury: process.env.EXIT_DESK_TREASURY,
    // RESURGE token: forbidden in the registry, and what the BuybackBurner buys and burns.
    resurgeToken: process.env.EXIT_DESK_RESURGE_TOKEN,
    // WETH on Arbitrum, so it can be forbidden in the registry. Check the address
    // against Arbitrum's own docs before use.
    weth: process.env.EXIT_DESK_WETH,
    // Sanctions oracle with isSanctioned(address). Do not use the Chainalysis oracle:
    // Chainalysis stopped updating it on 18 March 2026. Check that the chosen oracle is
    // live on Arbitrum and still updated. Set to the literal string "none" only with a
    // written decision to launch without on-chain screening.
    sanctionsList: process.env.EXIT_DESK_SANCTIONS_LIST,
  },
};

module.exports.requireInputs = function requireInputs(inputs = module.exports.inputs) {
  const missing = Object.entries(inputs)
    .filter(([, v]) => !v)
    .map(([k]) => k);
  if (missing.length) {
    throw new Error(`Exit desk deploy inputs missing: ${missing.join(", ")}`);
  }
  return inputs;
};
