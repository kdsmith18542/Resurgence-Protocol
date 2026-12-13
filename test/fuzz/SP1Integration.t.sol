// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "forge-std/Test.sol";
import "@openzeppelin/contracts/proxy/ERC1967/ERC1967Proxy.sol";
import "../../contracts/SP1Verifier.sol";
import "../../contracts/RewardDistributor.sol";
import "../../contracts/ResurgeToken.sol";

/// @title MockSP1Verifier - Mock SP1 Groth16 verifier for testing
/// @dev Matches ISP1Verifier: reverts on invalid proof, returns nothing
contract MockSP1Verifier is ISP1Verifier {
    bool public shouldRevert;

    function setShouldRevert(bool _shouldRevert) external {
        shouldRevert = _shouldRevert;
    }

    function verifyProof(bytes32, bytes calldata, bytes calldata) external view override {
        require(!shouldRevert, "MockSP1Verifier_InvalidProof");
    }
}

/// @title SP1VerifierTest - Test suite for SP1DormancyVerifier contract
contract SP1VerifierTest is Test {
    SP1DormancyVerifier verifier;
    MockSP1Verifier mockSP1;
    bytes32 programId = bytes32(uint256(0x1234567890abcdef));
    bytes32 constant CHAIN = bytes32(uint256(1));
    address constant RECIPIENT = address(0xBEEF);

    function setUp() public {
        mockSP1 = new MockSP1Verifier();
        verifier = new SP1DormancyVerifier(address(mockSP1), programId);
        verifier.setAuthorizedCaller(address(this), true);
        verifier.setMinThresholdBlocks(CHAIN, 26280);
    }

    function _pv(string memory addr, uint64 ds, uint64 cur, uint64 th, address r) internal view returns (bytes memory) {
        return verifier.expectedPublicValues(CHAIN, addr, ds, cur, th, r);
    }

    function test_VerifierInitialization() public {
        assertEq(address(verifier.sp1Verifier()), address(mockSP1));
        assertEq(verifier.dormancyProgramId(), programId);
        assertEq(verifier.owner(), address(this));
    }

    function test_VerifyDormancyProof() public {
        string memory addr = "1A1z7agoat";
        bytes32 proofHash = verifier.verifyDormancyProof(
            hex"deadbeef", _pv(addr, 100000, 850000, 26280, RECIPIENT), CHAIN, addr, 100000, 850000, 26280, RECIPIENT
        );
        bytes32 expectedHash = keccak256(abi.encodePacked(CHAIN, addr, uint64(100000), uint64(850000), uint64(26280)));
        assertEq(proofHash, expectedHash);
        assertTrue(verifier.isProofVerified(CHAIN, addr, 100000, 850000, 26280));
        assertTrue(verifier.isWalletClaimed(CHAIN, addr));
    }

    function test_SameWalletCannotClaimTwice() public {
        string memory addr = "1A1z7agoat";
        verifier.verifyDormancyProof(
            hex"deadbeef", _pv(addr, 100000, 850000, 26280, RECIPIENT), CHAIN, addr, 100000, 850000, 26280, RECIPIENT
        );
        // Same wallet, different block range. Build the public values first:
        // expectRevert applies to the next external call, and _pv makes one.
        bytes memory pv2 = _pv(addr, 100001, 850001, 26280, RECIPIENT);
        vm.expectRevert(SP1DormancyVerifier.SP1DormancyVerifier_WalletAlreadyClaimed.selector);
        verifier.verifyDormancyProof(hex"deadbeef", pv2, CHAIN, addr, 100001, 850001, 26280, RECIPIENT);
    }

    function test_PublicValuesMustMatchClaim() public {
        string memory addr = "1A1z7agoat";
        bytes memory pv = _pv(addr, 100000, 850000, 26280, RECIPIENT);
        vm.expectRevert(SP1DormancyVerifier.SP1DormancyVerifier_PublicValuesMismatch.selector);
        verifier.verifyDormancyProof(hex"deadbeef", pv, CHAIN, addr, 100000, 850000, 26280, address(0xBAD));
    }

    function test_UnauthorizedCallerReverts() public {
        string memory addr = "1A1z7agoat";
        bytes memory pv = _pv(addr, 100000, 850000, 26280, RECIPIENT);
        vm.prank(address(0x1234));
        vm.expectRevert(SP1DormancyVerifier.SP1DormancyVerifier_UnauthorizedCaller.selector);
        verifier.verifyDormancyProof(hex"deadbeef", pv, CHAIN, addr, 100000, 850000, 26280, RECIPIENT);
    }

    function test_ChainNotEnabledAndThresholdTooLow() public {
        string memory addr = "1A1z7agoat";
        bytes32 other = bytes32(uint256(2));
        bytes memory pv = verifier.expectedPublicValues(other, addr, 100000, 850000, 26280, RECIPIENT);
        vm.expectRevert(SP1DormancyVerifier.SP1DormancyVerifier_ChainNotEnabled.selector);
        verifier.verifyDormancyProof(hex"deadbeef", pv, other, addr, 100000, 850000, 26280, RECIPIENT);

        pv = _pv(addr, 100000, 850000, 1, RECIPIENT);
        vm.expectRevert(SP1DormancyVerifier.SP1DormancyVerifier_ThresholdTooLow.selector);
        verifier.verifyDormancyProof(hex"deadbeef", pv, CHAIN, addr, 100000, 850000, 1, RECIPIENT);
    }

    function testFuzz_MismatchedRecipientAlwaysReverts(address other) public {
        vm.assume(other != RECIPIENT && other != address(0));
        string memory addr = "1A1z7agoat";
        bytes memory pv = _pv(addr, 100000, 850000, 26280, RECIPIENT);
        vm.expectRevert(SP1DormancyVerifier.SP1DormancyVerifier_PublicValuesMismatch.selector);
        verifier.verifyDormancyProof(hex"deadbeef", pv, CHAIN, addr, 100000, 850000, 26280, other);
    }

    function test_UpdateSP1Verifier() public {
        address newVerifier = address(new MockSP1Verifier());
        verifier.setSP1Verifier(newVerifier);
        assertEq(address(verifier.sp1Verifier()), newVerifier);
    }

    function test_UpdateDormancyProgramId() public {
        bytes32 newProgramId = bytes32(uint256(0xfedcba9876543210));
        verifier.setDormancyProgramId(newProgramId);
        assertEq(verifier.dormancyProgramId(), newProgramId);
    }

    function test_OnlyOwnerCanUpdate() public {
        address notOwner = address(0x1234567890123456789012345678901234567890);
        vm.prank(notOwner);
        vm.expectRevert(abi.encodeWithSelector(bytes4(keccak256("OwnableUnauthorizedAccount(address)")), notOwner));
        verifier.setSP1Verifier(address(mockSP1));
    }

    function test_InvalidProofReverts() public {
        mockSP1.setShouldRevert(true);
        string memory addr = "1A1z7agoat";
        bytes memory pv = _pv(addr, 100000, 850000, 26280, RECIPIENT);
        vm.expectRevert(SP1DormancyVerifier.SP1DormancyVerifier_InvalidProof.selector);
        verifier.verifyDormancyProof(hex"deadbeef", pv, CHAIN, addr, 100000, 850000, 26280, RECIPIENT);
    }

    function test_TransferOwnership() public {
        address newOwner = address(0xdeadbeef);
        verifier.transferOwnership(newOwner);
        // Ownable2Step: transfer only sets pendingOwner; owner unchanged until accept
        assertEq(verifier.pendingOwner(), newOwner);
        assertEq(verifier.owner(), address(this));
        vm.prank(newOwner);
        verifier.acceptOwnership();
        assertEq(verifier.owner(), newOwner);
    }
}

