import admin from 'firebase-admin';
import fs from 'fs';
import path from 'path';
import { config } from '../config';

let adminApp: admin.app.App | null = null;

/**
 * Resolves relative FIREBASE_SERVICE_ACCOUNT_KEY paths against the server root directory
 * (`server/`) rather than `process.cwd()`, while preserving absolute paths.
 */
export function resolveServiceAccountPath(rawPath: string): string {
  const trimmed = (rawPath || '').trim();
  if (!trimmed) return '';
  if (path.isAbsolute(trimmed)) return trimmed;
  return path.resolve(__dirname, '../..', trimmed);
}

export function parseServiceAccountJson(rawJson: string): admin.ServiceAccount {
  const trimmed = (rawJson || '').trim();
  if (!trimmed) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is empty.');
  }

  let jsonText = trimmed;
  if (!trimmed.startsWith('{')) {
    try {
      jsonText = Buffer.from(trimmed, 'base64').toString('utf-8');
    } catch {
      throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is neither valid JSON nor base64-encoded JSON.');
    }
  }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON contains invalid JSON.');
  }

  if (!parsed || typeof parsed !== 'object' || !parsed.private_key || !parsed.client_email) {
    throw new Error('FIREBASE_SERVICE_ACCOUNT_JSON is missing required fields (client_email, private_key).');
  }

  if (typeof parsed.private_key === 'string') {
    parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
  }

  return parsed as admin.ServiceAccount;
}

export function getFirebaseAdmin(): admin.app.App {
  if (adminApp) return adminApp;

  if (admin.apps.length > 0) {
    adminApp = admin.apps[0]!;
    return adminApp;
  }

  if (config.serviceAccountJson) {
    const serviceAccount = parseServiceAccountJson(config.serviceAccountJson);
    adminApp = admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      projectId: config.firebaseProjectId || (serviceAccount as any).project_id,
    });
    console.log(`[Firebase Admin] Initialized from FIREBASE_SERVICE_ACCOUNT_JSON for ${config.firebaseProjectId}`);
    return adminApp;
  }

  const resolvedServiceAccountPath = resolveServiceAccountPath(config.serviceAccountPath);

  if (resolvedServiceAccountPath) {
    if (!fs.existsSync(resolvedServiceAccountPath)) {
      throw new Error(`FIREBASE_SERVICE_ACCOUNT_KEY file not found at resolved path: ${resolvedServiceAccountPath}`);
    }
    const serviceAccount = JSON.parse(fs.readFileSync(resolvedServiceAccountPath, 'utf-8'));
    adminApp = admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
      projectId: config.firebaseProjectId,
    });
    console.log(`[Firebase Admin] Initialized with Service Account file for ${config.firebaseProjectId}`);
    return adminApp;
  }

  if (config.isProduction && !config.allowMock) {
    throw new Error(
      'Missing Firebase Admin credentials in production. Set FIREBASE_SERVICE_ACCOUNT_JSON (or FIREBASE_SERVICE_ACCOUNT_KEY).'
    );
  }

  adminApp = admin.initializeApp({
    projectId: config.firebaseProjectId,
  });
  console.log(`[Firebase Admin] Initialized with Project ID: ${config.firebaseProjectId}`);
  return adminApp;
}

export async function verifyAuthToken(idToken: string): Promise<{ uid: string; email?: string; phone_number?: string }> {
  if (!idToken || typeof idToken !== 'string') {
    throw new Error('Missing authentication token.');
  }

  // Handle local development/demo tokens only outside production
  if (!config.isProduction && (idToken.startsWith('mock_') || idToken.startsWith('demo_'))) {
    const parts = idToken.split('_');
    const uid = parts[1] || 'beekeeper_demo';
    return {
      uid,
      phone_number: '+919876543210',
    };
  }

  try {
    const app = getFirebaseAdmin();
    const decoded = await app.auth().verifyIdToken(idToken);
    return {
      uid: decoded.uid,
      email: decoded.email,
      phone_number: decoded.phone_number,
    };
  } catch (err: any) {
    // If running in development without a service account private key, support graceful local decoding
    if (process.env.NODE_ENV !== 'production' && idToken.includes('.')) {
      try {
        const payloadBase64 = idToken.split('.')[1];
        const payload = JSON.parse(Buffer.from(payloadBase64, 'base64').toString('utf-8'));
        if (payload?.user_id || payload?.sub) {
          return {
            uid: payload.user_id || payload.sub,
            email: payload.email,
            phone_number: payload.phone_number,
          };
        }
      } catch (_) {}
    }
    throw new Error(`Token verification failed: ${err.message}`);
  }
}

export function getAdminFirestore(): admin.firestore.Firestore {
  return getFirebaseAdmin().firestore();
}

