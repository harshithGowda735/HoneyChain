// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title HoneyChainProvenance
 * @notice Anchors canonical SHA-256 provenance digests for honey harvest batches
 *         and tracks custody stage transitions without storing private PII on-chain.
 */
contract HoneyChainProvenance {
    enum CustodyStage {
        Harvested,
        Extracted,
        Bottled,
        Verified
    }

    struct BatchAnchor {
        bytes32 contentDigest;
        string batchCode;
        address anchoredBy;
        uint256 anchoredAt;
        CustodyStage custodyStage;
        bool exists;
    }

    address public owner;
    mapping(address => bool) public authorizedRegistrars;
    mapping(bytes32 => BatchAnchor) private anchors;
    bytes32[] private anchoredKeys;

    event RegistrarUpdated(address indexed registrar, bool authorized);
    event BatchAnchored(
        bytes32 indexed batchKey,
        string batchCode,
        bytes32 indexed contentDigest,
        address indexed anchoredBy,
        uint256 anchoredAt
    );
    event CustodyStageUpdated(
        bytes32 indexed batchKey,
        string batchCode,
        CustodyStage newStage,
        string note,
        address indexed updatedBy,
        uint256 updatedAt
    );

    error Unauthorized();
    error InvalidBatchCode();
    error InvalidDigest();
    error BatchAlreadyAnchored(string batchCode, bytes32 existingDigest);
    error BatchNotFound(string batchCode);

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier onlyRegistrar() {
        if (!authorizedRegistrars[msg.sender] && msg.sender != owner) {
            revert Unauthorized();
        }
        _;
    }

    constructor() {
        owner = msg.sender;
        authorizedRegistrars[msg.sender] = true;
        emit RegistrarUpdated(msg.sender, true);
    }

    function setRegistrar(address registrar, bool authorized) external onlyOwner {
        if (registrar == address(0)) revert Unauthorized();
        authorizedRegistrars[registrar] = authorized;
        emit RegistrarUpdated(registrar, authorized);
    }

    function getBatchKey(string memory batchCode) public pure returns (bytes32) {
        return keccak256(abi.encodePacked(batchCode));
    }

    /**
     * @notice Anchors a new honey batch's canonical SHA-256 digest on-chain.
     * @dev Reverts on duplicate batchCode to guarantee immutability.
     */
    function anchorBatch(string calldata batchCode, bytes32 contentDigest)
        external
        onlyRegistrar
    {
        if (bytes(batchCode).length == 0) revert InvalidBatchCode();
        if (contentDigest == bytes32(0)) revert InvalidDigest();

        bytes32 key = getBatchKey(batchCode);
        BatchAnchor storage existing = anchors[key];
        if (existing.exists) {
            revert BatchAlreadyAnchored(batchCode, existing.contentDigest);
        }

        anchors[key] = BatchAnchor({
            contentDigest: contentDigest,
            batchCode: batchCode,
            anchoredBy: msg.sender,
            anchoredAt: block.timestamp,
            custodyStage: CustodyStage.Harvested,
            exists: true
        });
        anchoredKeys.push(key);

        emit BatchAnchored(
            key,
            batchCode,
            contentDigest,
            msg.sender,
            block.timestamp
        );
    }

    /**
     * @notice Updates custody stage without altering the immutable contentDigest.
     */
    function updateCustodyStage(
        string calldata batchCode,
        CustodyStage newStage,
        string calldata note
    ) external onlyRegistrar {
        bytes32 key = getBatchKey(batchCode);
        BatchAnchor storage anchor = anchors[key];
        if (!anchor.exists) revert BatchNotFound(batchCode);

        anchor.custodyStage = newStage;

        emit CustodyStageUpdated(
            key,
            batchCode,
            newStage,
            note,
            msg.sender,
            block.timestamp
        );
    }

    /**
     * @notice Verifies a recomputed SHA-256 digest against the on-chain anchor.
     */
    function verifyBatch(string calldata batchCode, bytes32 expectedDigest)
        external
        view
        returns (
            bool exists,
            bool matches,
            bytes32 storedDigest,
            address anchoredBy,
            uint256 anchoredAt,
            CustodyStage custodyStage
        )
    {
        bytes32 key = getBatchKey(batchCode);
        BatchAnchor storage anchor = anchors[key];
        if (!anchor.exists) {
            return (false, false, bytes32(0), address(0), 0, CustodyStage.Harvested);
        }

        return (
            true,
            anchor.contentDigest == expectedDigest,
            anchor.contentDigest,
            anchor.anchoredBy,
            anchor.anchoredAt,
            anchor.custodyStage
        );
    }

    function totalAnchoredBatches() external view returns (uint256) {
        return anchoredKeys.length;
    }
}