/// @title RewardDistributorSP1Test - Test suite for SP1 integration in RewardDistributor
contract RewardDistributorSP1Test is Test {
    RewardDistributor distributor;
    ResurgeToken token;
    SP1DormancyVerifier sp1Verifier;
    MockSP1Verifier mockSP1;
    address timelock = address(0x1111111111111111111111111111111111111111);
    bytes32 programId = bytes32(uint256(0x1234567890abcdef));
    bytes32 constant CHAIN = bytes32(uint256(1));

    function setUp() public {
        // UUPS upgradeables disable initializers in the constructor — deploy behind ERC1967Proxy.
        token = ResurgeToken(address(new ERC1967Proxy(
            address(new ResurgeToken()),
            abi.encodeWithSelector(ResurgeToken.initialize.selector, address(this), 10000000e18)
        )));
        distributor = RewardDistributor(address(new ERC1967Proxy(
            address(new RewardDistributor()),
            abi.encodeWithSelector(RewardDistributor.initialize.selector, address(token), 1000000e18, timelock)
        )));
        mockSP1 = new MockSP1Verifier();
        sp1Verifier = new SP1DormancyVerifier(address(mockSP1), programId);
        sp1Verifier.setAuthorizedCaller(address(distributor), true);
        sp1Verifier.setMinThresholdBlocks(CHAIN, 26280);
        sp1Verifier.setMinThresholdBlocks(keccak256("bitcoin"), 26280);
        sp1Verifier.setMinThresholdBlocks(keccak256("dogecoin"), 26280);

        vm.startPrank(timelock);
        distributor.grantRole(distributor.SP1_VERIFIER_ROLE(), address(this));
        distributor.setSP1DormancyVerifier(address(sp1Verifier));
        distributor.setSP1RewardAmount(1000e18);
        vm.stopPrank();

        token.grantRole(token.MINTER_ROLE(), address(distributor));
        token.mint(address(distributor), 1000000e18);
    }

    function _mint(RewardDistributor d, string memory addr, address wallet) internal returns (bytes32) {
        return _mintWith(d, _pvFor(addr, wallet), addr, wallet);
    }

    // Builds the public values with an external call. In a revert test, call this
    // before vm.expectRevert, which applies to the next external call.
    function _pvFor(string memory addr, address wallet) internal view returns (bytes memory) {
        return sp1Verifier.expectedPublicValues(CHAIN, addr, 100000, 850000, 26280, wallet);
    }

    function _mintWith(RewardDistributor d, bytes memory pv, string memory addr, address wallet)
        internal
        returns (bytes32)
    {
        return d.verifyAndMint(hex"deadbeef", pv, CHAIN, addr, 100000, 850000, 26280, wallet);
    }

    function test_VerifyAndMint() public {
        address evmWallet = address(0xdeadbeef);
        bytes32 proofHash = _mint(distributor, "1A1z7agoat", evmWallet);
        assertEq(token.balanceOf(evmWallet), 1000e18);
        assertNotEq(proofHash, bytes32(0));
    }

    function test_VerifyAndMintSameWalletRejected() public {
        address evmWallet = address(0xdeadbeef);
        _mint(distributor, "1A1z7agoat", evmWallet);
        bytes memory pv = _pvFor("1A1z7agoat", evmWallet);
        vm.expectRevert(SP1DormancyVerifier.SP1DormancyVerifier_WalletAlreadyClaimed.selector);
        _mintWith(distributor, pv, "1A1z7agoat", evmWallet);
    }

    function test_VerifyAndMintRequiresRole() public {
        address unauthorized = address(0x9999999999999999999999999999999999999999);
        bytes memory pv = sp1Verifier.expectedPublicValues(CHAIN, "1A1z7agoat", 100000, 850000, 26280, unauthorized);
        vm.prank(unauthorized);
        vm.expectRevert(RewardDistributor.RewardDistributor_UnauthorizedSP1Caller.selector);
        distributor.verifyAndMint(hex"deadbeef", pv, CHAIN, "1A1z7agoat", 100000, 850000, 26280, unauthorized);
        assertEq(token.balanceOf(unauthorized), 0);
    }

    function test_VerifyAndMintExceedsMaxSupply() public {
        RewardDistributor smallDistributor = RewardDistributor(address(new ERC1967Proxy(
            address(new RewardDistributor()),
            abi.encodeWithSelector(RewardDistributor.initialize.selector, address(token), 1e18, timelock)
        )));
        sp1Verifier.setAuthorizedCaller(address(smallDistributor), true);
        vm.startPrank(timelock);
        smallDistributor.grantRole(smallDistributor.SP1_VERIFIER_ROLE(), address(this));
        smallDistributor.setSP1DormancyVerifier(address(sp1Verifier));
        smallDistributor.setSP1RewardAmount(1000e18); // More than max supply
        vm.stopPrank();

        bytes memory pv = _pvFor("1A1z7agoat", address(0xdeadbeef));
        vm.expectRevert(RewardDistributor.RewardDistributor_ExceedsMaxSupply.selector);
        _mintWith(smallDistributor, pv, "1A1z7agoat", address(0xdeadbeef));
    }

    function test_SetSP1DormancyVerifier() public {
        MockSP1Verifier newMockSP1 = new MockSP1Verifier();
        SP1DormancyVerifier newVerifier = new SP1DormancyVerifier(address(newMockSP1), programId);
        vm.prank(timelock);
        distributor.setSP1DormancyVerifier(address(newVerifier));
    }
}
