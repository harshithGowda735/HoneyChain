import { HardhatUserConfig } from "hardhat/config";
import "@nomicfoundation/hardhat-toolbox";
import * as dotenv from "dotenv";
import * as path from "path";

dotenv.config({ path: path.resolve(__dirname, "../server/.env") });
dotenv.config();

const rpcUrl = process.env.BLOCKCHAIN_RPC_URL || "";
const privateKey = process.env.BLOCKCHAIN_PRIVATE_KEY || "";

const config: HardhatUserConfig = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: {
        enabled: true,
        runs: 200,
      },
    },
  },
  networks: {
    hardhat: {
      chainId: 31337,
    },
    localhost: {
      url: "http://127.0.0.1:8545",
      chainId: 31337,
    },
    ...(rpcUrl && privateKey
      ? {
          polygonAmoy: {
            url: rpcUrl,
            accounts: [privateKey],
            chainId: 80002,
          },
          sepolia: {
            url: rpcUrl,
            accounts: [privateKey],
            chainId: 11155111,
          },
        }
      : {}),
  },
};

export default config;
