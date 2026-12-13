import {
  Staked as StakedEvent,
  Unstaked as UnstakedEvent,
  RewardsClaimed as RewardsClaimedEvent
} from '../../generated/ResurgeStakingPool/ResurgeStakingPool'
import {
  User,
  StakingPool,
  StakingPosition,
  StakingEvent,
  RewardClaimEvent,
  ProtocolMetrics,
  ResurgeToken as ResurgeTokenEntity,
} from '../../generated/schema'
import { Address, BigInt, Bytes, log } from '@graphprotocol/graph-ts'
import { ZERO_BI, ONE_BI, getEventId, getPositionId } from '../utils'

const RESURGE_TOKEN_ID = 'resurge-token'
const PROTOCOL_METRICS_ID = 'protocol-metrics'

function getOrCreateUser(address: Address): User {
  let id = Bytes.fromHexString(address.toHexString())
  let user = User.load(id)
  if (user == null) {
    user = new User(id)
    user.stakedBalance = ZERO_BI
    user.totalResurgeEarned = ZERO_BI
    user.rewardsClaimed = ZERO_BI
    user.totalStakingTransactions = ZERO_BI
    user.save()
  }
  return user
}

function getOrCreatePosition(
  userAddress: Address,
  poolAddress: Address
): StakingPosition {
  let user = getOrCreateUser(userAddress)
  let userId = Bytes.fromHexString(userAddress.toHexString())
  let poolId = Bytes.fromHexString(poolAddress.toHexString())
  let positionId = getPositionId(userId, poolId)

  let position = StakingPosition.load(positionId)
  if (position == null) {
    position = new StakingPosition(positionId)
    position.user = userId
    position.pool = poolId
    position.stakedAmount = ZERO_BI
    position.unclaimedRewards = ZERO_BI
    position.rewardPerTokenPaid = ZERO_BI
    position.lastStakedAt = ZERO_BI
    position.lastUnstakedAt = null
    position.lastClaimedAt = null
  }
  return position
}

function updateMetricsStakers(delta: BigInt, timestamp: BigInt): void {
  let metrics = ProtocolMetrics.load(PROTOCOL_METRICS_ID)
  if (metrics == null) return
  if (delta.gt(ZERO_BI)) {
    metrics.totalStakers = metrics.totalStakers.plus(delta)
  } else if (metrics.totalStakers.ge(delta.neg())) {
    metrics.totalStakers = metrics.totalStakers.minus(delta.neg())
  }
  metrics.updatedAt = timestamp
  metrics.save()
}

function updateMetricsTVL(delta: BigInt, timestamp: BigInt): void {
  let metrics = ProtocolMetrics.load(PROTOCOL_METRICS_ID)
  if (metrics == null) return

  if (delta.gt(ZERO_BI)) {
    metrics.totalValueLocked = metrics.totalValueLocked.plus(delta)
  } else {
    let absDelta = delta.neg()
    if (metrics.totalValueLocked.ge(absDelta)) {
      metrics.totalValueLocked = metrics.totalValueLocked.minus(absDelta)
    }
  }
  metrics.updatedAt = timestamp
  metrics.save()
}

export function handleResurgeStaked(event: StakedEvent): void {
  let userAddress = event.params.user
  let amount = event.params.amount
  let poolAddress = event.address

  let user = getOrCreateUser(userAddress)
  let userId = Bytes.fromHexString(userAddress.toHexString())
  let pool = StakingPool.load(Bytes.fromHexString(poolAddress.toHexString()))

  if (pool == null) {
    // If pool is not found, it's the native pool which might not be in the registry
    // We should create it if it doesn't exist
    pool = new StakingPool(Bytes.fromHexString(poolAddress.toHexString()))
    pool.poolAddress = poolAddress
    pool.deadCoinToken = Address.fromString("0x0000000000000000000000000000000000000000") // Native RESURGE
    pool.rewardRatePerSecond = ZERO_BI // Initial, will be updated by events
    pool.totalStaked = ZERO_BI
    pool.stakerCount = ZERO_BI
    pool.paused = false
    pool.createdAt = event.block.timestamp
    pool.save()
  }

  user.stakedBalance = user.stakedBalance.plus(amount)
  user.totalStakingTransactions = user.totalStakingTransactions.plus(ONE_BI)
  user.save()

  let position = getOrCreatePosition(userAddress, poolAddress)
  let wasNewPosition = position.stakedAmount.isZero()
  position.stakedAmount = position.stakedAmount.plus(amount)
  position.lastStakedAt = event.block.timestamp
  position.save()

  pool.totalStaked = pool.totalStaked.plus(amount)
  if (wasNewPosition) {
    pool.stakerCount = pool.stakerCount.plus(ONE_BI)
  }
  pool.save()

  updateMetricsTVL(amount, event.block.timestamp)
  if (wasNewPosition) updateMetricsStakers(ONE_BI, event.block.timestamp)

  let stakingEvent = new StakingEvent(getEventId(event))
  stakingEvent.user = userId
  stakingEvent.pool = pool.id
  stakingEvent.amount = amount
  stakingEvent.timestamp = event.block.timestamp
  stakingEvent.blockNumber = event.block.number
  stakingEvent.transactionHash = event.transaction.hash
  stakingEvent.type = 'Stake'
  stakingEvent.save()
}

