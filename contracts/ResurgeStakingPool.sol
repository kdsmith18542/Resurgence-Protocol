// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "./utils/ReentrancyGuardUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts/utils/structs/Checkpoints.sol";
import "./ResurgeToken.sol";
import "./RewardDistributor.sol";
import {IResurgeStakingPool} from "./ResurgenceGovernance.sol";

error ResurgeStaking_InvalidAmount();
error ResurgeStaking_InsufficientBalance();
error ResurgeStaking_TransferFailed();
error ResurgeStaking_RewardMintingFailed();
error ResurgeStaking_LockPeriodActive();
error ResurgeStaking_NotAuthorized();

/// @notice The requested reward rate exceeds MAX_REWARD_RATE.
error ResurgeStaking_RewardRateTooHigh(uint256 rate, uint256 max);
error ResurgeStaking_CheckpointWriteFailed();

interface IVotes {
    function delegate(address delegatee) external;
    function getVotes(address account) external view returns (uint256);
}

/// @title ResurgeStakingPool - Native RESURGE token staking with boosted rewards and voting power
/// @notice Allows RESURGE holders to stake tokens for boosted yield. Staked votes tracked via
///         per-delegatee checkpoints so governors can aggregate liquid + staked vote weight.
/// @dev UUPS Upgradeable. New state variables must consume __gap slots to preserve proxy layout.
contract ResurgeStakingPool is
    Initializable,
    AccessControlUpgradeable,
    PausableUpgradeable,
    ReentrancyGuardUpgradeable,
    UUPSUpgradeable,
    IResurgeStakingPool
{
    using Checkpoints for Checkpoints.Trace208;

    /// @notice Role required for governance config changes and UUPS upgrades.
    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");
    /// @notice Role that can pause the pool in an emergency.
    bytes32 public constant EMERGENCY_PAUSER = keccak256("EMERGENCY_PAUSER");
    /// @notice Role that can update the per-second reward rate.
    bytes32 public constant RATE_SETTER_ROLE = keccak256("RATE_SETTER_ROLE");

    /// @notice The RESURGE ERC-20 token staked in this pool.
    ResurgeToken public resurgeToken;
    /// @notice Address of the RewardDistributor used to mint RESURGE rewards.
    address public rewardDistributor;

    /// @notice RESURGE minted per second across all stakers (wei per second).
    uint256 public rewardRatePerSecond;
    /// @notice Block timestamp of the last global reward accumulator update.
    uint256 public lastUpdateTime;
    /// @notice Accumulated RESURGE per staked token (scaled by 1e18).
    uint256 public rewardPerTokenStored;

    /// @notice Amount of RESURGE staked by each user (wei).
    mapping(address => uint256) public userStakedAmount;
    /// @notice Snapshot of rewardPerTokenStored at each user's last interaction.
    mapping(address => uint256) public userRewardPerTokenPaid;
    /// @notice Pending (raw, unboosted) rewards for each user (wei).
    mapping(address => uint256) public userRewards;
    /// @notice Block timestamp when a user's current position was opened (used for lock period).
    mapping(address => uint256) public userStakedAt;
    /// @notice Current staked-vote delegatee for each user. Defaults to self if unset.
    mapping(address => address) public userDelegation;

    /// @notice Total RESURGE currently staked in this pool (wei).
    uint256 public totalStakedSupply;
    /// @notice Minimum stake duration before unstaking without penalty (seconds).
    uint256 public minStakeDuration;
    /// @notice Early-unstake penalty in basis points (e.g. 500 = 5%).
    uint256 public earlyUnstakePenaltyBps;

    /// @notice Default reward boost multiplier in basis points (10000 = 1.00x).
    /// @dev Boosts affect reward minting only — staked vote weight is never boosted.
    uint256 public baseBoostBps;
    /// @notice Per-user reward boost override in basis points. 0 means use baseBoostBps.
    mapping(address => uint256) public userBoostBps;

    /// @notice Per-delegatee staked-vote checkpoints for historical governor queries.
    /// @dev Consumes 3 slots from __gap (was 44, now 41).
    mapping(address => Checkpoints.Trace208) private _stakedVoteCheckpoints;
    /// @notice Total-staked checkpoints for quorum calculations at past block numbers.
    Checkpoints.Trace208 private _totalStakedCheckpoints;
    /// @notice Hard cap on per-user boost multiplier (basis points).
    uint256 public maxBoostBps;
    /// @notice Rewards settled at the boost in effect when a user's boost last changed.
    /// @dev Boost changes settle accrued raw rewards at the old multiplier into this balance,
    ///      so a later boost change can never retroactively reprice rewards already earned.
    mapping(address => uint256) public userSettledRewards;

    /// @notice Emitted when a user stakes RESURGE.
    event Staked(address indexed user, uint256 amount, address delegation);
    /// @notice Emitted when a user unstakes RESURGE; penalty is the amount burned for early exit.
    event Unstaked(address indexed user, uint256 amount, uint256 penalty);
    /// @notice Emitted when a user claims accrued rewards.
    event RewardsClaimed(address indexed user, uint256 amount);
    /// @notice Emitted when the global reward rate is changed.
    event RewardRateUpdated(uint256 newRatePerSecond);
    /// @notice Emitted when a per-user boost multiplier is set by governance.
    event BoostUpdated(address indexed user, uint256 newBoostBps);
    /// @notice Emitted when the maximum boost cap is updated.
    event MaxBoostUpdated(uint256 newMaxBoostBps);
    /// @notice Emitted when a user changes their staked-vote delegation.
    event DelegationUpdated(address indexed user, address indexed delegatee);
    /// @notice Emitted when the minimum stake duration is updated.
    event MinStakeDurationUpdated(uint256 newDuration);
    /// @notice Emitted when the early-unstake penalty is updated.
    event EarlyUnstakePenaltyUpdated(uint256 newPenaltyBps);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @notice Initializes the proxy. Called once immediately after deployment.
    /// @param _resurgeToken       Address of the ResurgeToken ERC-20 contract.
    /// @param _rewardDistributor  Address of the RewardDistributor for minting rewards.
    /// @param _timelock           TimelockController address that will govern this pool.
    /// @param _initialRewardRate  Initial RESURGE reward per second across all stakers (wei/s).
    function initialize(
        address _resurgeToken,
        address _rewardDistributor,
        address _timelock,
        uint256 _initialRewardRate
    ) public initializer {
        require(_resurgeToken != address(0), "Invalid token");
        require(_rewardDistributor != address(0), "Invalid distributor");
        require(_timelock != address(0), "Invalid timelock");

        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();
        resurgeToken = ResurgeToken(_resurgeToken);
        rewardDistributor = _rewardDistributor;
        if (_initialRewardRate > MAX_REWARD_RATE) revert ResurgeStaking_RewardRateTooHigh(_initialRewardRate, MAX_REWARD_RATE);
        rewardRatePerSecond = _initialRewardRate;
        emit RewardRateUpdated(_initialRewardRate);
        lastUpdateTime = block.timestamp;
        minStakeDuration = 7 days;
        earlyUnstakePenaltyBps = 500; // 5%
        baseBoostBps = 10000; // 1x
        maxBoostBps = 30000;  // 3x hard cap

        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);
        _grantRole(EMERGENCY_PAUSER, _timelock);
        _grantRole(RATE_SETTER_ROLE, _timelock);

        // Grant temporary roles to deployer for setup
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(TIMELOCK_ROLE, msg.sender);
    }

    modifier updateReward(address _account) {
        rewardPerTokenStored = _rewardPerToken();
        lastUpdateTime = block.timestamp;
        if (_account != address(0)) {
            // Store raw (unboosted) rewards — boost is applied at claim time only.
            // Storing boosted values here would cause exponential re-boosting on each interaction.
            userRewards[_account] = _earnedRaw(_account);
            userRewardPerTokenPaid[_account] = rewardPerTokenStored;
        }
        _;
    }

    function _rewardPerToken() internal view returns (uint256) {
        if (totalStakedSupply == 0 || rewardRatePerSecond == 0) {
            return rewardPerTokenStored;
        }
        return rewardPerTokenStored +
            ((block.timestamp - lastUpdateTime) * rewardRatePerSecond * 1e18) / totalStakedSupply;
    }

    /// @dev Raw accrued rewards with no boost applied. Used internally to checkpoint state.
    function _earnedRaw(address _account) internal view returns (uint256) {
        return userRewards[_account] +
            (userStakedAmount[_account] * (_rewardPerToken() - userRewardPerTokenPaid[_account])) / 1e18;
    }

    /// @notice Boosted rewards for a user — for display purposes.
    /// @dev Includes rewards already settled at a previous boost, so a boost change does not
    ///      reprice them.
    function earned(address _account) public view returns (uint256) {
        uint256 boost = userBoostBps[_account] > 0 ? userBoostBps[_account] : baseBoostBps;
        return userSettledRewards[_account] + (_earnedRaw(_account) * boost) / 10000;
    }

    /// @notice Stakes RESURGE tokens into the pool
    /// @param _amount Amount of RESURGE to stake
    /// @param _delegatee Voting power delegate (address(0) = self-delegate or keep existing)
    function stake(uint256 _amount, address _delegatee) external whenNotPaused updateReward(msg.sender) nonReentrant {
        _stakeInternal(msg.sender, _amount, _delegatee);
    }

    /// @notice Stakes on behalf of another user (for compounding from other pools)
    function stakeFor(address _user, uint256 _amount) external whenNotPaused updateReward(_user) nonReentrant {
        if (!RewardDistributor(rewardDistributor).authorizedStakingPools(msg.sender)) revert ResurgeStaking_NotAuthorized();
        _stakeInternal(_user, _amount, address(0));
    }

    function _stakeInternal(address _user, uint256 _amount, address _delegatee) internal {
        if (_amount == 0) revert ResurgeStaking_InvalidAmount();

        uint256 previousStake = userStakedAmount[_user];
        bool isFresh = previousStake == 0;
        userStakedAmount[_user] = previousStake + _amount;
        totalStakedSupply += _amount;

        // Blend the lock start on a top-up exactly like compounding: the new tokens start
        // their own lock, while the existing principal keeps its age. A large top-up can no
        // longer inherit an almost-expired lock and exit immediately without a penalty.
        if (isFresh || userStakedAt[_user] == 0) {
            userStakedAt[_user] = block.timestamp;
        } else {
            userStakedAt[_user] =
                (userStakedAt[_user] * previousStake + block.timestamp * _amount) /
                (previousStake + _amount);
        }

        // Resolve the final delegatee: explicit arg > existing > self.
        address finalDelegatee = _delegatee != address(0)
            ? _delegatee
            : (userDelegation[_user] != address(0) ? userDelegation[_user] : _user);

        address prevDelegatee = userDelegation[_user] != address(0) ? userDelegation[_user] : _user;

        if (prevDelegatee != finalDelegatee) {
            // Changing delegation: move existing vote weight to the new delegatee first.
                uint208 existingWeight = uint208(userStakedAmount[_user] - _amount);
                if (existingWeight > 0) {
                    _pushTraceCheckpoint(
                        _stakedVoteCheckpoints[prevDelegatee],
                        _stakedVoteCheckpoints[prevDelegatee].latest() - existingWeight
                    );
                    _pushTraceCheckpoint(
                        _stakedVoteCheckpoints[finalDelegatee],
                        _stakedVoteCheckpoints[finalDelegatee].latest() + existingWeight
                    );
                }
            userDelegation[_user] = finalDelegatee;
            emit DelegationUpdated(_user, finalDelegatee);
        } else if (userDelegation[_user] == address(0)) {
            // First stake with no explicit delegatee: initialize default self-delegation.
            userDelegation[_user] = _user;
        }

        // Add new votes to the final delegatee (same-block push replaces prior push correctly).
        _pushTraceCheckpoint(
            _stakedVoteCheckpoints[finalDelegatee],
            _stakedVoteCheckpoints[finalDelegatee].latest() + uint208(_amount)
        );
        _pushTotalStakedCheckpoint(uint208(totalStakedSupply));

        if (!resurgeToken.transferFrom(msg.sender, address(this), _amount))
            revert ResurgeStaking_TransferFailed();

        emit Staked(_user, _amount, _delegatee);
    }

    /// @notice Withdraws staked RESURGE. Subject to early-unstake penalty before minStakeDuration.
    /// @dev Deliberately NOT gated by `whenNotPaused`: a pause must not trap user principal.
    ///      New stakes and reward mints stay blocked while paused; withdrawals remain open.
    function unstake(uint256 _amount) external updateReward(msg.sender) nonReentrant {
        if (_amount == 0) revert ResurgeStaking_InvalidAmount();
        if (userStakedAmount[msg.sender] < _amount) revert ResurgeStaking_InsufficientBalance();

        uint256 penalty = 0;
        if (block.timestamp < userStakedAt[msg.sender] + minStakeDuration) {
            penalty = (_amount * earlyUnstakePenaltyBps) / 10000;
        }

        userStakedAmount[msg.sender] -= _amount;
        totalStakedSupply -= _amount;

        // Closing the position releases the lock so a later fresh stake starts cleanly.
        if (userStakedAmount[msg.sender] == 0) {
            userStakedAt[msg.sender] = 0;
        }

        // Remove vote weight from current delegatee.
        address delegatee = userDelegation[msg.sender];
        if (delegatee == address(0)) delegatee = msg.sender;
        _pushTraceCheckpoint(
            _stakedVoteCheckpoints[delegatee],
            _stakedVoteCheckpoints[delegatee].latest() - uint208(_amount)
        );
        _pushTotalStakedCheckpoint(uint208(totalStakedSupply));

        uint256 returnAmount = _amount - penalty;
        if (!resurgeToken.transfer(msg.sender, returnAmount))
            revert ResurgeStaking_TransferFailed();

        if (penalty > 0) {
            resurgeToken.burn(penalty);
        }

        emit Unstaked(msg.sender, _amount, penalty);
    }

    /// @notice Claims all accrued boosted RESURGE rewards to the caller's wallet.
    function claimRewards() public whenNotPaused updateReward(msg.sender) nonReentrant {
        uint256 boost = userBoostBps[msg.sender] > 0 ? userBoostBps[msg.sender] : baseBoostBps;
        uint256 rewards = userSettledRewards[msg.sender] + (userRewards[msg.sender] * boost) / 10000;
        if (rewards > 0) {
            userSettledRewards[msg.sender] = 0;
            userRewards[msg.sender] = 0;
            bool success = RewardDistributor(rewardDistributor).mintAndDistribute(msg.sender, rewards);
            if (!success) revert ResurgeStaking_RewardMintingFailed();
            emit RewardsClaimed(msg.sender, rewards);
        }
    }

    /// @notice Claims accrued rewards and immediately re-stakes them.
    /// @dev Rewards are minted directly to this contract then credited to the user's staked balance.
    ///      Only the compounded amount starts a fresh lock: the stored lock timestamp is moved to
    ///      the stake-weighted average of the old position and `block.timestamp`, so compounding a
    ///      small reward can no longer re-lock a large existing position for a full minStakeDuration.
    function claimAndRestake() external whenNotPaused updateReward(msg.sender) nonReentrant {
        uint256 boost = userBoostBps[msg.sender] > 0 ? userBoostBps[msg.sender] : baseBoostBps;
        uint256 rewards = userSettledRewards[msg.sender] + (userRewards[msg.sender] * boost) / 10000;
        if (rewards > 0) {
            userSettledRewards[msg.sender] = 0;
            userRewards[msg.sender] = 0;

            uint256 previousStake = userStakedAmount[msg.sender];
            uint256 previousLock = userStakedAt[msg.sender];
            userStakedAmount[msg.sender] += rewards;
            totalStakedSupply += rewards;

            // A position with no recorded lock start (should not happen for positions opened
            // by this implementation) takes the conservative branch and locks from now.
            if (previousStake == 0 || previousLock == 0) {
                userStakedAt[msg.sender] = block.timestamp;
            } else {
                userStakedAt[msg.sender] =
                    (previousLock * previousStake + block.timestamp * rewards) /
                    (previousStake + rewards);
            }

            address delegatee = userDelegation[msg.sender];
            if (delegatee == address(0)) delegatee = msg.sender;
            _pushTraceCheckpoint(
                _stakedVoteCheckpoints[delegatee],
                _stakedVoteCheckpoints[delegatee].latest() + uint208(rewards)
            );
            _pushTotalStakedCheckpoint(uint208(totalStakedSupply));

            bool success = RewardDistributor(rewardDistributor).mintAndDistribute(address(this), rewards);
            if (!success) revert ResurgeStaking_RewardMintingFailed();

            emit RewardsClaimed(msg.sender, rewards);
            emit Staked(msg.sender, rewards, address(0));
        }
    }

    /// @notice Changes the staked-vote delegation target for the caller.
    /// @param delegatee Address to delegate to. address(0) reverts to self-delegation.
    function delegateStakedVotes(address delegatee) external {
        _delegateStaked(msg.sender, delegatee == address(0) ? msg.sender : delegatee);
    }

    /// @notice Alias for delegateStakedVotes. Kept for compatibility.
    /// @param _delegatee Address to delegate to. address(0) = self-delegation.
    function setDelegate(address _delegatee) external {
        _delegateStaked(msg.sender, _delegatee == address(0) ? msg.sender : _delegatee);
    }

    function _delegateStaked(address account, address delegatee) internal {
        address from = userDelegation[account] != address(0) ? userDelegation[account] : account;
        if (from == delegatee) return;

        userDelegation[account] = delegatee;
        uint208 weight = uint208(userStakedAmount[account]);
        if (weight > 0) {
            _pushTraceCheckpoint(
                _stakedVoteCheckpoints[from],
                _stakedVoteCheckpoints[from].latest() - weight
            );
            _pushTraceCheckpoint(
                _stakedVoteCheckpoints[delegatee],
                _stakedVoteCheckpoints[delegatee].latest() + weight
            );
        }
        emit DelegationUpdated(account, delegatee);
    }

    function _pushTraceCheckpoint(Checkpoints.Trace208 storage trace, uint208 value) internal {
        (uint208 previousValue, uint208 checkpointValue) = trace.push(uint48(block.number), value);
        if (checkpointValue != value) {
            revert ResurgeStaking_CheckpointWriteFailed();
        }
        if (previousValue > checkpointValue || previousValue < checkpointValue) return;
    }

    function _pushTotalStakedCheckpoint(uint208 value) internal {
        (uint208 previousValue, uint208 checkpointValue) = _totalStakedCheckpoints.push(uint48(block.number), value);
        if (checkpointValue != value) {
            revert ResurgeStaking_CheckpointWriteFailed();
        }
        if (previousValue > checkpointValue || previousValue < checkpointValue) return;
    }

    /// @notice Current staked voting power held by an account (as delegatee).
    function getStakedVotes(address account) public view returns (uint256) {
        return _stakedVoteCheckpoints[account].latest();
    }

    /// @notice Historical staked voting power of an account at a past block number.
    function getPastStakedVotes(address account, uint256 blockNumber) public view returns (uint256) {
        return _stakedVoteCheckpoints[account].upperLookupRecent(uint48(blockNumber));
    }

    /// @notice Total staked supply at a past block number (for quorum calculations).
    function getPastTotalStakedSupply(uint256 blockNumber) public view returns (uint256) {
        return _totalStakedCheckpoints.upperLookupRecent(uint48(blockNumber));
    }

    /// @notice Upper bound on the reward rate. The maximum RESURGE supply is 1e9 tokens (1e27 wei),
    ///         so no legitimate schedule pays out the entire supply in a single second. Bounding the
    ///         rate keeps `dt * rate * 1e18` in the accumulator far from overflow: because unstake()
    ///         runs updateReward, an overflowing rate would block withdrawals, not just rewards.
    uint256 public constant MAX_REWARD_RATE = 1e27;

    /// @notice Updates the global reward emission rate.
    /// @dev Not gated by `whenNotPaused`, matching DeadCoinStakingPool: a paused pool must still be
    ///      able to have its rate zeroed so it can be retired through StakingPoolManager.
    /// @param _newRatePerSecond New RESURGE emission per second across all stakers (wei/s).
    function setRewardRate(uint256 _newRatePerSecond) external onlyRole(RATE_SETTER_ROLE) updateReward(address(0)) {
        if (_newRatePerSecond > MAX_REWARD_RATE) revert ResurgeStaking_RewardRateTooHigh(_newRatePerSecond, MAX_REWARD_RATE);
        rewardRatePerSecond = _newRatePerSecond;
        emit RewardRateUpdated(_newRatePerSecond);
    }

    /// @notice Sets a custom reward boost multiplier for a specific user.
    /// @dev Settles already-accrued raw rewards at the old multiplier first, so the new boost
    ///      applies to future accrual only and cannot retroactively reprice past rewards.
    /// @param _user     User to boost.
    /// @param _boostBps Boost in basis points (10000 = 1.00x, must be ≥ 10000 and ≤ maxBoostBps).
    function setUserBoost(address _user, uint256 _boostBps) external onlyRole(TIMELOCK_ROLE) updateReward(_user) {
        require(_boostBps >= 10000, "Boost must be >= 1x");
        require(_boostBps <= maxBoostBps, "Boost exceeds maximum");

        uint256 oldBoost = userBoostBps[_user] > 0 ? userBoostBps[_user] : baseBoostBps;
        uint256 raw = userRewards[_user];
        if (raw > 0) {
            userSettledRewards[_user] += (raw * oldBoost) / 10000;
            userRewards[_user] = 0;
        }

        userBoostBps[_user] = _boostBps;
        emit BoostUpdated(_user, _boostBps);
    }

    /// @notice Absolute ceiling on per-user boost, well above the 3x design cap documented in
    ///         docs/economics.md, so governance can still tune it but cannot raise the multiplier
    ///         to a value that overflows the reward maths. Boost multiplies accrued rewards and
    ///         updateReward runs on unstake, so an absurd multiplier would block withdrawals.
    uint256 public constant MAX_BOOST_BPS_CEILING = 100000; // 10x

    /// @notice Updates the hard cap on per-user boost multipliers.
    /// @param _maxBoostBps New cap in basis points (at least 10000 and at most MAX_BOOST_BPS_CEILING).
    function setMaxBoost(uint256 _maxBoostBps) external onlyRole(TIMELOCK_ROLE) {
        require(_maxBoostBps >= 10000, "Max boost must be >= 1x");
        require(_maxBoostBps <= MAX_BOOST_BPS_CEILING, "Max boost exceeds ceiling");
        maxBoostBps = _maxBoostBps;
        emit MaxBoostUpdated(_maxBoostBps);
    }

    /// @notice Longest lock the pool accepts. Keeps `userStakedAt + minStakeDuration` from
    ///         overflowing, which would panic every `unstake` and trap principal permanently.
    uint256 public constant MAX_MIN_STAKE_DURATION = 365 days;

    /// @notice Updates the minimum stake duration before penalty-free unstaking.
    /// @param _duration New minimum duration in seconds (at most 365 days).
    function setMinStakeDuration(uint256 _duration) external onlyRole(TIMELOCK_ROLE) {
        require(_duration <= MAX_MIN_STAKE_DURATION, "Duration exceeds maximum");
        minStakeDuration = _duration;
        emit MinStakeDurationUpdated(_duration);
    }

    /// @notice Updates the early-unstake penalty rate. Hard cap of 25%.
    /// @param _penaltyBps New penalty in basis points (max 2500).
    function setEarlyUnstakePenalty(uint256 _penaltyBps) external onlyRole(TIMELOCK_ROLE) {
        require(_penaltyBps <= 2500, "Max 25% penalty");
        earlyUnstakePenaltyBps = _penaltyBps;
        emit EarlyUnstakePenaltyUpdated(_penaltyBps);
    }

    /// @notice Pauses all staking, unstaking, and reward operations. Emergency use only.
    function pause() external onlyRole(EMERGENCY_PAUSER) { _pause(); }

    /// @notice Unpauses the pool.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) { _unpause(); }

    /// @notice Returns the raw staked balance of a user (without boost).
    /// @param _account User address.
    /// @return Staked RESURGE balance in wei.
    function getVotingPower(address _account) public view returns (uint256) {
        return userStakedAmount[_account];
    }

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(TIMELOCK_ROLE) {}

    uint256[40] private __gap;
}
