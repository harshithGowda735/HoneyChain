import { expect } from "chai";
import { ethers } from "hardhat";
import crypto from "crypto";

function sha256Bytes32(input: string): string {
  return "0x" + crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

describe("HoneyChainProvenance", function () {
  async function deployFixture() {
    const [owner, registrar, unauthorized] = await ethers.getSigners();
    const Factory = await ethers.getContractFactory("HoneyChainProvenance");
    const contract = await Factory.deploy();
    await contract.waitForDeployment();
    return { contract, owner, registrar, unauthorized };
  }

  it("sets deployer as owner and initial authorized registrar", async function () {
    const { contract, owner } = await deployFixture();
    expect(await contract.owner()).to.equal(owner.address);
    expect(await contract.authorizedRegistrars(owner.address)).to.equal(true);
  });

  it("anchors a honey batch digest and emits BatchAnchored", async function () {
    const { contract, owner } = await deployFixture();
    const batchCode = "HC-2026-1001";
    const digest = sha256Bytes32("HC-2026-1001|Multifloral|2026-12-11|12.5|kg|hive_1|uid_1");

    await expect(contract.anchorBatch(batchCode, digest))
      .to.emit(contract, "BatchAnchored")
      .withArgs(
        await contract.getBatchKey(batchCode),
        batchCode,
        digest,
        owner.address,
        (val: bigint) => val > 0n
      );

    expect(await contract.totalAnchoredBatches()).to.equal(1n);

    const [exists, matches, storedDigest, anchoredBy, anchoredAt, stage] =
      await contract.verifyBatch(batchCode, digest);
    expect(exists).to.equal(true);
    expect(matches).to.equal(true);
    expect(storedDigest).to.equal(digest);
    expect(anchoredBy).to.equal(owner.address);
    expect(anchoredAt).to.be.greaterThan(0n);
    expect(stage).to.equal(0n); // Harvested
  });

  it("detects tampered metadata when recomputed digest differs", async function () {
    const { contract } = await deployFixture();
    const batchCode = "HC-2026-1002";
    const originalDigest = sha256Bytes32("HC-2026-1002|Multifloral|12.5");
    const tamperedDigest = sha256Bytes32("HC-2026-1002|Multifloral|25.0");

    await contract.anchorBatch(batchCode, originalDigest);

    const [exists, matches, storedDigest] = await contract.verifyBatch(
      batchCode,
      tamperedDigest
    );
    expect(exists).to.equal(true);
    expect(matches).to.equal(false);
    expect(storedDigest).to.equal(originalDigest);
  });

  it("returns exists=false for missing batch anchors", async function () {
    const { contract } = await deployFixture();
    const digest = sha256Bytes32("HC-2026-9999");
    const [exists, matches] = await contract.verifyBatch("HC-2026-9999", digest);
    expect(exists).to.equal(false);
    expect(matches).to.equal(false);
  });

  it("prevents duplicate anchoring of the same batchCode", async function () {
    const { contract } = await deployFixture();
    const batchCode = "HC-2026-1003";
    const digest = sha256Bytes32("HC-2026-1003|Acacia|8.0");

    await contract.anchorBatch(batchCode, digest);

    await expect(contract.anchorBatch(batchCode, digest))
      .to.be.revertedWithCustomError(contract, "BatchAlreadyAnchored")
      .withArgs(batchCode, digest);
  });

  it("rejects unauthorized callers from anchoring or updating custody", async function () {
    const { contract, unauthorized } = await deployFixture();
    const digest = sha256Bytes32("HC-2026-1004|Wild|5.0");

    await expect(
      contract.connect(unauthorized).anchorBatch("HC-2026-1004", digest)
    ).to.be.revertedWithCustomError(contract, "Unauthorized");

    await contract.anchorBatch("HC-2026-1004", digest);
    await expect(
      contract.connect(unauthorized).updateCustodyStage("HC-2026-1004", 2, "Bottled")
    ).to.be.revertedWithCustomError(contract, "Unauthorized");
  });

  it("allows owner to authorize a registrar and update custody stage without mutating digest", async function () {
    const { contract, registrar } = await deployFixture();
    const batchCode = "HC-2026-1005";
    const digest = sha256Bytes32("HC-2026-1005|Jamun|10.0");

    await contract.setRegistrar(registrar.address, true);
    await contract.connect(registrar).anchorBatch(batchCode, digest);
    await contract.connect(registrar).updateCustodyStage(batchCode, 2, "Bottled at facility");

    const [exists, matches, storedDigest, , , stage] = await contract.verifyBatch(
      batchCode,
      digest
    );
    expect(exists).to.equal(true);
    expect(matches).to.equal(true);
    expect(storedDigest).to.equal(digest);
    expect(stage).to.equal(2n); // Bottled
  });
});