export function handleResurgeUnstaked(event: UnstakedEvent): void {
  let userAddress = event.params.user
  let amount = event.params.amount
  let poolAddress = event.address

  let user = getOrCreateUser(userAddress)
  let userId = Bytes.fromHexString(userAddress.toHexString())
  let pool = StakingPool.load(Bytes.fromHexString(poolAddress.toHexString()))

  if (pool == null) return

  if (user.stakedBalance.ge(amount)) {
    user.stakedBalance = user.stakedBalance.minus(amount)
  }
  user.totalStakingTransactions = user.totalStakingTransactions.plus(ONE_BI)
  user.save()

  let position = getOrCreatePosition(userAddress, poolAddress)
  if (position.stakedAmount.ge(amount)) {
    position.stakedAmount = position.stakedAmount.minus(amount)
  }
  position.lastUnstakedAt = event.block.timestamp
  position.save()

  if (pool.totalStaked.ge(amount)) {
    pool.totalStaked = pool.totalStaked.minus(amount)
  }
  let becameEmpty = position.stakedAmount.isZero()
  if (becameEmpty) {
    if (pool.stakerCount.gt(ZERO_BI)) {
      pool.stakerCount = pool.stakerCount.minus(ONE_BI)
    }
  }
  pool.save()

  let negAmount = ZERO_BI.minus(amount)
  updateMetricsTVL(negAmount, event.block.timestamp)
  if (becameEmpty) updateMetricsStakers(ZERO_BI.minus(ONE_BI), event.block.timestamp)

  let stakingEvent = new StakingEvent(getEventId(event))
  stakingEvent.user = userId
  stakingEvent.pool = pool.id
  stakingEvent.amount = amount
  stakingEvent.timestamp = event.block.timestamp
  stakingEvent.blockNumber = event.block.number
  stakingEvent.transactionHash = event.transaction.hash
  stakingEvent.type = 'Unstake'
  stakingEvent.save()
}

export function handleResurgeRewardsClaimed(event: RewardsClaimedEvent): void {
  let userAddress = event.params.user
  let amount = event.params.amount
  let poolAddress = event.address

  let user = getOrCreateUser(userAddress)
  let userId = Bytes.fromHexString(userAddress.toHexString())
  let pool = StakingPool.load(Bytes.fromHexString(poolAddress.toHexString()))

  if (pool == null) return

  user.totalResurgeEarned = user.totalResurgeEarned.plus(amount)
  user.rewardsClaimed = user.rewardsClaimed.plus(amount)
  user.save()

  let position = getOrCreatePosition(userAddress, poolAddress)
  position.unclaimedRewards = ZERO_BI
  position.lastClaimedAt = event.block.timestamp
  position.save()

  let token = ResurgeTokenEntity.load(RESURGE_TOKEN_ID)
  if (token != null) {
    token.totalRewardsDistributed = token.totalRewardsDistributed.plus(amount)
    token.save()
  }

  let claimEvent = new RewardClaimEvent(getEventId(event))
  claimEvent.user = userId
  claimEvent.pool = pool.id
  claimEvent.amount = amount
  claimEvent.timestamp = event.block.timestamp
  claimEvent.blockNumber = event.block.number
  claimEvent.transactionHash = event.transaction.hash
  claimEvent.save()
}
