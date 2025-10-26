pragma solidity ^0.8.24;

import { FHE, euint32, ebool } from "@fhevm/solidity/lib/FHE.sol";
import { SepoliaConfig } from "@fhevm/solidity/config/ZamaConfig.sol";

contract GridGuardFHE is SepoliaConfig {
    using FHE for euint32;
    using FHE for ebool;

    address public owner;
    mapping(address => bool) public providers;
    bool public paused;
    uint256 public cooldownSeconds;
    mapping(address => uint256) public lastSubmissionTime;
    mapping(address => uint256) public lastDecryptionRequestTime;

    uint256 public currentBatchId;
    mapping(uint256 => bool) public batchClosed;
    mapping(uint256 => euint32) public totalConsumed;
    mapping(uint256 => euint32) public totalProduced;
    mapping(uint256 => uint256) public submissionCount;

    struct DecryptionContext {
        uint256 batchId;
        bytes32 stateHash;
        bool processed;
    }
    mapping(uint256 => DecryptionContext) public decryptionContexts;

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);
    event ProviderAdded(address indexed provider);
    event ProviderRemoved(address indexed provider);
    event PauseToggled(bool paused);
    event CooldownSecondsSet(uint256 oldCooldownSeconds, uint256 newCooldownSeconds);
    event BatchOpened(uint256 indexed batchId);
    event BatchClosed(uint256 indexed batchId);
    event DataSubmitted(address indexed provider, uint256 indexed batchId, uint256 encryptedConsumed, uint256 encryptedProduced);
    event DecryptionRequested(uint256 indexed requestId, uint256 indexed batchId, bytes32 stateHash);
    event DecryptionCompleted(uint256 indexed requestId, uint256 indexed batchId, uint256 totalConsumed, uint256 totalProduced);

    error NotOwner();
    error NotProvider();
    error Paused();
    error CooldownActive();
    error BatchClosedOrInvalid();
    error InvalidBatch();
    error ReplayAttempt();
    error StateMismatch();
    error InvalidProof();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyProvider() {
        if (!providers[msg.sender]) revert NotProvider();
        _;
    }

    modifier whenNotPaused() {
        if (paused) revert Paused();
        _;
    }

    constructor() {
        owner = msg.sender;
        _initIfNeeded();
    }

    function transferOwnership(address newOwner) external onlyOwner {
        address previousOwner = owner;
        owner = newOwner;
        emit OwnershipTransferred(previousOwner, newOwner);
    }

    function addProvider(address provider) external onlyOwner {
        providers[provider] = true;
        emit ProviderAdded(provider);
    }

    function removeProvider(address provider) external onlyOwner {
        providers[provider] = false;
        emit ProviderRemoved(provider);
    }

    function setPaused(bool _paused) external onlyOwner {
        paused = _paused;
        emit PauseToggled(_paused);
    }

    function setCooldownSeconds(uint256 newCooldownSeconds) external onlyOwner {
        uint256 oldCooldownSeconds = cooldownSeconds;
        cooldownSeconds = newCooldownSeconds;
        emit CooldownSecondsSet(oldCooldownSeconds, newCooldownSeconds);
    }

    function openBatch() external onlyOwner whenNotPaused {
        currentBatchId++;
        batchClosed[currentBatchId] = false;
        totalConsumed[currentBatchId] = FHE.asEuint32(0);
        totalProduced[currentBatchId] = FHE.asEuint32(0);
        submissionCount[currentBatchId] = 0;
        emit BatchOpened(currentBatchId);
    }

    function closeBatch(uint256 batchId) external onlyOwner {
        if (batchId == 0 || batchId > currentBatchId || batchClosed[batchId]) revert InvalidBatch();
        batchClosed[batchId] = true;
        emit BatchClosed(batchId);
    }

    function submitData(uint256 batchId, euint32 encryptedConsumed, euint32 encryptedProduced) external onlyProvider whenNotPaused {
        if (batchId == 0 || batchId > currentBatchId || batchClosed[batchId]) revert BatchClosedOrInvalid();
        if (block.timestamp < lastSubmissionTime[msg.sender] + cooldownSeconds) revert CooldownActive();

        _initIfNeeded();

        totalConsumed[batchId] = totalConsumed[batchId].add(encryptedConsumed);
        totalProduced[batchId] = totalProduced[batchId].add(encryptedProduced);
        submissionCount[batchId]++;

        lastSubmissionTime[msg.sender] = block.timestamp;
        emit DataSubmitted(msg.sender, batchId, encryptedConsumed.toBytes32(), encryptedProduced.toBytes32());
    }

    function requestBatchDecryption(uint256 batchId) external onlyOwner {
        if (batchId == 0 || batchId > currentBatchId || !batchClosed[batchId]) revert InvalidBatch();
        if (block.timestamp < lastDecryptionRequestTime[msg.sender] + cooldownSeconds) revert CooldownActive();

        _initIfNeeded();

        euint32[2] memory ctsArray = [totalConsumed[batchId], totalProduced[batchId]];
        bytes32 stateHash = _hashCiphertexts(ctsArray);

        uint256 requestId = FHE.requestDecryption(ctsArray, this.myCallback.selector);
        decryptionContexts[requestId] = DecryptionContext({ batchId: batchId, stateHash: stateHash, processed: false });
        lastDecryptionRequestTime[msg.sender] = block.timestamp;
        emit DecryptionRequested(requestId, batchId, stateHash);
    }

    function myCallback(uint256 requestId, bytes memory cleartexts, bytes memory proof) public {
        if (decryptionContexts[requestId].processed) revert ReplayAttempt();
        if (cleartexts.length != 8) revert InvalidProof(); // Expecting 2 uint32s (8 bytes)

        // Rebuild ciphertexts from current state for state verification
        uint256 batchId = decryptionContexts[requestId].batchId;
        euint32[2] memory currentCts = [totalConsumed[batchId], totalProduced[batchId]];
        bytes32 currentHash = _hashCiphertexts(currentCts);

        if (currentHash != decryptionContexts[requestId].stateHash) {
            revert StateMismatch();
        }

        // Verify the proof for the original ciphertexts and the received cleartexts
        // The FHE.checkSignatures call will revert if proof is invalid or doesn't match requestId/cleartexts
        FHE.checkSignatures(requestId, cleartexts, proof);

        uint32 totalConsumedCleartext = uint32(bytes4(cleartexts[0:4]));
        uint32 totalProducedCleartext = uint32(bytes4(cleartexts[4:8]));

        decryptionContexts[requestId].processed = true;
        emit DecryptionCompleted(requestId, batchId, totalConsumedCleartext, totalProducedCleartext);
    }

    function _hashCiphertexts(euint32[2] memory cts) internal view returns (bytes32) {
        bytes32[2] memory ctsAsBytes;
        ctsAsBytes[0] = cts[0].toBytes32();
        ctsAsBytes[1] = cts[1].toBytes32();
        return keccak256(abi.encode(ctsAsBytes, address(this)));
    }

    function _initIfNeeded() internal {
        if (!FHE.isInitialized(address(this))) {
            FHE.initialize(address(this));
        }
    }

    function _requireInitialized() internal view {
        if (!FHE.isInitialized(address(this))) {
            revert("FHE not initialized");
        }
    }
}