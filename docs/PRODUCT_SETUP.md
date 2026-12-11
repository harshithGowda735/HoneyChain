# HoneyChain — Blockchain, QR Provenance & ESP32 Telemetry Setup

## 1. Required Environment Variables

### Mobile App (`.env`)
- `EXPO_PUBLIC_FIREBASE_API_KEY`, `EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN`, `EXPO_PUBLIC_FIREBASE_PROJECT_ID`, `EXPO_PUBLIC_FIREBASE_STORAGE_BUCKET`, `EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID`, `EXPO_PUBLIC_FIREBASE_APP_ID`
- `EXPO_PUBLIC_API_URL=http://<YOUR_PC_LAN_IP>:3001`
- `EXPO_PUBLIC_ALLOW_DEMO_AUTH=false` (keep `false` in production; `true` enables dev demo OTP)

### Backend Server (`server/.env`)
- `PORT=3001`
- `GROQ_API_KEY` & `GEMINI_API_KEY` (Voice AI STT/LLM/Embeddings)
- `FIREBASE_PROJECT_ID` & `FIREBASE_SERVICE_ACCOUNT_KEY` (required for ESP32 Admin Firestore ingestion)
- `ESP32_API_KEY` (shared secret matching `DEVICE_API_KEY` in `firmware/esp32_telemetry/config.h`)
- `BLOCKCHAIN_RPC_URL` (e.g. `http://127.0.0.1:8545` for local Hardhat or Polygon Amoy RPC)
- `BLOCKCHAIN_PRIVATE_KEY` (registrar signer wallet; **never commit or use mainnet funds**)
- `BLOCKCHAIN_CONTRACT_ADDRESS` (deployed `HoneyChainProvenance` address)
- `BLOCKCHAIN_CHAIN_ID` (`31337` local Hardhat, `80002` Polygon Amoy)
- `BLOCKCHAIN_NETWORK_NAME` (e.g. `Local Hardhat EVM` or `Polygon Amoy`)

---

## 2. Smart Contract & Local Blockchain Setup

```powershell
cd contracts
npm install
npx hardhat test              # Runs Solidity unit tests
npx hardhat node              # Starts local EVM node on http://127.0.0.1:8545
```

In a second terminal:
```powershell
cd contracts
npx hardhat run scripts/deploy.ts --network localhost
```
Copy the printed `BLOCKCHAIN_CONTRACT_ADDRESS` and `BLOCKCHAIN_CHAIN_ID` into `server/.env`.

For Polygon Amoy testnet deployment (after setting `BLOCKCHAIN_RPC_URL` and `BLOCKCHAIN_PRIVATE_KEY` in `server/.env`):
```powershell
npx hardhat run scripts/deploy.ts --network polygonAmoy
```

---

## 3. QR Provenance Verification Flow
1. Creating a harvest batch (`createBatch` in `src/services/batchService.js`) computes the canonical provenance payload and calls `POST /api/blockchain/anchor` with the authenticated beekeeper's Firebase ID token.
2. The backend computes a deterministic SHA-256 `bytes32` digest (`server/src/services/provenanceHash.ts`), checks idempotency on `HoneyChainProvenance`, submits `anchorBatch(batchCode, contentDigest)`, waits for 1 confirmation, and returns `txHash`, `blockNumber`, `chainId`, and `contractAddress`.
3. Scanning a jar QR code (`QRScannerModal.jsx` → `PublicVerificationModal.jsx`) fetches `public_batches/{batchCode}` from Firestore and calls `POST /api/blockchain/verify` to recompute the SHA-256 digest and compare it against the on-chain contract, displaying `Verified`, `Data Modified / Mismatch`, `Anchor Not Found`, or `Verification Unavailable`.

---

## 4. ESP32 Telemetry API Contract
- Firmware: `firmware/esp32_telemetry/esp32_telemetry.ino` (DS18B20 temperature + HX711 load cell). Copy `config.example.h` to `config.h` (gitignored) and use HTTPS in production.
- Endpoint: `POST /api/telemetry/reading`
- Headers: `Content-Type: application/json`, `X-Device-Key: <ESP32_API_KEY>`
- Body: `{ "deviceId": "HC-ESP32-001", "temperature": 34.5, "weight": 21.4, "humidity": 62, "batteryLevel": 95 }`
- Responses: `201 Created` (persisted to `hives/{hiveId}/readings` + parent hive), `400` invalid payload, `401` unauthorized key, `404` unpaired `deviceId`, `409` duplicate/ambiguous device, `422` out-of-order timestamp.
