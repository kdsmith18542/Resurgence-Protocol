// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/math/Math.sol";
import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "../utils/ReentrancyGuardUpgradeable.sol";
import {IStakeHistory} from "./IExitDeskTypes.sol";

error FeeRewards_ZeroAddress();
error FeeRewards_AssetNotAccepted(address asset);
error FeeRewards_WrongEthValue();
error FeeRewards_PeriodNotOver();
error FeeRewards_PeriodNotFinalized(uint256 period);
error FeeRewards_PeriodExpired(uint256 period);
error FeeRewards_PeriodNotExpired(uint256 period);
error FeeRewards_AlreadyClaimed(uint256 period);
error FeeRewards_AlreadySwept(uint256 period);
error FeeRewards_BadConfig();
error FeeRewards_TooManyAssets();
error FeeRewards_EthTransferFailed();

/// @title FeeRewardDistributor - pays desk fees to RESURGE stakers in USDC or ETH
/// @notice Fees arrive during a period (default 7 days). When the period ends anyone can finalize it.
///         Each staker's share of that period's fees is
///             fees * min(stake at period start, stake at period end) / total stake at period start
///         read from the staking pool's checkpoints. Using the start-of-period snapshot means stake
///         added after fees came in earns nothing for that period, and taking the lower of the two
///         snapshots means stake that leaves during the period earns nothing either, so nobody can
///         stake for a moment to collect fees. Any share nobody can claim (stake that left, wallets
///         with no checkpoint, rounding dust) rolls into a later period once the claim window ends.
/// @dev No minting: pays only out of fees it received. Boosts from the staking pool are not used.
///      Snapshots are taken at block.number - 1, the same clock the staking pool's checkpoints use.
contract FeeRewardDistributor is
    Initializable,
    AccessControlUpgradeable,
    PausableUpgradeable,
    ReentrancyGuardUpgradeable,
    UUPSUpgradeable
{
    using SafeERC20 for IERC20;

    bytes32 public constant TIMELOCK_ROLE = keccak256("TIMELOCK_ROLE");
    bytes32 public constant EMERGENCY_PAUSER = keccak256("EMERGENCY_PAUSER");

    address public constant ETH = address(0);
    uint256 public constant MAX_ASSETS = 4;
    uint256 public constant MIN_PERIOD = 1 days;
    uint256 public constant MAX_PERIOD = 30 days;
    uint256 public constant MIN_CLAIM_WINDOW = 4;

    struct Period {
        uint64 startTime;
        uint64 startBlock;
        uint64 endBlock;
        bool finalized;
        bool swept;
    }

    IStakeHistory public stakeHistory;

    uint256 public periodLength;
    /// @notice Number of later periods during which a finalized period can still be claimed.
    uint256 public claimWindowPeriods;

    address[] private _assets;
    mapping(address => bool) public isRewardAsset;

    uint256 public currentPeriod;
    mapping(uint256 => Period) public periods;
    /// @notice period => asset => fees credited to that period.
    mapping(uint256 => mapping(address => uint256)) public periodFees;
    /// @notice period => asset => amount already claimed from that period.
    mapping(uint256 => mapping(address => uint256)) public periodClaimed;
    /// @notice period => staker => claimed.
    mapping(uint256 => mapping(address => bool)) public hasClaimed;

    event FeesDeposited(uint256 indexed period, address indexed asset, address indexed from, uint256 amount);
    event PeriodFinalized(uint256 indexed period, uint256 startBlock, uint256 endBlock, uint256 totalStakeAtStart);
    event RolledOver(uint256 indexed fromPeriod, uint256 indexed toPeriod, address indexed asset, uint256 amount);
    event Claimed(uint256 indexed period, address indexed staker, address indexed asset, uint256 amount);
    event RewardAssetAdded(address indexed asset);
    event ConfigUpdated(uint256 periodLength, uint256 claimWindowPeriods);

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    /// @param _timelock        Governance timelock (all admin roles).
    /// @param _emergencyPauser Fast-stop key (also held by the timelock).
    /// @param _stakeHistory    ResurgeStakingPool proxy.
    /// @param _rewardAssets    Assets paid out, e.g. [address(0) for ETH, USDC]. At most 4.
    function initialize(
        address _timelock,
        address _emergencyPauser,
        address _stakeHistory,
        address[] calldata _rewardAssets,
        uint256 _periodLength,
        uint256 _claimWindowPeriods
    ) external initializer {
        if (_timelock == address(0) || _emergencyPauser == address(0) || _stakeHistory == address(0)) {
            revert FeeRewards_ZeroAddress();
        }
        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();

        _grantRole(DEFAULT_ADMIN_ROLE, _timelock);
        _grantRole(TIMELOCK_ROLE, _timelock);
        _grantRole(EMERGENCY_PAUSER, _timelock);
        _grantRole(EMERGENCY_PAUSER, _emergencyPauser);

        stakeHistory = IStakeHistory(_stakeHistory);
        _setConfig(_periodLength, _claimWindowPeriods);
        for (uint256 i = 0; i < _rewardAssets.length; i++) {
            _addAsset(_rewardAssets[i]);
        }

        periods[0] = Period({
            startTime: uint64(block.timestamp),
            startBlock: uint64(block.number - 1),
            endBlock: 0,
            finalized: false,
            swept: false
        });
    }

    // ── Views ─────────────────────────────────────────────────────────────

    function rewardAssets() external view returns (address[] memory) {
        return _assets;
    }

    function isExpired(uint256 period) public view returns (bool) {
        return currentPeriod > period + claimWindowPeriods;
    }

    /// @notice Stake that counts for `staker` in `period`: the lower of its start and end snapshots.
    function eligibleStake(uint256 period, address staker) public view returns (uint256) {
        Period memory p = periods[period];
        if (!p.finalized) return 0;
        uint256 atStart = stakeHistory.getPastUserStake(staker, p.startBlock);
        uint256 atEnd = stakeHistory.getPastUserStake(staker, p.endBlock);
        return atStart < atEnd ? atStart : atEnd;
    }

    /// @notice What `staker` can claim from `period` in `asset` right now.
    function claimable(uint256 period, address staker, address asset) public view returns (uint256) {
        Period memory p = periods[period];
        if (!p.finalized || p.swept || isExpired(period) || hasClaimed[period][staker]) return 0;
        uint256 total = stakeHistory.getPastTotalStakedSupply(p.startBlock);
        if (total == 0) return 0;
        uint256 share = Math.mulDiv(periodFees[period][asset], eligibleStake(period, staker), total);
        uint256 left = periodFees[period][asset] - periodClaimed[period][asset];
        return share < left ? share : left;
    }

    // ── Fees in ───────────────────────────────────────────────────────────

    /// @notice Credits fees to the current period. Anyone may deposit (the ExitDesk does).
    /// @param asset address(0) for ETH (send it as msg.value), otherwise an accepted ERC-20.
    function depositFees(address asset, uint256 amount) external payable nonReentrant whenNotPaused {
        if (!isRewardAsset[asset]) revert FeeRewards_AssetNotAccepted(asset);
        uint256 received;
        if (asset == ETH) {
            if (msg.value != amount) revert FeeRewards_WrongEthValue();
            received = amount;
        } else {
            if (msg.value != 0) revert FeeRewards_WrongEthValue();
            uint256 before = IERC20(asset).balanceOf(address(this));
            IERC20(asset).safeTransferFrom(msg.sender, address(this), amount);
            received = IERC20(asset).balanceOf(address(this)) - before;
        }
        uint256 cur = currentPeriod;
        periodFees[cur][asset] += received;
        emit FeesDeposited(cur, asset, msg.sender, received);
    }

    // ── Periods ───────────────────────────────────────────────────────────

    /// @notice Closes the current period once it has run its length and opens the next one.
    function finalizePeriod() external nonReentrant whenNotPaused {
        uint256 cur = currentPeriod;
        Period storage p = periods[cur];
        if (block.timestamp < uint256(p.startTime) + periodLength) revert FeeRewards_PeriodNotOver();

        uint64 snapshot = uint64(block.number - 1);
        p.endBlock = snapshot;
        p.finalized = true;
        uint256 next = cur + 1;
        currentPeriod = next;
        periods[next] = Period({
            startTime: uint64(block.timestamp),
            startBlock: snapshot,
            endBlock: 0,
            finalized: false,
            swept: false
        });

        uint256 total = stakeHistory.getPastTotalStakedSupply(p.startBlock);
        emit PeriodFinalized(cur, p.startBlock, snapshot, total);

        // Nobody was staked at the start: nobody can claim, so roll the fees forward now.
        if (total == 0) {
            p.swept = true;
            _rollOver(cur, next);
        }
    }

    /// @notice Moves what was not claimed from an expired period into the current period.
    function sweepExpired(uint256 period) external nonReentrant {
        Period storage p = periods[period];
        if (!p.finalized) revert FeeRewards_PeriodNotFinalized(period);
        if (p.swept) revert FeeRewards_AlreadySwept(period);
        if (!isExpired(period)) revert FeeRewards_PeriodNotExpired(period);
        p.swept = true;
        _rollOver(period, currentPeriod);
    }

    function _rollOver(uint256 from, uint256 to) internal {
        for (uint256 a = 0; a < _assets.length; a++) {
            address asset = _assets[a];
            uint256 left = periodFees[from][asset] - periodClaimed[from][asset];
            if (left == 0) continue;
            // Count the moved amount as claimed so the old period can never pay it twice.
            periodClaimed[from][asset] += left;
            periodFees[to][asset] += left;
            emit RolledOver(from, to, asset, left);
        }
    }

    // ── Claims ────────────────────────────────────────────────────────────

    /// @notice Claims the caller's share of each listed period, in every reward asset.
    function claim(uint256[] calldata periodIds) external nonReentrant whenNotPaused {
        uint256 nAssets = _assets.length;
        uint256[] memory owed = new uint256[](nAssets);
        for (uint256 i = 0; i < periodIds.length; i++) {
            uint256 id = periodIds[i];
            Period memory p = periods[id];
            if (!p.finalized) revert FeeRewards_PeriodNotFinalized(id);
            if (p.swept || isExpired(id)) revert FeeRewards_PeriodExpired(id);
            if (hasClaimed[id][msg.sender]) revert FeeRewards_AlreadyClaimed(id);
            for (uint256 a = 0; a < nAssets; a++) {
                address asset = _assets[a];
                uint256 amount = claimable(id, msg.sender, asset);
                if (amount == 0) continue;
                periodClaimed[id][asset] += amount;
                owed[a] += amount;
                emit Claimed(id, msg.sender, asset, amount);
            }
            hasClaimed[id][msg.sender] = true;
        }
        for (uint256 a = 0; a < nAssets; a++) {
            if (owed[a] == 0) continue;
            address asset = _assets[a];
            if (asset == ETH) {
                (bool ok,) = payable(msg.sender).call{value: owed[a]}("");
                if (!ok) revert FeeRewards_EthTransferFailed();
            } else {
                IERC20(asset).safeTransfer(msg.sender, owed[a]);
            }
        }
    }

    // ── Governance ────────────────────────────────────────────────────────

    /// @notice Changes the period length (the open period ends by the new length) and the claim window.
    function setConfig(uint256 _periodLength, uint256 _claimWindowPeriods) external onlyRole(TIMELOCK_ROLE) {
        _setConfig(_periodLength, _claimWindowPeriods);
    }

    function addRewardAsset(address asset) external onlyRole(TIMELOCK_ROLE) {
        _addAsset(asset);
    }

    function pause() external onlyRole(EMERGENCY_PAUSER) {
        _pause();
    }

    function unpause() external onlyRole(TIMELOCK_ROLE) {
        _unpause();
    }

    function _setConfig(uint256 _periodLength, uint256 _claimWindowPeriods) internal {
        if (_periodLength < MIN_PERIOD || _periodLength > MAX_PERIOD || _claimWindowPeriods < MIN_CLAIM_WINDOW) {
            revert FeeRewards_BadConfig();
        }
        periodLength = _periodLength;
        claimWindowPeriods = _claimWindowPeriods;
        emit ConfigUpdated(_periodLength, _claimWindowPeriods);
    }

    function _addAsset(address asset) internal {
        if (isRewardAsset[asset]) return;
        if (_assets.length >= MAX_ASSETS) revert FeeRewards_TooManyAssets();
        isRewardAsset[asset] = true;
        _assets.push(asset);
        emit RewardAssetAdded(asset);
    }

    /// @inheritdoc UUPSUpgradeable
    function _authorizeUpgrade(address) internal override onlyRole(TIMELOCK_ROLE) {}

    uint256[39] private __gap;
}
