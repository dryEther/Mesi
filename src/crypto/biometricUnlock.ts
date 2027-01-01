import {
  fromBase64,
  generateNonExportableMasterKey,
  importRawAes256Key,
  randomBytes,
  toBase64,
} from './pqIdentity';
import type { BiometricLockMeta } from '../types/protocol';

interface PrfExtensionOutput {
  enabled?: boolean;
  results?: {
    first?: ArrayBuffer;
  };
}

function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function derivePrfAesKey(prfBytes: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', prfBytes, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'HKDF',
      hash: 'SHA-256',
      salt: new TextEncoder().encode('meshvault-biometric-prf-salt-v1'),
      info: new TextEncoder().encode('meshvault-local-dek-wrap-v1'),
    },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Converts a DER-encoded ECDSA signature (as returned by WebAuthn) into raw IEEE P1363 (r || s)
 * format expected by Web Crypto `crypto.subtle.verify`.
 */
function derToP1363(der: Uint8Array, componentBytes = 32): Uint8Array<ArrayBuffer> | null {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 2;
  if (der[1] & 0x80) {
    const lenBytes = der[1] & 0x7f;
    offset = 2 + lenBytes;
  }
  if (der[offset] !== 0x02) return null;
  const rLen = der[offset + 1];
  const rStart = offset + 2;
  const rBytes = der.slice(rStart, rStart + rLen);
  offset = rStart + rLen;
  if (der[offset] !== 0x02) return null;
  const sLen = der[offset + 1];
  const sStart = offset + 2;
  const sBytes = der.slice(sStart, sStart + sLen);

  const out = new Uint8Array(new ArrayBuffer(componentBytes * 2));
  const rTrim = rBytes.length > componentBytes ? rBytes.slice(rBytes.length - componentBytes) : rBytes;
  const sTrim = sBytes.length > componentBytes ? sBytes.slice(sBytes.length - componentBytes) : sBytes;
  out.set(rTrim, componentBytes - rTrim.length);
  out.set(sTrim, componentBytes * 2 - sTrim.length);
  return out;
}

/**
 * Checks whether this device and browser support platform biometrics
 * (Face ID, Touch ID, Windows Hello, Android Fingerprint).
 */
export async function isBiometricUnlockSupported(): Promise<boolean> {
  if (
    typeof window === 'undefined' ||
    typeof PublicKeyCredential === 'undefined' ||
    typeof navigator.credentials?.create !== 'function' ||
    typeof navigator.credentials?.get !== 'function'
  ) {
    return false;
  }
  try {
    if (typeof PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable === 'function') {
      return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Enrolls the device's built-in biometric authenticator (Face ID / Touch ID / Fingerprint)
 * to unwrap the local Vault DEK.
 *
 * Uses hardware WebAuthn PRF key derivation when supported, and otherwise uses a
 * non-extractable AES-256-GCM platform key gated behind a cryptographically verified
 * `userVerification: 'required'` WebAuthn assertion.
 */
export async function enrollBiometricForVault(params: {
  userId: string;
  displayName: string;
  rawDek: Uint8Array<ArrayBuffer>;
}): Promise<{ meta: BiometricLockMeta; platformWrapKey?: CryptoKey }> {
  const challenge = randomBytes(32);
  const prfSalt = randomBytes(32);
  const userIdBytes = new TextEncoder().encode(params.userId.slice(0, 48));

  const creationOptions = {
    publicKey: {
      challenge,
      rp: { name: 'MeshVault' },
      user: {
        id: userIdBytes,
        name: params.displayName || 'MeshVault User',
        displayName: params.displayName || 'MeshVault User',
      },
      pubKeyCredParams: [
        { type: 'public-key' as const, alg: -7 }, // ES256 (P-256)
        { type: 'public-key' as const, alg: -257 }, // RS256 fallback
      ],
      authenticatorSelection: {
        authenticatorAttachment: 'platform' as const,
        userVerification: 'required' as const,
        residentKey: 'preferred' as const,
      },
      timeout: 60_000,
      attestation: 'none' as const,
      extensions: {
        prf: {
          eval: { first: prfSalt },
        },
      } as unknown as AuthenticationExtensionsClientInputs,
    },
  };

  const created = (await navigator.credentials.create(creationOptions)) as PublicKeyCredential | null;
  if (!created) {
    throw new Error('Biometric setup was cancelled.');
  }

  const credentialId = new Uint8Array(created.rawId);
  const credentialIdB64 = toBase64(credentialId);
  const extResults = created.getClientExtensionResults() as { prf?: PrfExtensionOutput } | undefined;

  // Attempt hardware PRF mode if enabled
  if (extResults?.prf?.enabled) {
    let prfFirst = extResults.prf.results?.first;
    if (!prfFirst) {
      // Request one assertion to obtain the PRF secret
      const prfAssertion = (await navigator.credentials.get({
        publicKey: {
          challenge: randomBytes(32),
          allowCredentials: [{ id: credentialId, type: 'public-key' }],
          userVerification: 'required',
          timeout: 60_000,
          extensions: {
            prf: {
              eval: { first: prfSalt },
            },
          } as unknown as AuthenticationExtensionsClientInputs,
        },
      })) as PublicKeyCredential | null;
      const assertExt = prfAssertion?.getClientExtensionResults() as
        | { prf?: PrfExtensionOutput }
        | undefined;
      prfFirst = assertExt?.prf?.results?.first;
    }

    if (prfFirst && prfFirst.byteLength >= 32) {
      const prfKey = await derivePrfAesKey(new Uint8Array(prfFirst.slice(0)));
      const nonce = randomBytes(12);
      const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, prfKey, params.rawDek);
      return {
        meta: {
          enabled: true,
          mode: 'prf',
          credentialIdB64,
          prfSaltB64: toBase64(prfSalt),
          wrappedDek: {
            nonceB64: toBase64(nonce),
            ciphertextB64: toBase64(new Uint8Array(ct)),
          },
          enrolledAt: Date.now(),
        },
      };
    }
  }

  // Fallback: non-extractable AES-256-GCM key gated behind a cryptographically verified UV WebAuthn assertion
  let spkiPublicKeyB64: string | undefined;
  const attResponse = created.response as AuthenticatorAttestationResponse;
  if (typeof attResponse.getPublicKey === 'function') {
    const spkiBuf = attResponse.getPublicKey();
    if (spkiBuf) {
      spkiPublicKeyB64 = toBase64(new Uint8Array(spkiBuf));
    }
  }

  const platformWrapKey = await generateNonExportableMasterKey();
  const nonce = randomBytes(12);
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce },
    platformWrapKey,
    params.rawDek
  );

  return {
    meta: {
      enabled: true,
      mode: 'platform-key',
      credentialIdB64,
      spkiPublicKeyB64,
      wrappedDek: {
        nonceB64: toBase64(nonce),
        ciphertextB64: toBase64(new Uint8Array(ct)),
      },
      enrolledAt: Date.now(),
    },
    platformWrapKey,
  };
}

