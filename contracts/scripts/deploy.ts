import { ethers } from "hardhat";

async function main() {
  const [deployer] = await ethers.getSigners();
  const network = await ethers.provider.getNetwork();

  console.log("Deploying HoneyChainProvenance...");
  console.log("Deployer:", deployer.address);
  console.log("Network:", network.name, "Chain ID:", network.chainId.toString());

  const Factory = await ethers.getContractFactory("HoneyChainProvenance");
  const contract = await Factory.deploy();
  await contract.waitForDeployment();

  const address = await contract.getAddress();
  console.log("HoneyChainProvenance deployed to:", address);
  console.log(`Set BLOCKCHAIN_CONTRACT_ADDRESS=${address}`);
  console.log(`Set BLOCKCHAIN_CHAIN_ID=${network.chainId.toString()}`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
