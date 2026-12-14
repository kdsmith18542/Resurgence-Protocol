// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "./utils/ReentrancyGuardUpgradeable.sol";
import "./ResurgeToken.sol";
import "./CrossChainReceiver.sol";
import "./interfaces/ISP1DormancyVerifier.sol"; // canonical (single declaration; do NOT redeclare locally)

interface IPriceOracle {
    function latestRoundData() external view returns (
        uint80 roundId,
        int256 answer,
        uint256 startedAt,
        uint256 updatedAt,
        uint80 answeredInRound
    );
    function decimals() external view returns (uint8);
}

/// @title RewardDistributor - Manages the minting and distribution of RESURGE rewards
/// @notice This contract is authorized to mint RESURGE tokens and is called by staking pools
/// @dev Implements AccessControl for management and Pausable for emergencies. UUPS Upgradeable.
contract RewardDistributor is Initializable, AccessControlUpgradeable, PausableUpgradeable, ReentrancyGuardUpgradeable, UUPSUpgradeable, IRewardDistributorBridge {
    /// @notice Role for governance configuration and UUPS upgrades.
    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");
    /// @notice Role that can pause minting in an emergency.
    bytes32 public constant EMERGENCY_PAUSER = keccak256("EMERGENCY_PAUSER");
    /// @notice Role that can update the price oracle configuration.
    bytes32 public constant ORACLE_MANAGER_ROLE = keccak256("ORACLE_MANAGER_ROLE");
    /// @notice Role held by the BaaLS EVMSubmitter for ed25519-signed dormancy proof submission.
    bytes32 public constant DORMANCY_ORACLE_ROLE = keccak256("DORMANCY_ORACLE_ROLE");
    /// @notice Role held by the BaaLS RelayWatcher for relay-bridge minting.
    bytes32 public constant RELAY_MINTER_ROLE = keccak256("RELAY_MINTER_ROLE");
    /// @notice Role required to call verifyAndMint() with SP1 zkVM proofs.
    bytes32 public constant SP1_VERIFIER_ROLE = keccak256("SP1_VERIFIER_ROLE");

    /// @notice Caller is not an authorized staking pool.
    error RewardDistributor_UnauthorizedPool();
    /// @notice Caller is not an authorized CCIP bridge.
    error RewardDistributor_UnauthorizedBridge();
    /// @notice Caller does not hold RELAY_MINTER_ROLE.
    error RewardDistributor_UnauthorizedRelayer();
    /// @notice Minting would exceed maxMintSupply.
    error RewardDistributor_ExceedsMaxSupply();
    /// @notice A zero address was provided where a real address is required.
    error RewardDistributor_InvalidAddress();
    /// @notice New maxMintSupply is below totalResurgeMinted.
    error RewardDistributor_SupplyTooLow();
    /// @notice Price oracle's last update is older than oracleStaleThreshold.
    error RewardDistributor_OracleStale();
    /// @notice Price oracle is not configured.
    error RewardDistributor_OracleNotSet();
    /// @notice A dormancy proof with this hash has already been processed.
    error RewardDistributor_ProofAlreadyProcessed();
    /// @notice A relay claim with this (crossChainSender, sourceChainId, nonce) key was already processed.
    error RewardDistributor_RelayAlreadyProcessed();
    /// @notice Proof data fields are missing or inconsistent.
    error RewardDistributor_InvalidProofData();
    /// @notice Source chain selector is not whitelisted.
    error RewardDistributor_InvalidSourceChain();
    /// @notice sp1DormancyVerifier address has not been set.
    error RewardDistributor_SP1VerifierNotSet();
    /// @notice SP1 on-chain proof verification failed.
    error RewardDistributor_SP1ProofVerificationFailed();
    /// @notice The legacy ed25519 submitDormancyProof path has been deactivated in favour of SP1.
    error RewardDistributor_LegacyPathDeactivated();
    /// @notice Caller does not hold SP1_VERIFIER_ROLE.
    error RewardDistributor_UnauthorizedSP1Caller();
    /// @notice The source wallet has already been rewarded through this distributor.
    error RewardDistributor_WalletAlreadyClaimed();
    /// @notice The (sourceChainId, crossChainSender) pair is not an approved relay source.
    error RewardDistributor_UnauthorizedRelaySender();
    /// @notice Relay mint limits have not been configured by governance.
    error RewardDistributor_RelayLimitsNotSet();
    /// @notice Relay mint would exceed the per-transaction or per-period limit.
    error RewardDistributor_RelayCapExceeded();
    /// @notice Relay limit parameters are out of range.
    error RewardDistributor_InvalidRelayLimits();

    /// @notice The ResurgeToken contract whose `mint()` this contract calls.
    ResurgeToken public resurgenceToken;
    /// @notice Running total of RESURGE minted by this contract (wei).
    uint256 public totalResurgeMinted;
    /// @notice Maximum RESURGE this contract may ever mint (hard cap, wei).
    uint256 public maxMintSupply;
    /// @notice Staking pools authorised to trigger RESURGE minting via mintAndDistribute().
    mapping(address => bool) public authorizedStakingPools;
    /// @notice CCIP CrossChainReceiver contracts authorized to trigger bridge minting.
    mapping(address => bool) public authorizedBridges;

    /// @notice Chainlink-compatible price oracle for RESURGE/USD (optional).
    IPriceOracle public priceOracle;
    /// @notice Number of seconds after which an oracle price is considered stale.
    uint256 public oracleStaleThreshold;
    /// @notice Block timestamp of the most recent price update fetched from the oracle.
    uint256 public oracleLastUpdate;
    /// @notice Most recent RESURGE price cached from the oracle.
    uint256 public oracleLastPrice;
    /// @notice When false, oracle price checks are bypassed.
    bool public oracleEnabled;
    // slither-disable-next-line constable-states
    address public fallbackPriceAddress; // reserved storage slot — never set; kept for proxy layout safety

    /// @notice Tracks dormancy proof hashes already processed (replay protection).
    mapping(bytes32 => bool) public processedProofs;
    /// @notice Fixed RESURGE reward amount per non-EVM dormancy attestation (wei).
    uint256 public nonEvmRewardAmount;

    /// @notice SP1DormancyVerifier contract for on-chain Groth16 proof verification.
    ISP1DormancyVerifier public sp1DormancyVerifier;
    /// @notice Fixed RESURGE reward amount per successfully verified SP1 proof (wei).
    uint256 public sp1RewardAmount;
    /// @notice Tracks SP1 proof hashes already processed (replay protection).
    mapping(bytes32 => bool) public processedSP1Proofs;

    /// @notice Replay-protection store for relay bridge claims.
    /// @dev Key: keccak256(abi.encodePacked(sourceChainId, crossChainSender, nonce))
    ///      Unique across spokes even when sender addresses are identical across chains.
    mapping(bytes32 => bool) public processedRelays;

    /// @notice Approved relay sources: sourceChainId => CrossChainSender address => allowed.
    mapping(uint256 => mapping(address => bool)) public authorizedRelaySenders;
    /// @notice Maximum RESURGE a single mintForRelay call may mint (wei). 0 = relay minting disabled.
    uint256 public maxRelayMintPerTx;
    /// @notice Maximum RESURGE mintForRelay may mint per relay period (wei). 0 = relay minting disabled.
    uint256 public maxRelayMintPerPeriod;
    /// @notice Length of a relay rate-limit period in seconds. 0 = relay minting disabled.
    uint256 public relayPeriodDuration;
    /// @notice Start timestamp of the current relay period.
    uint256 public relayPeriodStart;
    /// @notice RESURGE minted through mintForRelay in the current period (wei).
    uint256 public relayMintedInPeriod;

    /// @notice One-time claim marker per source wallet: keccak256(abi.encode(chainId, walletAddress)).
    /// @dev Kept in the minting contract so replacing the verifier cannot reset paid wallets.
    mapping(bytes32 => bool) public claimedWallets;

    /// @notice Emitted when a staking pool mints RESURGE via mintAndDistribute().
    event TokensMintedAndDistributed(address indexed to, uint256 amount);
    /// @notice Emitted when a CCIP bridge triggers minting via mintForBridge().
    event TokensMintedForBridge(address indexed user, uint256 amount, address indexed bridge);
    /// @notice Emitted when the BaaLS relay watcher mints via mintForRelay().
    event TokensMintedForRelay(address indexed user, uint256 amount, address indexed crossChainSender, uint256 nonce);
    /// @notice Emitted when the hard mint cap is changed.
    event MaxMintSupplyUpdated(uint256 newMaxSupply);
    /// @notice Emitted when a staking pool is granted minting access.
    event StakingPoolAuthorized(address indexed stakingPool);
    /// @notice Emitted when a staking pool's minting access is revoked.
    event StakingPoolDeauthorized(address indexed stakingPool);
    /// @notice Emitted when a CCIP bridge is authorised.
    event BridgeAuthorized(address indexed bridge);
    /// @notice Emitted when a CCIP bridge is deauthorised.
    event BridgeDeauthorized(address indexed bridge);
    /// @notice Emitted when the price oracle is configured.
    event PriceOracleSet(address indexed oracle, uint8 decimals);
    /// @notice Emitted when oracle price checking is toggled.
    event OracleEnabled(bool enabled);
    /// @notice Emitted when a fresh oracle price is cached.
    event OraclePriceUpdated(uint256 price, uint256 timestamp);
    /// @notice Emitted when the per-proof non-EVM reward amount is changed.
    event NonEvmRewardAmountUpdated(uint256 newAmount);
    /// @notice Emitted when a relay source is approved or removed.
    event RelaySenderSet(uint256 indexed sourceChainId, address indexed crossChainSender, bool allowed);
    /// @notice Emitted when relay mint limits change.
    event RelayLimitsUpdated(uint256 maxPerTx, uint256 maxPerPeriod, uint256 periodDuration);
    event SP1DormancyProofProcessed(
        bytes32 indexed proofHash,
        bytes32 indexed chainId,
        string indexed walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        uint256 amount
    );
    event DormancyProofProcessed(
        bytes32 indexed proofHash,
        bytes32 indexed chainId,
        address indexed dormantWallet,
        uint256 dormantSinceBlock,
        uint256 currentBlock,
        uint256 amount
    );

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initializes the RewardDistributor with the token and initial supply cap
    /// @param _resurgenceTokenAddress Address of the RESURGE token
    /// @param _initialMaxMintSupply Initial maximum tokens that can be minted via rewards
    /// @param _timelock Address of the Timelock controller
    function initialize(
        address _resurgenceTokenAddress, 
        uint256 _initialMaxMintSupply,
        address _timelock
    ) public initializer {
        if (_resurgenceTokenAddress == address(0) || _timelock == address(0)) revert RewardDistributor_InvalidAddress();
        
        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();

        resurgenceToken = ResurgeToken(_resurgenceTokenAddress);
        maxMintSupply = _initialMaxMintSupply;
        emit MaxMintSupplyUpdated(_initialMaxMintSupply);
        
        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);
        _grantRole(EMERGENCY_PAUSER, _timelock);

        // Grant temporary roles to deployer for setup
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(TIMELOCK_ROLE, msg.sender);
    }

    /// @notice Authorizes a staking pool to call mintAndDistribute
    /// @param _stakingPool Address of the pool to authorize
    function authorizeStakingPool(address _stakingPool) public onlyRole(TIMELOCK_ROLE) {
        if (_stakingPool == address(0)) revert RewardDistributor_InvalidAddress();
        authorizedStakingPools[_stakingPool] = true;
        emit StakingPoolAuthorized(_stakingPool);
    }

    /// @notice Deauthorizes a staking pool
    /// @param _stakingPool Address of the pool to deauthorize
    function unauthorizeStakingPool(address _stakingPool) public onlyRole(TIMELOCK_ROLE) {
        if (_stakingPool == address(0)) revert RewardDistributor_InvalidAddress();
        authorizedStakingPools[_stakingPool] = false;
        emit StakingPoolDeauthorized(_stakingPool);
    }

    /// @notice Mints and distributes rewards to a user
    /// @dev Only callable by authorized staking pools
    /// @param _to User address to receive rewards
    /// @param _amount Amount of RESURGE to mint
    /// @return Success boolean
    function mintAndDistribute(address _to, uint256 _amount) public whenNotPaused nonReentrant returns (bool) {
        if (!authorizedStakingPools[msg.sender]) revert RewardDistributor_UnauthorizedPool();
        
        uint256 newTotalMinted = totalResurgeMinted + _amount;
        if (newTotalMinted > maxMintSupply) revert RewardDistributor_ExceedsMaxSupply();
        
        totalResurgeMinted = newTotalMinted;
        resurgenceToken.mint(_to, _amount);
        emit TokensMintedAndDistributed(_to, _amount);
        return true;
    }

    /// @notice Mints RESURGE for a user whose reward was relayed via BaaLS EVMSubmitter
    /// @dev Only callable by RELAY_MINTER_ROLE holders (BaaLS EVMSubmitter address).
    ///      Replay protection: keccak256(sourceChainId, crossChainSender, nonce)
    ///      must not already be processed.
    ///      The crossChainSender is the spoke-chain contract address that emitted BridgeClaimRequested.
    ///      Combined with source chain + nonce, this is globally unique across all spokes.
    /// @param user Recipient on the hub chain
    /// @param amount RESURGE amount to mint
    /// @param sourceChainId EVM chain ID of the spoke where the relay event originated
    /// @param crossChainSender Address of the CrossChainSender on the spoke chain that emitted the event
    /// @param nonce Relay nonce from the BridgeClaimRequested event
    function mintForRelay(
        address user,
        uint256 amount,
        uint256 sourceChainId,
        address crossChainSender,
        uint256 nonce
    ) external whenNotPaused nonReentrant
    {
        if (!hasRole(RELAY_MINTER_ROLE, msg.sender)) revert RewardDistributor_UnauthorizedRelayer();
        if (user == address(0) || crossChainSender == address(0)) revert RewardDistributor_InvalidAddress();
        if (sourceChainId == 0) revert RewardDistributor_InvalidSourceChain();
        if (!authorizedRelaySenders[sourceChainId][crossChainSender]) revert RewardDistributor_UnauthorizedRelaySender();

        bytes32 relayKey = keccak256(abi.encodePacked(sourceChainId, crossChainSender, nonce));
        if (processedRelays[relayKey]) revert RewardDistributor_RelayAlreadyProcessed();
        processedRelays[relayKey] = true;

        _consumeRelayAllowance(amount);

        uint256 newTotalMinted = totalResurgeMinted + amount;
        if (newTotalMinted > maxMintSupply) revert RewardDistributor_ExceedsMaxSupply();
        totalResurgeMinted = newTotalMinted;

        resurgenceToken.mint(user, amount);
        emit TokensMintedForRelay(user, amount, crossChainSender, nonce);
        emit TokensMintedAndDistributed(user, amount);
    }

    /// @dev Enforces the per-transaction and per-period relay limits. Fails closed when unset,
    ///      so a relayer key on its own can never mint more than governance allows per period.
    function _consumeRelayAllowance(uint256 amount) internal {
        if (maxRelayMintPerTx == 0 || maxRelayMintPerPeriod == 0 || relayPeriodDuration == 0) {
            revert RewardDistributor_RelayLimitsNotSet();
        }
        if (amount > maxRelayMintPerTx) revert RewardDistributor_RelayCapExceeded();
        if (block.timestamp >= relayPeriodStart + relayPeriodDuration) {
            relayPeriodStart = block.timestamp;
            relayMintedInPeriod = 0;
        }
        uint256 newPeriodTotal = relayMintedInPeriod + amount;
        if (newPeriodTotal > maxRelayMintPerPeriod) revert RewardDistributor_RelayCapExceeded();
        relayMintedInPeriod = newPeriodTotal;
    }

    /// @notice Approve or remove a spoke-chain CrossChainSender as a relay source
    /// @param sourceChainId EVM chain ID of the spoke
    /// @param crossChainSender CrossChainSender contract address on that spoke
    /// @param allowed Whether relay claims from this source may be minted
    function setRelaySender(uint256 sourceChainId, address crossChainSender, bool allowed) public onlyRole(TIMELOCK_ROLE) {
        if (crossChainSender == address(0)) revert RewardDistributor_InvalidAddress();
        if (sourceChainId == 0) revert RewardDistributor_InvalidSourceChain();
        authorizedRelaySenders[sourceChainId][crossChainSender] = allowed;
        emit RelaySenderSet(sourceChainId, crossChainSender, allowed);
    }

    /// @notice Sets relay mint limits. Any zero value disables relay minting.
    /// @dev Changing the limits restarts the period clock but keeps what was already minted in it.
    ///      Restarting the clock stops a shorter period from passing the rollover test on the next
    ///      mint, and keeping `relayMintedInPeriod` stops a limit change from handing the relayer
    ///      a fresh full budget. The spent amount only clears when the new period has run out.
    /// @param _maxPerTx Maximum RESURGE per mintForRelay call (wei)
    /// @param _maxPerPeriod Maximum RESURGE per period across all relay mints (wei)
    /// @param _periodDuration Period length in seconds (at most 30 days)
    function setRelayLimits(uint256 _maxPerTx, uint256 _maxPerPeriod, uint256 _periodDuration) public onlyRole(TIMELOCK_ROLE) {
        if (_periodDuration > 30 days || _maxPerTx > _maxPerPeriod) revert RewardDistributor_InvalidRelayLimits();
        maxRelayMintPerTx = _maxPerTx;
        maxRelayMintPerPeriod = _maxPerPeriod;
        relayPeriodDuration = _periodDuration;
        relayPeriodStart = block.timestamp;
        emit RelayLimitsUpdated(_maxPerTx, _maxPerPeriod, _periodDuration);
    }

    /// @notice Authorize a CrossChainReceiver to call mintForBridge
    /// @param _bridge Address of the CrossChainReceiver on the hub
    function authorizeBridge(address _bridge) public onlyRole(TIMELOCK_ROLE) {
        if (_bridge == address(0)) revert RewardDistributor_InvalidAddress();
        authorizedBridges[_bridge] = true;
        emit BridgeAuthorized(_bridge);
    }

    /// @notice Deauthorize a bridge receiver
    function unauthorizeBridge(address _bridge) public onlyRole(TIMELOCK_ROLE) {
        if (_bridge == address(0)) revert RewardDistributor_InvalidAddress();
        authorizedBridges[_bridge] = false;
        emit BridgeDeauthorized(_bridge);
    }

    /// @notice Mints RESURGE for a user whose reward was bridged from a spoke chain
    /// @dev Only callable by an authorized CrossChainReceiver on the hub
    /// @param user The recipient address (user on the hub chain)
    /// @param amount RESURGE amount to mint
    function mintForBridge(address user, uint256 amount) external whenNotPaused nonReentrant {
        if (!authorizedBridges[msg.sender]) revert RewardDistributor_UnauthorizedBridge();
        uint256 newTotalMinted = totalResurgeMinted + amount;
        if (newTotalMinted > maxMintSupply) revert RewardDistributor_ExceedsMaxSupply();
        totalResurgeMinted = newTotalMinted;
        resurgenceToken.mint(user, amount);
        emit TokensMintedForBridge(user, amount, msg.sender);
    }

    /// @notice Backwards compatibility function for adding authorized pools
    /// @param _stakingPool Address to authorize
    function addAuthorizedStakingPool(address _stakingPool) public onlyRole(TIMELOCK_ROLE) {
        authorizeStakingPool(_stakingPool);
    }

    /// @notice Backwards compatibility function for removing authorized pools
    /// @param _stakingPool Address to deauthorize
    function removeAuthorizedStakingPool(address _stakingPool) public onlyRole(TIMELOCK_ROLE) {
        unauthorizeStakingPool(_stakingPool);
    }

    /// @notice Updates the maximum supply that can be minted via rewards
    /// @param _newMaxSupply New supply cap
    function setMaxMintSupply(uint256 _newMaxSupply) public onlyRole(TIMELOCK_ROLE) whenNotPaused {
        if (_newMaxSupply < totalResurgeMinted) revert RewardDistributor_SupplyTooLow();
        maxMintSupply = _newMaxSupply;
        emit MaxMintSupplyUpdated(_newMaxSupply);
    }

    /// @notice Sets the Chainlink price oracle for RESURGE
    /// @param _oracle Address of the Chainlink aggregator
    /// @param _staleThreshold Maximum seconds before oracle data is considered stale
    function setPriceOracle(address _oracle, uint256 _staleThreshold) public onlyRole(TIMELOCK_ROLE) {
        if (_oracle == address(0)) revert RewardDistributor_InvalidAddress();
        priceOracle = IPriceOracle(_oracle);
        oracleStaleThreshold = _staleThreshold > 0 ? _staleThreshold : 3600;
        oracleEnabled = true;
        emit PriceOracleSet(_oracle, priceOracle.decimals());
    }

    /// @notice Enables or disables the oracle-based emission adjustment
    function setOracleEnabled(bool _enabled) public onlyRole(TIMELOCK_ROLE) {
        oracleEnabled = _enabled;
        emit OracleEnabled(_enabled);
    }

    /// @notice Manually sets the price when oracle is unavailable (fallback)
    /// @param _price The RESURGE price in oracle decimals (e.g. 8)
    function setFallbackPrice(uint256 _price) public onlyRole(ORACLE_MANAGER_ROLE) {
        oracleLastPrice = _price;
        oracleLastUpdate = block.timestamp;
        emit OraclePriceUpdated(_price, block.timestamp);
    }

    /// @notice Returns the current RESURGE price from the oracle
    /// @return price The current price in oracle decimals (8 for Chainlink USD feeds)
    /// @return valid Whether the oracle data is fresh
    function getResurgePrice() public view returns (uint256 price, bool valid) {
        if (!oracleEnabled || address(priceOracle) == address(0)) {
            // Check fallback
            if (oracleLastPrice > 0 && block.timestamp < oracleLastUpdate + oracleStaleThreshold) {
                return (oracleLastPrice, true);
            }
            return (0, false);
        }
        
        try priceOracle.latestRoundData() returns (
            uint80 roundId,
            int256 answer,
            uint256 startedAt,
            uint256 updatedAt,
            uint80 answeredInRound
        ) {
            if (answer <= 0) return (0, false);
            if (startedAt > block.timestamp) return (0, false);
            if (answeredInRound < roundId) return (0, false);
            if (updatedAt == 0 || block.timestamp > updatedAt + oracleStaleThreshold) {
                // Stale data, try fallback
                if (oracleLastPrice > 0 && block.timestamp < oracleLastUpdate + oracleStaleThreshold) {
                    return (oracleLastPrice, true);
                }
                return (0, false);
            }
            
            price = uint256(answer);
            valid = true;
        } catch {
            if (oracleLastPrice > 0 && block.timestamp < oracleLastUpdate + oracleStaleThreshold) {
                return (oracleLastPrice, true);
            }
            return (0, false);
        }
    }

    /// @notice Calculates an emission multiplier based on RESURGE price
    /// @dev Higher price → higher emission rate (more reward value)
    /// @return multiplier Basis points multiplier (10000 = 1x)
    function getEmissionMultiplier() public view returns (uint256) {
        (uint256 price, bool valid) = getResurgePrice();
        if (!valid || price == 0) return 10000;

        // Base price at $0.05 with 8 decimals = 5000000
        uint256 basePrice = 5000000;

        if (price <= basePrice) return 10000;

        // 10% increase per $0.01 above base (capped at 2x at $0.15)
        uint256 excess = price - basePrice;
        uint256 multiplier = 10000 + (excess * 1000) / 1000000;
        if (multiplier > 20000) multiplier = 20000;

        return multiplier;
    }

    /// @notice Sets the base RESURGE reward amount for non-EVM dormancy attestations
    /// @param _amount RESURGE amount (in wei) minted per valid dormancy proof
    function setNonEvmRewardAmount(uint256 _amount) public onlyRole(TIMELOCK_ROLE) {
        nonEvmRewardAmount = _amount;
        emit NonEvmRewardAmountUpdated(_amount);
    }

    /// @notice Submits a dormancy proof for a non-EVM wallet, attested by ChronoNode + BaaLS
    /// @dev Only callable by authorized dormancy oracles (DORMANCY_ORACLE_ROLE).
    ///      The ChronoNode ed25519 signature fields (signerPubkey, signature) are stored
    ///      on-chain for audit but access control is via msg.sender role.
    /// @param chainId Identifier of the source chain (e.g. "bitcoin" as bytes32)
    /// @param dormantWallet The wallet address that has been dormant
    /// @param dormantSinceBlock Block height when dormancy began
    /// @param currentBlock Current block height at proof generation
    /// @param thresholdBlocks Dormancy threshold applied
    /// @param signerPubkey ChronoNode operator ed25519 public key (hex, 64 chars → 32 bytes)
    /// @param signature ChronoNode operator ed25519 signature (hex, 128 chars → 64 bytes)
    /// @return proofHash Unique identifier for this proof (used for replay protection)
    function submitDormancyProof(
        bytes32 chainId,
        address dormantWallet,
        uint256 dormantSinceBlock,
        uint256 currentBlock,
        uint256 thresholdBlocks,
        bytes32 signerPubkey,
        bytes calldata signature
    ) public view onlyRole(DORMANCY_ORACLE_ROLE) returns (bytes32) {
        revert RewardDistributor_LegacyPathDeactivated();
    }

    /// @notice Verifies SP1 Groth16 dormancy proof and mints rewards (Phase 7)
    /// @dev Restricted to SP1_VERIFIER_ROLE. This path has no epoch caps, so the public
    ///      zk claim path is LegacyClaimRegistry.submitZkDormancyClaim, which is rate-limited
    ///      by DormancyRewardController.
    /// @param zkProof Hex-encoded SP1 Groth16 proof bytes
    /// @param publicInputs Hex-encoded public inputs/commitments from the proof
    /// @param chainId The blockchain chain ID (e.g., "bitcoin", "dogecoin")
    /// @param walletAddress The watched address that is claimed dormant
    /// @param dormantSinceBlock The block height when dormancy window started
    /// @param currentBlock The current block height
    /// @param thresholdBlocks The minimum dormancy window required
    /// @param evmWallet The EVM wallet address that should receive RESURGE rewards
    /// @return proofHash The keccak256 hash of the proof for tracking
    function verifyAndMint(
        bytes calldata zkProof,
        bytes calldata publicInputs,
        bytes32 chainId,
        string calldata walletAddress,
        uint64 dormantSinceBlock,
        uint64 currentBlock,
        uint64 thresholdBlocks,
        address evmWallet
    ) external whenNotPaused nonReentrant returns (bytes32) {
        if (!hasRole(SP1_VERIFIER_ROLE, msg.sender)) revert RewardDistributor_UnauthorizedSP1Caller();
        if (address(sp1DormancyVerifier) == address(0)) revert RewardDistributor_SP1VerifierNotSet();
        if (evmWallet == address(0)) revert RewardDistributor_InvalidAddress();
        if (zkProof.length == 0 || publicInputs.length == 0) revert RewardDistributor_InvalidProofData();
        if (chainId == bytes32(0)) revert RewardDistributor_InvalidSourceChain();

        bytes32 walletKey = keccak256(abi.encode(chainId, walletAddress));
        if (claimedWallets[walletKey]) revert RewardDistributor_WalletAlreadyClaimed();

        // slither-disable-next-line reentrancy-benign
        bytes32 proofHash = sp1DormancyVerifier.verifyDormancyProof(
            zkProof, publicInputs, chainId, walletAddress,
            dormantSinceBlock, currentBlock, thresholdBlocks, evmWallet
        );

        // CEI: all state writes precede the mint call; nonReentrant prevents re-entry through verifyDormancyProof
        if (proofHash == bytes32(0)) revert RewardDistributor_SP1ProofVerificationFailed();
        if (processedSP1Proofs[proofHash]) revert RewardDistributor_ProofAlreadyProcessed();
        processedSP1Proofs[proofHash] = true;
        claimedWallets[walletKey] = true;

        uint256 newTotalMinted = totalResurgeMinted + sp1RewardAmount;
        if (newTotalMinted > maxMintSupply) revert RewardDistributor_ExceedsMaxSupply();
        totalResurgeMinted = newTotalMinted;

        resurgenceToken.mint(evmWallet, sp1RewardAmount);
        emit TokensMintedAndDistributed(evmWallet, sp1RewardAmount);
        emit SP1DormancyProofProcessed(
            proofHash, chainId, walletAddress,
            dormantSinceBlock, currentBlock, thresholdBlocks, sp1RewardAmount
        );

        return proofHash;
    }

    /// @notice Returns whether a source wallet has already been rewarded by this distributor.
    function isWalletClaimed(bytes32 chainId, string calldata walletAddress) external view returns (bool) {
        return claimedWallets[keccak256(abi.encode(chainId, walletAddress))];
    }

    /// @notice Sets the SP1DormancyVerifier contract address
    /// @param _sp1Verifier Address of the SP1DormancyVerifier contract
    function setSP1DormancyVerifier(address _sp1Verifier) public onlyRole(TIMELOCK_ROLE) {
        if (_sp1Verifier == address(0)) revert RewardDistributor_InvalidAddress();
        sp1DormancyVerifier = ISP1DormancyVerifier(_sp1Verifier);
    }

    /// @notice Sets the reward amount for SP1 verified dormancy proofs
    /// @param _amount The amount of RESURGE to mint per valid SP1 proof
    function setSP1RewardAmount(uint256 _amount) public onlyRole(TIMELOCK_ROLE) {
        sp1RewardAmount = _amount;
    }

    /// @notice Pauses the distributor in case of emergency
    function pause() public onlyRole(EMERGENCY_PAUSER) {
        _pause();
    }

    /// @notice Unpauses the distributor
    function unpause() public onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @dev Internal function to authorize an upgrade
    /// @param newImplementation Address of the new implementation
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(TIMELOCK_ROLE) {}

    /**
     * @dev Gap for future storage variables.
     */
    /// @dev Sized so the whole layout keeps the 53 slots first deployed on testnet
    ///      (9 variables + a 44-slot gap): 22 slots of variables above + 31 = 53.
    ///      Earlier versions shrank the gap by fewer slots than they added, which
    ///      pushed the end of the layout 3 slots past what deployed proxies reserved.
    uint256[30] private __gap;
}
