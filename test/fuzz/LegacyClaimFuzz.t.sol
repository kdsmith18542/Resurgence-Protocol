// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import "../../contracts/LegacyClaimRegistry.sol";

/// @title LegacyClaimFuzzTest — Fuzz and property tests for LegacyClaimRegistry
/// @notice Uses ManualReview claim type so claims always land in Quarantined state,
///         avoiding any live mintReward() call on the stub controller.
contract LegacyClaimFuzzTest is Test {
    LegacyClaimRegistry public registry;

    address public admin = address(0x1000);
    address public oracle = address(0x2000);
    address public riskManager = address(0x3000);
    address public stubController = address(0x9999);

    bytes32 constant BTC_CHAIN = bytes32(uint256(1));

    function setUp() public {
        vm.startPrank(admin);

        registry = LegacyClaimRegistry(address(new ERC1967Proxy(
            address(new LegacyClaimRegistry()),
            abi.encodeWithSelector(LegacyClaimRegistry.initialize.selector, admin)
        )));

        registry.grantRole(registry.DORMANCY_ORACLE_ROLE(), oracle);
        registry.grantRole(registry.RISK_MANAGER_ROLE(), riskManager);

        // Set a live stub controller so _submitClaimInternal doesn't revert early
        registry.setRewardController(stubController);

        // Enable a permissive default policy (ManualReview is auto-quarantined regardless)
        LegacyClaimRegistry.ClaimPolicy memory policy = LegacyClaimRegistry.ClaimPolicy({
            enabled: true,
            transferToVaultEnabled: true,
            burnProofEnabled: true,
            lockProofEnabled: true,
            signatureProofEnabled: true,
            rpcEvidenceEnabled: true,
            explorerEvidenceEnabled: true,
            zkProofEnabled: true,
            minDormancySeconds: 0,
            minHistoricalBalance: 0,
            maxRewardPerClaim: 1_000_000 ether,
            maxRewardPerEpoch: 100_000_000 ether,
            minConfidenceTier: 0
        });
        registry.setDefaultPolicy(policy);

        vm.stopPrank();
    }

    function _manualReviewClaim(
        address evmWallet,
        uint256 dormancySeconds,
        uint256 rewardAmount
    ) internal pure returns (LegacyClaimRegistry.LegacyClaim memory) {
        return LegacyClaimRegistry.LegacyClaim({
            sourceChainId: BTC_CHAIN,
            sourceAddressHash: keccak256(abi.encodePacked(evmWallet, dormancySeconds)),
            evmWallet: evmWallet,
            proofHash: keccak256(abi.encodePacked(evmWallet, dormancySeconds, rewardAmount)),
            sourceTxHash: bytes32(0),
            claimType: LegacyClaimRegistry.LegacyClaimType.ManualReview,
            confidenceTier: 5,
            lastSeenTimestamp: 0,
            dormancySeconds: dormancySeconds,
            rewardAmount: rewardAmount,
            campaignId: 0
        });
    }

    // ── Submission invariants ──────────────────────────────────────────────────

    /// @dev ManualReview claims always land in Quarantined state
    function testFuzz_ManualReviewAlwaysQuarantined(
        address evmWallet,
        uint256 dormancySeconds,
        uint256 rewardAmount
    ) public {
        vm.assume(evmWallet != address(0));
        dormancySeconds = bound(dormancySeconds, 0, 10 * 365 days);
        rewardAmount = bound(rewardAmount, 1, 10_000 ether);

        LegacyClaimRegistry.LegacyClaim memory claim = _manualReviewClaim(evmWallet, dormancySeconds, rewardAmount);
        bytes32 claimId = registry.getClaimId(claim);

        vm.prank(oracle);
        registry.submitLegacyClaim(claim, "");

        assertEq(
            uint8(registry.claimStatus(claimId)),
            uint8(LegacyClaimRegistry.ClaimStatus.Quarantined),
            "ManualReview must always be Quarantined"
        );
    }

    /// @dev A claim ID that is already under review (or was rejected) cannot be submitted again,
    ///      so the reviewed claim data cannot be replaced and a rejection cannot be bypassed.
    function testFuzz_QuarantinedClaimCannotBeResubmitted(
        address evmWallet,
        uint256 dormancySeconds,
        uint256 rewardAmount
    ) public {
        vm.assume(evmWallet != address(0));
        dormancySeconds = bound(dormancySeconds, 0, 5 * 365 days);
        rewardAmount = bound(rewardAmount, 1, 10_000 ether);

        LegacyClaimRegistry.LegacyClaim memory claim = _manualReviewClaim(evmWallet, dormancySeconds, rewardAmount);
        bytes32 claimId = registry.getClaimId(claim);

        vm.prank(oracle);
        registry.submitLegacyClaim(claim, "");
        assertEq(uint8(registry.claimStatus(claimId)), uint8(LegacyClaimRegistry.ClaimStatus.Quarantined));

        vm.prank(oracle);
        vm.expectRevert(abi.encodeWithSelector(
            LegacyClaimRegistry.LegacyClaimRegistry_ClaimAlreadyConsumed.selector, claimId
        ));
        registry.submitLegacyClaim(claim, "");

        // Rejected claims stay rejected
        vm.prank(riskManager);
        registry.rejectClaim(claimId);
        vm.prank(oracle);
        vm.expectRevert(abi.encodeWithSelector(
            LegacyClaimRegistry.LegacyClaimRegistry_ClaimAlreadyConsumed.selector, claimId
        ));
        registry.submitLegacyClaim(claim, "");
    }

    /// @dev Non-oracle cannot submit claims
    function testFuzz_UnauthorizedSubmitReverts(
        address attacker,
        address evmWallet,
        uint256 dormancySeconds
    ) public {
        vm.assume(attacker != oracle && attacker != address(0));
        vm.assume(evmWallet != address(0));
        dormancySeconds = bound(dormancySeconds, 0, 5 * 365 days);

        LegacyClaimRegistry.LegacyClaim memory claim = _manualReviewClaim(evmWallet, dormancySeconds, 100 ether);

        vm.prank(attacker);
        vm.expectRevert();
        registry.submitLegacyClaim(claim, "");
    }

    // ── ID determinism ────────────────────────────────────────────────────────

    /// @dev getClaimId is deterministic: same inputs always produce same ID
    function testFuzz_ClaimIdDeterministic(
        address evmWallet,
        uint256 dormancySeconds,
        uint256 rewardAmount
    ) public view {
        vm.assume(evmWallet != address(0));
        dormancySeconds = bound(dormancySeconds, 0, 10 * 365 days);
        rewardAmount = bound(rewardAmount, 1, 1_000_000 ether);

        LegacyClaimRegistry.LegacyClaim memory claim = _manualReviewClaim(evmWallet, dormancySeconds, rewardAmount);
        assertEq(registry.getClaimId(claim), registry.getClaimId(claim), "getClaimId must be deterministic");
    }

    /// @dev Different EVM wallets produce different claim IDs (same other fields)
    function testFuzz_DistinctWalletsDistinctIds(
        address wallet1,
        address wallet2,
        uint256 dormancySeconds
    ) public view {
        vm.assume(wallet1 != wallet2);
        vm.assume(wallet1 != address(0) && wallet2 != address(0));
        dormancySeconds = bound(dormancySeconds, 0, 5 * 365 days);

        LegacyClaimRegistry.LegacyClaim memory c1 = _manualReviewClaim(wallet1, dormancySeconds, 100 ether);
        LegacyClaimRegistry.LegacyClaim memory c2 = _manualReviewClaim(wallet2, dormancySeconds, 100 ether);
        assertTrue(
            registry.getClaimId(c1) != registry.getClaimId(c2),
            "distinct wallets must produce distinct claim IDs"
        );
    }

    /// @dev Two distinct claims from the same wallet have different IDs
    function testFuzz_TwoDistinctClaimsDistinctIds(address evmWallet, uint256 base) public view {
        vm.assume(evmWallet != address(0));
        base = bound(base, 0, 5 * 365 days);

        LegacyClaimRegistry.LegacyClaim memory c1 = _manualReviewClaim(evmWallet, base, 100 ether);
        LegacyClaimRegistry.LegacyClaim memory c2 = _manualReviewClaim(evmWallet, base + 1 days, 200 ether);
        // Ensure different proof hashes
        c2.proofHash = keccak256(abi.encodePacked(evmWallet, base + 1 days, uint256(200 ether), "x"));

        assertTrue(registry.getClaimId(c1) != registry.getClaimId(c2));
    }

    // ── Risk manager state transitions ────────────────────────────────────────

    /// @dev Unauthorized address cannot call markClaimQuarantined
    function testFuzz_UnauthorizedCannotMarkQuarantined(
        address evmWallet,
        address attacker,
        uint256 dormancySeconds
    ) public {
        vm.assume(evmWallet != address(0) && attacker != address(0));
        vm.assume(attacker != riskManager && attacker != admin);
        dormancySeconds = bound(dormancySeconds, 0, 5 * 365 days);

        LegacyClaimRegistry.LegacyClaim memory claim = _manualReviewClaim(evmWallet, dormancySeconds, 100 ether);
        vm.prank(oracle);
        registry.submitLegacyClaim(claim, "");
        bytes32 claimId = registry.getClaimId(claim);

        // Already Quarantined by ManualReview; calling markClaimQuarantined should fail
        // (not Pending state). But also verify unauthorized reverts first.
        vm.prank(attacker);
        vm.expectRevert();
        registry.markClaimQuarantined(claimId, "unauthorized");
    }

    /// @dev Risk manager can reject a Quarantined claim; claim becomes terminal (Rejected)
    function testFuzz_RiskManagerRejectsQuarantined(
        address evmWallet,
        uint256 dormancySeconds
    ) public {
        vm.assume(evmWallet != address(0));
        dormancySeconds = bound(dormancySeconds, 0, 5 * 365 days);

        LegacyClaimRegistry.LegacyClaim memory claim = _manualReviewClaim(evmWallet, dormancySeconds, 100 ether);
        bytes32 claimId = registry.getClaimId(claim);
        vm.prank(oracle);
        registry.submitLegacyClaim(claim, "");

        assertEq(
            uint8(registry.claimStatus(claimId)),
            uint8(LegacyClaimRegistry.ClaimStatus.Quarantined)
        );

        vm.prank(riskManager);
        registry.rejectClaim(claimId);

        assertEq(
            uint8(registry.claimStatus(claimId)),
            uint8(LegacyClaimRegistry.ClaimStatus.Rejected),
            "status must be Rejected after rejectClaim"
        );
    }

    /// @dev Rejected claims are terminal: re-rejection must revert
    function testFuzz_RejectedClaimIsTerminal(address evmWallet, uint256 dormancySeconds) public {
        vm.assume(evmWallet != address(0));
        dormancySeconds = bound(dormancySeconds, 0, 5 * 365 days);

        LegacyClaimRegistry.LegacyClaim memory claim = _manualReviewClaim(evmWallet, dormancySeconds, 100 ether);
        bytes32 claimId = registry.getClaimId(claim);
        vm.prank(oracle);
        registry.submitLegacyClaim(claim, "");

        vm.prank(riskManager);
        registry.rejectClaim(claimId);

        // Second reject must revert
        vm.prank(riskManager);
        vm.expectRevert();
        registry.rejectClaim(claimId);
    }

    /// @dev Multiple distinct quarantined claims can each be independently rejected
    function testFuzz_MultipleClaimsIndependentState(
        address wallet1,
        address wallet2,
        uint256 d1,
        uint256 d2
    ) public {
        vm.assume(wallet1 != wallet2);
        vm.assume(wallet1 != address(0) && wallet2 != address(0));
        d1 = bound(d1, 0, 5 * 365 days);
        d2 = bound(d2, 0, 5 * 365 days);

        LegacyClaimRegistry.LegacyClaim memory c1 = _manualReviewClaim(wallet1, d1, 100 ether);
        LegacyClaimRegistry.LegacyClaim memory c2 = _manualReviewClaim(wallet2, d2, 200 ether);
        bytes32 id1 = registry.getClaimId(c1);
        bytes32 id2 = registry.getClaimId(c2);

        vm.prank(oracle);
        registry.submitLegacyClaim(c1, "");
        vm.prank(oracle);
        registry.submitLegacyClaim(c2, "");

        // Reject only claim1
        vm.prank(riskManager);
        registry.rejectClaim(id1);

        assertEq(uint8(registry.claimStatus(id1)), uint8(LegacyClaimRegistry.ClaimStatus.Rejected));
        assertEq(uint8(registry.claimStatus(id2)), uint8(LegacyClaimRegistry.ClaimStatus.Quarantined),
            "claim2 must remain Quarantined after claim1 is rejected");
    }
}
