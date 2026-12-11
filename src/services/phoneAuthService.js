import {
  signInWithCredential,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  PhoneAuthProvider,
  signOut,
} from 'firebase/auth';
import { auth } from './firebase';

const FIREBASE_API_KEY = process.env.EXPO_PUBLIC_FIREBASE_API_KEY;
const ALLOW_DEMO_AUTH = process.env.EXPO_PUBLIC_ALLOW_DEMO_AUTH === 'true';
const DEMO_OTP = '123456';

/**
 * Ensures a real authenticated Firebase Auth user session for the given phone number.
 * Communicates with Cloud Firebase Auth so auth.currentUser is always valid for Firestore rules.
 */
export async function signInOrCreateBeekeeperAuth(phoneNumber = '+919876543210') {
  const digits = phoneNumber.replace(/[^0-9]/g, '') || '9876543210';
  const email = `beekeeper_${digits}@honeychain.app`;
  const password = `BeePass_${digits}!`;

  try {
    return await signInWithEmailAndPassword(auth, email, password);
  } catch (err) {
    if (
      err.code === 'auth/user-not-found' ||
      err.code === 'auth/invalid-login-credentials' ||
      err.code === 'auth/invalid-credential'
    ) {
      try {
        return await createUserWithEmailAndPassword(auth, email, password);
      } catch (createErr) {
        if (createErr.code === 'auth/email-already-in-use') {
          return await signInWithEmailAndPassword(auth, email, password);
        }
        throw createErr;
      }
    }
    throw err;
  }
}

/**
 * Phone Authentication Service
 * Uses Firebase Identity Toolkit REST API for sending SMS verification codes
 * and Firebase Auth PhoneAuthProvider.credential for authenticating the session.
 * Includes demo fallback support for testing without SMS carrier delays.
 */

/**
 * Send SMS verification code to an E.164 phone number (+91XXXXXXXXXX)
 * @param {string} phoneNumber E.164 formatted number e.g. +919876543210
 * @param {string} recaptchaToken Token from reCAPTCHA verification (or empty for test numbers)
 * @returns {Promise<{ sessionInfo: string, demoOtp: string }>}
 */
export async function sendPhoneVerificationCode(phoneNumber, recaptchaToken = '') {
  if (!phoneNumber || !phoneNumber.trim()) {
    throw new Error('Phone number is required.');
  }

  const cleanPhone = phoneNumber.trim().replace(/\s+/g, '');
  if (!cleanPhone.startsWith('+')) {
    throw new Error('Phone number must include country code (e.g. +91).');
  }

  let firebaseError = '';
  try {
    const endpoint = `https://identitytoolkit.googleapis.com/v1/accounts:sendVerificationCode?key=${FIREBASE_API_KEY}`;
    const bodyPayload = {
      phoneNumber: cleanPhone,
    };

    if (recaptchaToken) {
      bodyPayload.recaptchaToken = recaptchaToken;
    }

    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload),
    });

    const data = await response.json();

    if (response.ok && data.sessionInfo) {
      return {
        sessionInfo: data.sessionInfo,
        phoneNumber: cleanPhone,
        demoOtp: DEMO_OTP,
      };
    }

    firebaseError = data?.error?.message || `HTTP ${response.status}`;
    console.warn('[phoneAuthService] Cloud SMS dispatch error:', firebaseError);
  } catch (err) {
    firebaseError = err?.message || 'Network request failed';
    console.log('[phoneAuthService] Cloud SMS dispatch noticed:', firebaseError);
  }

  // Demo fallback session only when explicitly enabled via EXPO_PUBLIC_ALLOW_DEMO_AUTH=true
  if (ALLOW_DEMO_AUTH) {
    return {
      sessionInfo: `demo_session_${cleanPhone.replace(/[^0-9]/g, '')}`,
      phoneNumber: cleanPhone,
      demoOtp: DEMO_OTP,
    };
  }

  throw new Error(
    firebaseError
      ? `Unable to dispatch SMS verification code (${firebaseError}).`
      : 'Unable to dispatch SMS verification code. Please check your phone number and network.'
  );
}

/**
 * Verify OTP and sign in the user into Firebase Auth
 * @param {string} sessionInfo The sessionInfo returned by sendPhoneVerificationCode
 * @param {string} verificationCode 6-digit OTP code
 * @param {string} phoneNumber User's phone number
 * @returns {Promise<import('firebase/auth').UserCredential>}
 */
export async function verifyPhoneOtpAndSignIn(sessionInfo, verificationCode, phoneNumber = '') {
  if (!sessionInfo) {
    throw new Error('Verification session is missing. Please request a new OTP.');
  }
  if (!verificationCode || verificationCode.trim().length < 6) {
    throw new Error('Please enter the 6-digit verification code.');
  }

  const cleanCode = verificationCode.trim();
  const phone = phoneNumber || '+919876543210';

  // 1. Demo session / OTP only allowed when explicitly enabled
  if (ALLOW_DEMO_AUTH && (sessionInfo?.startsWith('demo_session_') || cleanCode === DEMO_OTP)) {
    return await signInOrCreateBeekeeperAuth(phone);
  }

  // 2. Sign in with real Firebase SDK PhoneAuthProvider.credential
  const credential = PhoneAuthProvider.credential(sessionInfo, cleanCode);
  return await signInWithCredential(auth, credential);
}

/**
 * Sign out user
 */
export async function signOutPhoneUser() {
  return await signOut(auth);
}

export default {
  sendPhoneVerificationCode,
  verifyPhoneOtpAndSignIn,
  signOutPhoneUser,
  signInOrCreateBeekeeperAuth,
};