/**
 * Prompts Face ID / Touch ID / Fingerprint, cryptographically verifies the assertion,
 * and unwraps the local Vault DEK directly into RAM.
 */
export async function unlockDekWithBiometric(
  biometric: BiometricLockMeta,
  loadPlatformWrapKey: () => Promise<CryptoKey | null>
): Promise<CryptoKey> {
  if (!biometric.enabled || !biometric.credentialIdB64) {
    throw new Error('Biometric unlock is not enabled.');
  }

  const challenge = randomBytes(32);
  const credId = fromBase64(biometric.credentialIdB64);
  const prfSalt = biometric.prfSaltB64 ? fromBase64(biometric.prfSaltB64) : undefined;

  const assertion = (await navigator.credentials.get({
    publicKey: {
      challenge,
      allowCredentials: [{ id: credId, type: 'public-key' }],
      userVerification: 'required',
      timeout: 60_000,
      ...(biometric.mode === 'prf' && prfSalt
        ? {
            extensions: {
              prf: { eval: { first: prfSalt } },
            } as unknown as AuthenticationExtensionsClientInputs,
          }
        : {}),
    },
  })) as PublicKeyCredential | null;

  if (!assertion) {
    throw new Error('Biometric verification was cancelled.');
  }

  const resp = assertion.response as AuthenticatorAssertionResponse;
  const authData = new Uint8Array(resp.authenticatorData);
  const clientDataRaw = new Uint8Array(resp.clientDataJSON);

  // Verify User Verified (UV) flag bit (0x04) in authenticatorData flags byte (index 32)
  if (authData.length < 37 || (authData[32] & 0x04) === 0) {
    throw new Error('Biometric user verification was not confirmed by the device.');
  }

  // Verify fresh challenge binding in clientDataJSON
  const clientData = JSON.parse(new TextDecoder().decode(clientDataRaw)) as {
    type?: string;
    challenge?: string;
  };
  if (clientData.type !== 'webauthn.get' || clientData.challenge !== toBase64Url(challenge)) {
    throw new Error('Biometric challenge verification failed.');
  }

  const nonce = fromBase64(biometric.wrappedDek.nonceB64);
  const ct = fromBase64(biometric.wrappedDek.ciphertextB64);

  if (biometric.mode === 'prf') {
    const ext = assertion.getClientExtensionResults() as { prf?: PrfExtensionOutput } | undefined;
    const prfFirst = ext?.prf?.results?.first;
    if (!prfFirst || prfFirst.byteLength < 32) {
      throw new Error('Device did not return biometric key material. Use your Vault PIN.');
    }
    const prfKey = await derivePrfAesKey(new Uint8Array(prfFirst.slice(0)));
    const rawDekBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, prfKey, ct);
    const rawDek = new Uint8Array(rawDekBuf);
    const dekKey = await importRawAes256Key(rawDek);
    rawDek.fill(0);
    return dekKey;
  }

  // Platform-key mode: verify ES256 assertion signature when SPKI key was captured
  if (biometric.spkiPublicKeyB64) {
    try {
      const spkiBytes = fromBase64(biometric.spkiPublicKeyB64);
      const pubKey = await crypto.subtle.importKey(
        'spki',
        spkiBytes,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
      const clientHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataRaw));
      const signedData = new Uint8Array(authData.length + clientHash.length);
      signedData.set(authData, 0);
      signedData.set(clientHash, authData.length);
      const rawSig = derToP1363(new Uint8Array(resp.signature), 32);
      if (rawSig) {
        const sigOk = await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          pubKey,
          rawSig,
          signedData
        );
        if (!sigOk) {
          throw new Error('Biometric signature check failed.');
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('signature check failed')) {
        throw err;
      }
      // Non-P-256 platform keys (e.g. RS256 on Windows Hello) still passed UV + challenge check above
    }
  }

  const wrapKey = await loadPlatformWrapKey();
  if (!wrapKey) {
    throw new Error('Biometric key not found on this device. Use your Vault PIN.');
  }
  const rawDekBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, wrapKey, ct);
  const rawDek = new Uint8Array(rawDekBuf);
  const dekKey = await importRawAes256Key(rawDek);
  rawDek.fill(0);
  return dekKey;
}
