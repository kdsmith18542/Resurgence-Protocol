// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "./utils/ReentrancyGuardUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "./interfaces/IRewardDistributor.sol"; // canonical (single declaration; do NOT redeclare locally)

interface IResurgeStakingPoolTarget {
    function stakeFor(address user, uint256 amount) external;
}

interface ICrossChainSender {
    function sendRewardClaim(address user, uint256 amount) external returns (bytes32 messageId);
    function bridgeClaimRelay(address staker, uint256 amount) external;
}

// Custom errors for gas efficiency
error InvalidAmount();
error InvalidAddress();
error UnauthorizedCaller();
error InsufficientBalance();
error TransferFailed();
error RewardMintingFailed();
error BridgeNotConfigured();
error FeeOnTransferNotSupported();

/// @notice The requested reward rate exceeds MAX_REWARD_RATE.
error RewardRateTooHigh(uint256 rate, uint256 max);

/// @title DeadCoinStakingPool - Proof-of-Dormancy staking pool for individual dead coins
/// @notice Manages staking and reward distribution for a single "dead coin"
/// @dev Implements per-second reward calculation with reentrancy protection. UUPS Upgradeable.
contract DeadCoinStakingPool is
    Initializable,
    AccessControlUpgradeable,
    PausableUpgradeable,
    ReentrancyGuardUpgradeable,
    UUPSUpgradeable,
    IResurgeStakingPoolTarget
{
    using SafeERC20 for IERC20;

    /// @notice Role required for governance config changes and UUPS upgrades.
    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");
    /// @notice Role that can pause this pool in an emergency.
    bytes32 public constant EMERGENCY_PAUSER = keccak256("EMERGENCY_PAUSER");

    /// @notice The abandoned ERC-20 token accepted as stake ("dead coin").
    IERC20 public deadCoin;
    /// @notice RESURGE ERC-20 token; transferred when claimAndRestakeTo() is used.
    IERC20 public resurgenceToken;
    /// @notice RewardDistributor used to mint RESURGE rewards.
    address public rewardDistributor;
    /// @notice StakingPoolManager that deployed this pool (may call stakeFor/claimRewardsFor).
    address public stakingPoolManager;

    /// @notice RESURGE minted per second per staked token (global rate, wei/s total).
    uint256 public rewardRatePerSecond;
    /// @notice Block timestamp of the last reward accumulator update.
    uint256 public lastUpdateTime;
    /// @notice Accumulated RESURGE per staked dead coin (scaled by 1e18).
    uint256 public rewardPerTokenStored;

    /// @notice Dead coin balance staked by each user (base token decimals).
    mapping(address => uint256) public userStakedAmount;
    /// @notice Snapshot of rewardPerTokenStored at each user's last interaction.
    mapping(address => uint256) public userRewardPerTokenPaid;
    /// @notice Pending RESURGE rewards for each user (wei).
    mapping(address => uint256) public userRewards;

    /// @notice Total dead coins currently staked in this pool (base token decimals).
    uint256 public totalStakedSupply;

    /// @notice Protocol fee taken from rewards, in basis points (max 3000 = 30%).
    uint256 public protocolFeeBps;
    /// @notice Address that receives protocol fee mints (normally the TimelockController / DAO treasury).
    address public treasury;
    /// @notice CrossChainSender contract used for CCIP/relay bridge claims on spoke chains. Zero on hub.
    address public crossChainSender;

    /// @notice Emitted when dead coins are staked.
    event Staked(address indexed user, uint256 amount);
    /// @notice Emitted when dead coins are unstaked.
    event Unstaked(address indexed user, uint256 amount);
    /// @notice Emitted when RESURGE rewards are claimed.
    event RewardsClaimed(address indexed user, uint256 amount);
    /// @notice Emitted when the reward rate is changed.
    event RewardRateUpdated(uint256 newRatePerSecond);
    /// @notice Emitted when the protocol fee rate is changed.
    event ProtocolFeeUpdated(uint256 oldBps, uint256 newBps);
    /// @notice Emitted when the treasury address is changed.
    event TreasuryUpdated(address indexed newTreasury);
    /// @notice Emitted when a protocol fee is minted to the treasury.
    event ProtocolFeePaid(address indexed pool, address indexed treasury, uint256 amount);
    /// @notice Emitted when rewards are claimed via the cross-chain bridge path.
    event BridgeClaimed(address indexed user, uint256 amount, bytes32 messageId);
    /// @notice Emitted when the CrossChainSender address is changed.
    event CrossChainSenderUpdated(address indexed newSender);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initializes the staking pool
    /// @param _deadCoinAddress The address of the dead coin to be staked
    /// @param _resurgenceTokenAddress The protocol's native token
    /// @param _rewardDistributorAddress The central reward distributor
    /// @param _stakingPoolManagerAddress The manager that deployed this pool
    /// @param _timelock The governance timelock
    /// @param _treasury The protocol fee treasury
    function initialize(
        address _deadCoinAddress,
        address _resurgenceTokenAddress,
        address _rewardDistributorAddress,
        address _stakingPoolManagerAddress,
        address _timelock,
        address _treasury
    ) public initializer {
        if (_deadCoinAddress == address(0) || _resurgenceTokenAddress == address(0) || _rewardDistributorAddress == address(0) || _stakingPoolManagerAddress == address(0) || _timelock == address(0) || _treasury == address(0)) {
            revert InvalidAddress();
        }

        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();
        deadCoin = IERC20(_deadCoinAddress);
        resurgenceToken = IERC20(_resurgenceTokenAddress);
        rewardDistributor = _rewardDistributorAddress;
        stakingPoolManager = _stakingPoolManagerAddress;
        treasury = _treasury;
        protocolFeeBps = 1000;
        
        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);
        _grantRole(EMERGENCY_PAUSER, _timelock);

        _grantRole(TIMELOCK_ROLE, _stakingPoolManagerAddress);
        _grantRole(EMERGENCY_PAUSER, _stakingPoolManagerAddress);
        
        lastUpdateTime = block.timestamp;
    }

    /// @dev Updates reward variables for the pool and a specific account
    modifier updateReward(address _account) {
        rewardPerTokenStored = _rewardPerToken();
        lastUpdateTime = block.timestamp;
        if (_account != address(0)) {
            uint256 previous = userRewards[_account];
            uint256 current = earned(_account);
            // Track gross rewards as they are checkpointed so retirement can require that
            // every earned reward has been claimed before the pool loses its mint path.
            if (current > previous) totalAccrued += current - previous;
            userRewards[_account] = current;
            userRewardPerTokenPaid[_account] = rewardPerTokenStored;
        }
        _;
    }

    /// @dev Internal function to calculate current reward per token
    function _rewardPerToken() internal view returns (uint256) {
        if (totalStakedSupply == 0 || rewardRatePerSecond == 0) {
            return rewardPerTokenStored;
        }
        return rewardPerTokenStored + 
            ((block.timestamp - lastUpdateTime) * rewardRatePerSecond * 1e18) / totalStakedSupply;
    }

    /// @notice Returns the total rewards earned by an account
    /// @param _account The user address
    /// @return The amount of RESURGE rewards earned
    function earned(address _account) public view returns (uint256) {
        return userRewards[_account] + 
            (userStakedAmount[_account] * (_rewardPerToken() - userRewardPerTokenPaid[_account])) / 1e18;
    }

    /// @notice Gross rewards earned but not yet claimed since the accounting upgrade.
    /// @dev Pre-upgrade user balances are not in `totalAccrued`; their later claims make
    ///      `totalClaimed` exceed it, and the subtraction saturates at zero.
    /// @return Outstanding gross RESURGE rewards (wei).
    function outstandingRewards() public view returns (uint256) {
        return totalAccrued > totalClaimed ? totalAccrued - totalClaimed : 0;
    }

    /// @notice Stakes dead coins into the pool
    /// @param _amount Amount of dead coins to stake
    function stake(uint256 _amount) external whenNotPaused updateReward(msg.sender) nonReentrant {
        _stakeInternal(msg.sender, _amount);
    }
    
    /// @notice Stakes on behalf of another user (for batch operations via StakingPoolManager)
    /// @param _user The user to credit the stake to
    /// @param _amount Amount of dead coins to stake
    function stakeFor(address _user, uint256 _amount) external whenNotPaused updateReward(_user) nonReentrant {
        if (msg.sender != stakingPoolManager) revert UnauthorizedCaller();
        _stakeInternal(_user, _amount);
    }

    /// @dev Internal stake logic
    function _stakeInternal(address _staker, uint256 _amount) internal {
        if (_amount == 0) revert InvalidAmount();

        // Credit exactly what the pool received. Tokens that charge a call-side fee or
        // rebase during the transfer would otherwise inflate userStakedAmount and
        // totalStakedSupply past the pool's real balance, so they are refused here
        // (fail closed) instead of being silently debited from later withdrawers.
        uint256 balanceBefore = deadCoin.balanceOf(address(this));
        deadCoin.safeTransferFrom(msg.sender, address(this), _amount);
        uint256 balanceAfter = deadCoin.balanceOf(address(this));
        if (balanceAfter < balanceBefore || balanceAfter - balanceBefore != _amount) {
            revert FeeOnTransferNotSupported();
        }

        userStakedAmount[_staker] += _amount;
        totalStakedSupply += _amount;

        emit Staked(_staker, _amount);
    }

    /// @dev Local reward minting is only possible when this pool is recognized by a real hub distributor.
    ///      Spoke deployments use stub distributors, so fee minting must be skipped there.
    function _canMintLocalRewards() internal view returns (bool) {
        if (rewardDistributor == address(0) || rewardDistributor.code.length == 0) return false;
        try IRewardDistributor(rewardDistributor).authorizedStakingPools(address(this)) returns (bool authorized) {
            return authorized;
        } catch {
            return false;
        }
    }
    
    /// @notice Unstakes dead coins from the pool
    /// @dev Deliberately NOT gated by `whenNotPaused`: an emergency pause must never
    ///      trap user principal. Pausing blocks new stakes and reward mints, while
    ///      withdrawals stay available so the pause cannot be used to freeze funds.
    /// @param _amount Amount of dead coins to unstake
    function unstake(uint256 _amount) external updateReward(msg.sender) nonReentrant {
        if (_amount == 0) revert InvalidAmount();
        if (userStakedAmount[msg.sender] < _amount) revert InsufficientBalance();
        
        userStakedAmount[msg.sender] -= _amount;
        totalStakedSupply -= _amount;
        
        deadCoin.safeTransfer(msg.sender, _amount);
        
        emit Unstaked(msg.sender, _amount);
    }
    
    /// @notice Claims all accrued RESURGE rewards
    function claimRewards() public whenNotPaused updateReward(msg.sender) nonReentrant {
        uint256 rewards = userRewards[msg.sender];
        
        if (rewards > 0) {
            userRewards[msg.sender] = 0;
            totalClaimed += rewards;
            
            uint256 fee = 0;
            uint256 userAmount = rewards;
            if (protocolFeeBps > 0 && treasury != address(0)) {
                fee = (rewards * protocolFeeBps) / 10000;
                userAmount = rewards - fee;
            }

            bool success;
            if (fee > 0) {
                success = IRewardDistributor(rewardDistributor).mintAndDistribute(treasury, fee);
                if (!success) revert RewardMintingFailed();
                emit ProtocolFeePaid(address(this), treasury, fee);
            }

            success = IRewardDistributor(rewardDistributor).mintAndDistribute(msg.sender, userAmount);
            if (!success) revert RewardMintingFailed();
            
            emit RewardsClaimed(msg.sender, rewards);
        }
    }

    /// @notice Claims rewards on behalf of a user (for batch operations via StakingPoolManager)
    /// @param _user The user whose rewards to claim
    function claimRewardsFor(address _user) external whenNotPaused updateReward(_user) nonReentrant {
        if (msg.sender != stakingPoolManager) revert UnauthorizedCaller();
        uint256 rewards = userRewards[_user];
        
        if (rewards > 0) {
            userRewards[_user] = 0;
            totalClaimed += rewards;
            
            uint256 fee = 0;
            uint256 userAmount = rewards;
            if (protocolFeeBps > 0 && treasury != address(0)) {
                fee = (rewards * protocolFeeBps) / 10000;
                userAmount = rewards - fee;
            }

            bool success;
            if (fee > 0) {
                success = IRewardDistributor(rewardDistributor).mintAndDistribute(treasury, fee);
                if (!success) revert RewardMintingFailed();
                emit ProtocolFeePaid(address(this), treasury, fee);
            }

            // Mint to this pool, then transfer to user
            success = IRewardDistributor(rewardDistributor).mintAndDistribute(address(this), userAmount);
            if (!success) revert RewardMintingFailed();
            
            resurgenceToken.safeTransfer(_user, userAmount);
            
            emit RewardsClaimed(_user, rewards);
        }
    }

    /// @notice Claims rewards and auto-stakes them into an authorized RESURGE staking pool
    /// @param _resurgeStakingPool Address of the RESURGE staking pool — must be whitelisted in RewardDistributor
    function claimAndRestakeTo(address _resurgeStakingPool) public whenNotPaused updateReward(msg.sender) nonReentrant {
        // Only allow approved pools — prevents approval drain via malicious stakeFor() implementation
        if (!IRewardDistributor(rewardDistributor).authorizedStakingPools(_resurgeStakingPool))
            revert InvalidAmount();

        uint256 rewards = userRewards[msg.sender];
        if (rewards < 1) revert InvalidAmount();

        userRewards[msg.sender] = 0;
        totalClaimed += rewards;

        uint256 fee = 0;
        uint256 userAmount = rewards;
        if (protocolFeeBps > 0 && treasury != address(0)) {
            fee = (rewards * protocolFeeBps) / 10000;
            userAmount = rewards - fee;
        }

        bool success;
        if (fee > 0) {
            success = IRewardDistributor(rewardDistributor).mintAndDistribute(treasury, fee);
            if (!success) revert RewardMintingFailed();
            emit ProtocolFeePaid(address(this), treasury, fee);
        }

        success = IRewardDistributor(rewardDistributor).mintAndDistribute(address(this), userAmount);
        if (!success) revert RewardMintingFailed();

        emit RewardsClaimed(msg.sender, rewards);

        resurgenceToken.forceApprove(_resurgeStakingPool, userAmount);
        IResurgeStakingPoolTarget(_resurgeStakingPool).stakeFor(msg.sender, userAmount);
    }

    /// @notice Claims accrued rewards by bridging them to the hub chain via CCIP
    /// @dev Only valid on spoke chains where crossChainSender is configured.
    ///      Zeroes local debt and sends a CCIP message; RESURGE is minted on Arbitrum hub.
    function bridgeClaim() external whenNotPaused updateReward(msg.sender) nonReentrant {
        if (crossChainSender == address(0)) revert BridgeNotConfigured();

        uint256 rewards = userRewards[msg.sender];
        if (rewards < 1) revert InvalidAmount();

        userRewards[msg.sender] = 0;
        totalClaimed += rewards;

        uint256 fee = 0;
        uint256 bridgeAmount = rewards;
        if (protocolFeeBps > 0 && treasury != address(0) && _canMintLocalRewards()) {
            fee = (rewards * protocolFeeBps) / 10000;
            bridgeAmount = rewards - fee;
        }

        bool success;
        if (fee > 0) {
            success = IRewardDistributor(rewardDistributor).mintAndDistribute(treasury, fee);
            if (!success) revert RewardMintingFailed();
            emit ProtocolFeePaid(address(this), treasury, fee);
        }

        bytes32 messageId = ICrossChainSender(crossChainSender).sendRewardClaim(msg.sender, bridgeAmount);
        emit BridgeClaimed(msg.sender, bridgeAmount, messageId);
    }

    /// @notice Claims accrued rewards via the BaaLS relay path (no LINK required).
    ///         Emits BridgeClaimRequested on the CrossChainSender; BaaLS EVMSubmitter
    ///         watches that event and calls RewardDistributor.mintForRelay() on the hub
    ///         with the spoke chain's EVM chain ID.
    function bridgeClaimRelay() external whenNotPaused updateReward(msg.sender) nonReentrant {
        if (crossChainSender == address(0)) revert BridgeNotConfigured();

        uint256 rewards = userRewards[msg.sender];
        if (rewards < 1) revert InvalidAmount();

        userRewards[msg.sender] = 0;
        totalClaimed += rewards;

        uint256 bridgeAmount = rewards;
        // Protocol fee is minted locally only when this pool is authorized in a real distributor.
        // Spoke pools use stub distributors, so local minting is skipped to avoid claim reverts.
        if (protocolFeeBps > 0 && treasury != address(0) && _canMintLocalRewards()) {
            uint256 fee = (rewards * protocolFeeBps) / 10000;
            bridgeAmount = rewards - fee;
            bool feeOk = IRewardDistributor(rewardDistributor).mintAndDistribute(treasury, fee);
            if (!feeOk) revert RewardMintingFailed();
            emit ProtocolFeePaid(address(this), treasury, fee);
        }

        ICrossChainSender(crossChainSender).bridgeClaimRelay(msg.sender, bridgeAmount);
        emit BridgeClaimed(msg.sender, bridgeAmount, bytes32(0));
    }

    /// @notice Sets the CrossChainSender address for spoke-chain bridge claims
    /// @param _sender Address of the CrossChainSender on this spoke chain
    function setCrossChainSender(address _sender) external onlyRole(TIMELOCK_ROLE) {
        if (_sender == address(0)) {
            crossChainSender = address(0);
            emit CrossChainSenderUpdated(address(0));
            return;
        }
        crossChainSender = _sender;
        emit CrossChainSenderUpdated(_sender);
    }

    /// @notice Disables spoke-chain bridge claims for this pool
    function disableCrossChainSender() external onlyRole(TIMELOCK_ROLE) {
        crossChainSender = address(0);
        emit CrossChainSenderUpdated(address(0));
    }

    /// @notice Upper bound on the reward rate. The maximum RESURGE supply is 1e9 tokens (1e27 wei),
    ///         so no legitimate schedule pays out the entire supply in a single second. Bounding the
    ///         rate keeps `dt * rate * 1e18` in the accumulator far from overflow: because unstake()
    ///         runs updateReward, an overflowing rate would block withdrawals, not just rewards.
    uint256 public constant MAX_REWARD_RATE = 1e27;

    /// @notice Sets the reward rate per second
    /// @dev Not gated by `whenNotPaused`: rate changes are bookkeeping, and a paused pool must
    ///      still be able to have its rate zeroed when governance retires it.
    /// @param _newRatePerSecond New reward rate in wei
    function setRewardRate(uint256 _newRatePerSecond) external onlyRole(TIMELOCK_ROLE) updateReward(address(0)) {
        if (_newRatePerSecond > MAX_REWARD_RATE) revert RewardRateTooHigh(_newRatePerSecond, MAX_REWARD_RATE);
        rewardRatePerSecond = _newRatePerSecond;
        emit RewardRateUpdated(_newRatePerSecond);
    }

    /// @notice Pauses new stakes and reward mints for this pool
    /// @dev Withdrawals (`unstake`) remain available while paused. Reward accrual keeps
    ///      running so already-earned rewards are not lost; only minting is halted.
    function pause() external onlyRole(EMERGENCY_PAUSER) {
        _pause();
    }

    /// @notice Unpauses staking and reward accrual
    function unpause() external onlyRole(TIMELOCK_ROLE) {
        _unpause();
    }

    /// @notice Sets the protocol fee in basis points
    /// @param _newFeeBps New protocol fee (max 3000 bps)
    function setProtocolFee(uint256 _newFeeBps) external onlyRole(TIMELOCK_ROLE) {
        if (_newFeeBps > 3000) revert InvalidAmount();
        uint256 oldBps = protocolFeeBps;
        protocolFeeBps = _newFeeBps;
        emit ProtocolFeeUpdated(oldBps, _newFeeBps);
    }

    /// @notice Sets the treasury address
    /// @param _newTreasury New treasury address
    function setTreasury(address _newTreasury) external onlyRole(TIMELOCK_ROLE) {
        if (_newTreasury == address(0)) revert InvalidAmount();
        treasury = _newTreasury;
        emit TreasuryUpdated(_newTreasury);
    }

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(TIMELOCK_ROLE) {}

    /// @notice Gross RESURGE rewards checkpointed for all users since the accounting upgrade.
    uint256 public totalAccrued;
    /// @notice Gross RESURGE rewards claimed since the accounting upgrade.
    uint256 public totalClaimed;

    /**
     * @dev Gap for future storage variables.
     */
    uint256[45] private __gap;
}
