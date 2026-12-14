// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @title MockERC1271Wallet - test-only EIP-1271 signer
/// @notice Returns the EIP-1271 magic value iff `signature` is a valid ECDSA
///         signature by `signer` over the digest. Used to exercise the contract
///         checkpoint-signer path in SP1DormancyVerifierV2 tests.
contract MockERC1271Wallet {
    using ECDSA for bytes32;

    bytes4 private constant MAGIC = 0x1626ba7e;
    bytes4 private constant INVALID = 0xffffffff;

    address public immutable signer;

    constructor(address _signer) {
        signer = _signer;
    }

    function isValidSignature(bytes32 digest, bytes calldata signature) external view returns (bytes4) {
        (address recovered, ECDSA.RecoverError err, ) = ECDSA.tryRecover(digest, signature);
        if (err == ECDSA.RecoverError.NoError && recovered == signer) return MAGIC;
        return INVALID;
    }
}
