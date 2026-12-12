// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/// @title MockSP1Groth16Verifier - test stand-in for Succinct's SP1 Groth16 verifier
/// @notice Behaves like a sound verifier: a proof is accepted only for the exact
///         (programVKey, publicValues, proofBytes) triple it was registered for.
/// @dev Test-only. Never deploy outside local tests.
contract MockSP1Groth16Verifier {
    mapping(bytes32 => bool) public validProofs;

    error MockSP1Groth16Verifier_InvalidProof();

    function _key(bytes32 programVKey, bytes memory publicValues, bytes memory proofBytes)
        internal
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(programVKey, keccak256(publicValues), keccak256(proofBytes)));
    }

    /// @notice Registers a proof as valid for the given public values (simulates proving).
    function setValidProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external {
        validProofs[_key(programVKey, publicValues, proofBytes)] = true;
    }

    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external view {
        if (!validProofs[_key(programVKey, publicValues, proofBytes)]) revert MockSP1Groth16Verifier_InvalidProof();
    }
}
