// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/math/Math.sol";
import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "./utils/ReentrancyGuardUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import "./ResurgeToken.sol";
import "./DeadCoinStakingPool.sol";
import "./RewardDistributor.sol";

/// @dev Interface for interacting with DeadCoinStakingPool instances
interface IDeadCoinStakingPool {
    function initialize(
        address _deadCoinAddress,
        address _resurgenceTokenAddress,
        address _rewardDistributorAddress,
        address _stakingPoolManagerAddress,
        address _timelock,
        address _treasury
    ) external;
    function setRewardRate(uint256 _newRatePerSecond) external;
    function pause() external;
    function unpause() external;
    function grantRole(bytes32 role, address account) external;
    function TIMELOCK_ROLE() external view returns (bytes32);
    function deadCoin() external view returns (address);
    function stakingPoolManager() external view returns (address);
    function rewardRatePerSecond() external view returns (uint256);
    function totalStakedSupply() external view returns (uint256);
    function outstandingRewards() external view returns (uint256);
    function stakeFor(address user, uint256 amount) external;
    function claimRewardsFor(address user) external;
}

/// @title StakingPoolManager - Registry and factory for DeadCoinStakingPools
/// @notice Manages the deployment and administration of individual dead coin staking pools
/// @dev Governed by a Timelock controller for all critical actions. UUPS Upgradeable.
contract StakingPoolManager is Initializable, AccessControlUpgradeable, PausableUpgradeable, ReentrancyGuardUpgradeable, UUPSUpgradeable {
    using SafeERC20 for IERC20;

    /// @notice Role required for governance actions and UUPS upgrades.
    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");
    /// @notice Role that can pause all pools in an emergency.
    bytes32 public constant EMERGENCY_PAUSER = keccak256("EMERGENCY_PAUSER");

    /// @notice A staking pool for this dead coin already exists.
    error StakingPoolManager_PoolExists();
    /// @notice A required address parameter was zero.
    error StakingPoolManager_InvalidAddress();
    /// @notice No pool found for the given dead coin address.
    error StakingPoolManager_PoolNotFound();
    /// @notice The pool still has a live reward rate or staked principal, so it may not be deauthorized.
    error StakingPoolManager_PoolNotRetired();

    /// @notice The address passed to deauthorizeRetiredPool is not a pool this manager created.
    error StakingPoolManager_PoolNotRegistered();

    /// @notice deauthorizeRetiredPool was pointed at the RESURGE pool, which must keep its claim path.
    error StakingPoolManager_ResurgePoolNotRetirable();

    /// @notice When true, applyDynamicRateAll() adjusts reward rates based on pool TVL.
    bool public dynamicRateEnabled;
    /// @notice Starting reward rate used when creating new pools and for dynamic rate baseline (wei/s).
    uint256 public baseRewardRatePerSecond;
    /// @notice Rate reduction applied per 1 million units of TVL (basis points, e.g. 100 = 1%).
    uint256 public tvlDecayFactor;
    /// @notice Floor reward rate — dynamic rate will never go below this (wei/s).
    uint256 public minRewardRatePerSecond;
    /// @notice Ceiling reward rate — dynamic rate will never exceed this (wei/s).
    uint256 public maxRewardRatePerSecond;

    /// @notice Maps dead coin token address → its deployed DeadCoinStakingPool proxy address.
    mapping(address => address) public deadCoinToPoolAddress;
    /// @notice Ordered list of all registered dead coin addresses (used for enumeration).
    address[] public supportedDeadCoins;
    /// @notice ResurgeToken address passed to newly deployed pools.
    address public resurgenceTokenAddress;
    /// @notice RewardDistributor address passed to newly deployed pools.
    address public rewardDistributorAddress;
    /// @notice UUPS implementation contract cloned for each new DeadCoinStakingPool proxy.
    address public stakingPoolImplementation;

    /// @notice Emitted when a new staking pool is deployed and registered.
    event StakingPoolAdded(address indexed deadCoinAddress, address indexed poolAddress, uint256 initialRewardRate);
    /// @notice Emitted when the reward rate of a pool is changed.
    event RewardRateUpdated(address indexed deadCoinAddress, uint256 newRatePerSecond);
    /// @notice Emitted when a pool is paused.
    event StakingPoolPaused(address indexed deadCoinAddress, address indexed poolAddress);
    event StakingPoolUnpaused(address indexed deadCoinAddress, address indexed poolAddress);
    event StakingPoolRemoved(address indexed deadCoinAddress, address indexed poolAddress);
    event StakingPoolDeauthorized(address indexed poolAddress);
    event RoleGrantRequested(address indexed poolAddress, address indexed account, bytes32 role);
    event ImplementationUpdated(address indexed newImplementation);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initializes the manager with core protocol addresses
    /// @param _resurgenceTokenAddress The native RESURGE token address
    /// @param _rewardDistributorAddress The central reward distributor
    /// @param _stakingPoolImplementation The logic contract for staking pools
    /// @param _timelock The timelock address for governance
    function initialize(
        address _resurgenceTokenAddress, 
        address _rewardDistributorAddress,
        address _stakingPoolImplementation,
        address _timelock
    ) public initializer {
        if (_resurgenceTokenAddress == address(0) || _rewardDistributorAddress == address(0) || _stakingPoolImplementation == address(0) || _timelock == address(0)) {
            revert StakingPoolManager_InvalidAddress();
        }

        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();

        resurgenceTokenAddress = _resurgenceTokenAddress;
        rewardDistributorAddress = _rewardDistributorAddress;
        stakingPoolImplementation = _stakingPoolImplementation;
        
        dynamicRateEnabled = false;
        baseRewardRatePerSecond = 1e18;
        tvlDecayFactor = 100;
        minRewardRatePerSecond = 1e17;
        maxRewardRatePerSecond = 10e18;
        
        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);
        _grantRole(EMERGENCY_PAUSER, _timelock);

        // Grant temporary roles to deployer for setup
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(TIMELOCK_ROLE, msg.sender);
    }

    /// @notice Sets a new implementation for future staking pools
    /// @param _newImplementation The address of the new DeadCoinStakingPool logic contract
    function setStakingPoolImplementation(address _newImplementation) public onlyRole(DEFAULT_ADMIN_ROLE) {
        if (_newImplementation == address(0)) revert StakingPoolManager_InvalidAddress();
        stakingPoolImplementation = _newImplementation;
        emit ImplementationUpdated(_newImplementation);
    }

    /// @notice Deploys a new staking pool proxy for a specific dead coin
    /// @param _deadCoinAddress The address of the abandoned/dead ERC20 token
    /// @param _initialRewardRatePerSecond RESURGE tokens to distribute per second
    /// @param _timelock The timelock address that will govern the new pool
    /// @return newPoolAddress The address of the newly deployed pool proxy
    function addStakingPool(
        address _deadCoinAddress, 
        uint256 _initialRewardRatePerSecond,
        address _timelock,
        address _treasury
    ) 
        public 
        onlyRole(TIMELOCK_ROLE) 
        whenNotPaused 
        nonReentrant
        returns (address newPoolAddress) 
    {
        if (deadCoinToPoolAddress[_deadCoinAddress] != address(0)) revert StakingPoolManager_PoolExists();
        if (_timelock == address(0) || _deadCoinAddress == address(0) || _treasury == address(0)) revert StakingPoolManager_InvalidAddress();
        
        // Deploy the new pool proxy using ERC1967
        bytes memory initData = abi.encodeWithSelector(
            IDeadCoinStakingPool.initialize.selector,
            _deadCoinAddress,
            resurgenceTokenAddress,
            rewardDistributorAddress,
            address(this),
            _timelock,
            _treasury
        );

        ERC1967Proxy proxy = new ERC1967Proxy(stakingPoolImplementation, initData);
        address poolAddress = address(proxy);
        
        // The timelock will need to call grantRole on the pool directly
        emit RoleGrantRequested(poolAddress, address(this), IDeadCoinStakingPool(poolAddress).TIMELOCK_ROLE());
        
        deadCoinToPoolAddress[_deadCoinAddress] = poolAddress;
        supportedDeadCoins.push(_deadCoinAddress);
        emit StakingPoolAdded(_deadCoinAddress, poolAddress, _initialRewardRatePerSecond);

        // Authorize the pool in the reward distributor
        RewardDistributor(rewardDistributorAddress).authorizeStakingPool(poolAddress);
        
        // Set the initial reward rate on the pool
        if (_initialRewardRatePerSecond > 0) {
            IDeadCoinStakingPool(poolAddress).setRewardRate(_initialRewardRatePerSecond);
        }
        return poolAddress;
    }

    /// @notice Updates the reward rate for an existing pool
    /// @param _deadCoinAddress The dead coin address associated with the pool
    /// @param _newRatePerSecond New reward rate in wei
    function setRewardRate(address _deadCoinAddress, uint256 _newRatePerSecond) 
        public 
        onlyRole(TIMELOCK_ROLE) 
        whenNotPaused 
        nonReentrant
    {
        address poolAddress = deadCoinToPoolAddress[_deadCoinAddress];
        if (poolAddress == address(0)) revert StakingPoolManager_PoolNotFound();
        emit RewardRateUpdated(_deadCoinAddress, _newRatePerSecond);
        IDeadCoinStakingPool(poolAddress).setRewardRate(_newRatePerSecond);
    }

    /// @notice Pauses staking and reward accrual for a specific pool
    /// @param _deadCoinAddress The dead coin address associated with the pool
    function pauseStakingPool(address _deadCoinAddress) 
        public 
        onlyRole(TIMELOCK_ROLE) 
        whenNotPaused 
        nonReentrant
    {
        address poolAddress = deadCoinToPoolAddress[_deadCoinAddress];
        if (poolAddress == address(0)) revert StakingPoolManager_PoolNotFound();
        emit StakingPoolPaused(_deadCoinAddress, poolAddress);
        IDeadCoinStakingPool(poolAddress).pause();
    }

    /// @notice Unpauses a specific staking pool
    /// @param _deadCoinAddress The dead coin address associated with the pool
    function unpauseStakingPool(address _deadCoinAddress) 
        public 
        onlyRole(TIMELOCK_ROLE) 
        whenNotPaused 
        nonReentrant
    {
        address poolAddress = deadCoinToPoolAddress[_deadCoinAddress];
        if (poolAddress == address(0)) revert StakingPoolManager_PoolNotFound();
        emit StakingPoolUnpaused(_deadCoinAddress, poolAddress);
        IDeadCoinStakingPool(poolAddress).unpause();
    }

    /// @notice Removes a staking pool from the registry and stops its reward accrual
    /// @dev The pool contract stays alive and stays authorized in RewardDistributor, so
    ///      rewards earned before removal are still claimable and users can still withdraw
    ///      their principal. Its reward rate is set to 0, which ends accrual — without this
    ///      the pool would keep earning rewards that no one could ever claim once the
    ///      distributor was told to refuse it. Once the pool is empty, governance can sever
    ///      the authorization with deauthorizeRetiredPool(). New stakes into a removed pool
    ///      are accepted but earn nothing, because the rate is zero.
    ///      If the pool was deployed from an implementation that still gates setRewardRate on
    ///      pause, unpause it (unpauseStakingPool) before removing it.
    /// @param _deadCoinAddress The dead coin address associated with the pool
    function removeStakingPool(address _deadCoinAddress) 
        public 
        onlyRole(TIMELOCK_ROLE) 
        whenNotPaused 
        nonReentrant
    {
        address poolAddress = deadCoinToPoolAddress[_deadCoinAddress];
        if (poolAddress == address(0)) revert StakingPoolManager_PoolNotFound();

        // Apply local state updates first; external call occurs after these checks/effects.
        delete deadCoinToPoolAddress[_deadCoinAddress];

        // Swap-and-pop: find index, move last element in, then pop once outside the loop
        uint256 len = supportedDeadCoins.length;
        bool found = false;
        for (uint i = 0; i < len; i++) {
            if (supportedDeadCoins[i] == _deadCoinAddress) {
                supportedDeadCoins[i] = supportedDeadCoins[len - 1];
                found = true;
                break;
            }
        }
        if (found) supportedDeadCoins.pop();

        // Stop accrual before delisting. This also checkpoints rewards for everyone who has
        // already accrued, so they keep exactly what they earned.
        IDeadCoinStakingPool(poolAddress).setRewardRate(0);

        emit StakingPoolRemoved(_deadCoinAddress, poolAddress);
    }

    /// @notice Revokes a retired pool's minting authorization
    /// @dev Only call once every staker has withdrawn and every earned reward has been claimed.
    ///      Requires a zero reward rate, zero staked principal and zero outstanding gross
    ///      rewards, so a pool that still owes anyone can never lose its claim path. Confirm from the pool's claim events that
    ///      no unclaimed rewards remain before calling.
    /// @param _poolAddress The retired DeadCoinStakingPool proxy to deauthorize
    function deauthorizeRetiredPool(address _poolAddress)
        public
        onlyRole(TIMELOCK_ROLE)
        nonReentrant
    {
        if (_poolAddress == address(0)) revert StakingPoolManager_InvalidAddress();
        // Only a pool that points back at this manager may be deauthorized. The forward
        // deadCoinToPoolAddress mapping cannot be used because removeStakingPool clears it
        // before retirement. Without this check any address with a zero rate and zero stake
        // could be severed from the RewardDistributor.
        if (IDeadCoinStakingPool(_poolAddress).stakingPoolManager() != address(this)) {
            revert StakingPoolManager_PoolNotRegistered();
        }
        // The RESURGE pool stakes RESURGE itself and must keep its mint authorization: its
        // stakeFor() compound path mints through the distributor for every user.
        if (address(IDeadCoinStakingPool(_poolAddress).deadCoin()) == resurgenceTokenAddress) {
            revert StakingPoolManager_ResurgePoolNotRetirable();
        }
        if (
            IDeadCoinStakingPool(_poolAddress).rewardRatePerSecond() != 0 ||
            IDeadCoinStakingPool(_poolAddress).totalStakedSupply() != 0 ||
            IDeadCoinStakingPool(_poolAddress).outstandingRewards() != 0
        ) {
            revert StakingPoolManager_PoolNotRetired();
        }

        RewardDistributor(rewardDistributorAddress).unauthorizeStakingPool(_poolAddress);
        emit StakingPoolDeauthorized(_poolAddress);
    }

    /// @notice Batch-stakes dead coins across multiple pools in a single transaction
    /// @dev User must approve StakingPoolManager for each dead coin before calling. Limited to 50 pools per tx.
    /// @param _deadCoinAddresses Array of dead coin addresses to stake to
    /// @param _amounts Array of amounts to stake in each pool
    // slither-disable-next-line calls-loop
    function batchStake(address[] calldata _deadCoinAddresses, uint256[] calldata _amounts) external whenNotPaused nonReentrant {
        require(_deadCoinAddresses.length == _amounts.length, "Array length mismatch");
        require(_deadCoinAddresses.length <= 50, "Batch size too large");
        for (uint i = 0; i < _deadCoinAddresses.length; i++) {
            if (_amounts[i] > 0) {
                address poolAddress = deadCoinToPoolAddress[_deadCoinAddresses[i]];
                require(poolAddress != address(0), "Pool not found");
                // Pull tokens from user to this manager, approve pool, then call stakeFor
                IERC20 deadCoin = IERC20(_deadCoinAddresses[i]);
                deadCoin.safeTransferFrom(msg.sender, address(this), _amounts[i]);
                deadCoin.forceApprove(poolAddress, _amounts[i]);
                IDeadCoinStakingPool(poolAddress).stakeFor(msg.sender, _amounts[i]);
            }
        }
    }

    /// @notice Batch-claims rewards from multiple pools for the caller
    /// @param _deadCoinAddresses Array of dead coin addresses to claim rewards from
    // slither-disable-next-line calls-loop
    function batchClaimRewards(address[] calldata _deadCoinAddresses) external whenNotPaused nonReentrant {
        require(_deadCoinAddresses.length <= 50, "Batch size too large");
        for (uint i = 0; i < _deadCoinAddresses.length; i++) {
            address poolAddress = deadCoinToPoolAddress[_deadCoinAddresses[i]];
            if (poolAddress != address(0)) {
                IDeadCoinStakingPool(poolAddress).claimRewardsFor(msg.sender);
            }
        }
    }

    /// @notice Enables or disables dynamic reward rate calculation
    /// @param _enabled Whether dynamic rates should be active
    function setDynamicRateEnabled(bool _enabled) public onlyRole(TIMELOCK_ROLE) {
        dynamicRateEnabled = _enabled;
    }

    /// @notice Configures the dynamic reward rate parameters
    /// @param _baseRate Base reward rate per second (wei)
    /// @param _tvlDecayFactor Basis points of rate reduction per 1M TVL
    /// @param _minRate Minimum allowed reward rate
    /// @param _maxRate Maximum allowed reward rate
    function setDynamicRateParams(
        uint256 _baseRate,
        uint256 _tvlDecayFactor,
        uint256 _minRate,
        uint256 _maxRate
    ) public onlyRole(TIMELOCK_ROLE) {
        baseRewardRatePerSecond = _baseRate;
        tvlDecayFactor = _tvlDecayFactor;
        minRewardRatePerSecond = _minRate;
        maxRewardRatePerSecond = _maxRate;
    }

    /// @notice Calculates a dynamic reward rate for a pool based on its TVL
    /// @param _poolAddress The address of the staking pool
    /// @return The dynamically calculated reward rate
    function calculateDynamicRate(address _poolAddress) public view returns (uint256) {
        uint256 multiplier = RewardDistributor(rewardDistributorAddress).getEmissionMultiplier();
        uint256 currentRate = DeadCoinStakingPool(_poolAddress).rewardRatePerSecond();
        uint256 tvl = DeadCoinStakingPool(_poolAddress).totalStakedSupply();
        return _calculateDynamicRateFromInputs(currentRate, tvl, multiplier);
    }

    function _calculateDynamicRateFromInputs(
        uint256 currentRate,
        uint256 tvl,
        uint256 multiplier
    ) internal view returns (uint256) {
        if (!dynamicRateEnabled) {
            return currentRate;
        }
        // Reduction = baseRate * (tvl / 1e24) * decayFactor / 10000, computed with full precision.
        uint256 reduction = Math.mulDiv(
            Math.mulDiv(baseRewardRatePerSecond, tvl, 1e24),
            tvlDecayFactor,
            10000
        );
        
        uint256 dynamicRate = baseRewardRatePerSecond;
        if (reduction < dynamicRate) {
            dynamicRate = dynamicRate - reduction;
        } else {
            dynamicRate = minRewardRatePerSecond;
        }

        if (dynamicRate > maxRewardRatePerSecond) {
            dynamicRate = maxRewardRatePerSecond;
        }
        if (dynamicRate < minRewardRatePerSecond) {
            dynamicRate = minRewardRatePerSecond;
        }

        // Apply oracle-based emission multiplier from RewardDistributor
        dynamicRate = Math.mulDiv(dynamicRate, multiplier, 10000);

        return dynamicRate;
    }

    /// @notice Applies dynamic rate recalculation to a pool
    /// @param _deadCoinAddress The dead coin address of the pool
    function applyDynamicRate(address _deadCoinAddress) public onlyRole(TIMELOCK_ROLE) whenNotPaused nonReentrant {
        address poolAddress = deadCoinToPoolAddress[_deadCoinAddress];
        if (poolAddress == address(0)) revert StakingPoolManager_PoolNotFound();
        uint256 multiplier = RewardDistributor(rewardDistributorAddress).getEmissionMultiplier();
        uint256 currentRate = DeadCoinStakingPool(poolAddress).rewardRatePerSecond();
        uint256 tvl = DeadCoinStakingPool(poolAddress).totalStakedSupply();
        uint256 dynamicRate = _calculateDynamicRateFromInputs(currentRate, tvl, multiplier);
        emit RewardRateUpdated(_deadCoinAddress, dynamicRate);
        IDeadCoinStakingPool(poolAddress).setRewardRate(dynamicRate);
    }

    /// @notice Batch applies dynamic rates to all pools
    // slither-disable-next-line calls-loop
    function applyDynamicRateAll() public onlyRole(TIMELOCK_ROLE) whenNotPaused nonReentrant {
        uint256 limit = supportedDeadCoins.length > 50 ? 50 : supportedDeadCoins.length;
        uint256 multiplier = RewardDistributor(rewardDistributorAddress).getEmissionMultiplier();
        for (uint i = 0; i < limit; i++) {
            address poolAddress = deadCoinToPoolAddress[supportedDeadCoins[i]];
            if (poolAddress != address(0)) {
                uint256 currentRate = DeadCoinStakingPool(poolAddress).rewardRatePerSecond();
                uint256 tvl = DeadCoinStakingPool(poolAddress).totalStakedSupply();
                uint256 dynamicRate = _calculateDynamicRateFromInputs(currentRate, tvl, multiplier);
                emit RewardRateUpdated(supportedDeadCoins[i], dynamicRate);
                IDeadCoinStakingPool(poolAddress).setRewardRate(dynamicRate);
            }
        }
    }

    /// @notice Returns all supported dead coin addresses as an array
    /// @return Array of all registered dead coin addresses
    function getAllSupportedDeadCoins() public view returns (address[] memory) {
        return supportedDeadCoins;
    }

    /// @notice Pauses the entire manager
    function pause() public onlyRole(EMERGENCY_PAUSER) {
        _pause();
    }

    /// @notice Unpauses the manager
    function unpause() public onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @dev Internal function to authorize an upgrade
    /// @param newImplementation Address of the new implementation
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(TIMELOCK_ROLE) {}

    /**
     * @dev Gap for future storage variables.
     */
    uint256[50] private __gap;
}
