import { x25519 } from '@noble/curves/ed25519.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import type {
  DecryptedEnvelopeContent,
  LocalDeviceSecrets,
  OneTimePrekeySecrets,
  RatchetSessionState,
  RemoteDeviceBundle,
  SealedInnerPayload,
  SealedSenderEnvelope,
  SignedPrekeySecrets,
  UserIdentitySecrets,
  UserPublicKeyBundle,
} from '../types/protocol';
import {
  concatBytes,
  decryptRawAesGcm,
  encryptRawAesGcm,
  fromBase64,
  hkdfSha256,
  sha256Hex,
  signEd25519Message,
  toBase64,
  verifyDeviceCertificate,
  verifyEd25519Message,
  verifySignedPrekey,
} from './pqIdentity';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

const PQ_REKEY_INTERVAL = 12; // Re-encapsulate ML-KEM-768 every 12 ratchet messages
const MAX_SKIPPED_KEYS = 64;

async function kdfChainStep(
  chainKey: Uint8Array
): Promise<{ nextChainKey: Uint8Array<ArrayBuffer>; messageKey: Uint8Array<ArrayBuffer> }> {
  const nextChainKey = await hkdfSha256(
    chainKey,
    encoder.encode('mv-chain-salt'),
    'meshvault-v2/chain-next',
    32
  );
  const messageKey = await hkdfSha256(
    chainKey,
    encoder.encode('mv-msg-salt'),
    'meshvault-v2/msg-key',
    32
  );
  return { nextChainKey, messageKey };
}

async function kdfRootRatchet(
  rootKey: Uint8Array,
  dhSecret: Uint8Array,
  pqSecret?: Uint8Array
): Promise<{ newRootKey: Uint8Array<ArrayBuffer>; newChainKey: Uint8Array<ArrayBuffer> }> {
  const ikm = pqSecret ? concatBytes(dhSecret, pqSecret) : dhSecret;
  const derived = await hkdfSha256(ikm, rootKey, 'meshvault-v2/root-ratchet', 64);
  return {
    newRootKey: derived.slice(0, 32) as Uint8Array<ArrayBuffer>,
    newChainKey: derived.slice(32, 64) as Uint8Array<ArrayBuffer>,
  };
}

export async function computeSenderMailboxTag(
  senderMailboxId: string,
  recipientMailboxId: string
): Promise<string> {
  const hex = await sha256Hex(`mv-tag-v2:${senderMailboxId}:${recipientMailboxId}`);
  return hex.slice(0, 32);
}

function buildInnerPayload(
  identity: UserIdentitySecrets,
  localDevice: LocalDeviceSecrets,
  content: DecryptedEnvelopeContent
): SealedInnerPayload {
  const canonical = JSON.stringify(content);
  const signature = signEd25519Message(
    `meshvault-content-v2:${localDevice.mailboxId}:${canonical}`,
    localDevice.ed25519SecretKey
  );

  return {
    senderUserId: identity.userId,
    senderHandle: identity.handle,
    senderRelayUrl: identity.homeRelayUrl,
    senderDisplayName: identity.displayName,
    senderUserPublicKeys: {
      ed25519PublicKey: identity.ed25519PublicKey,
      mlDsa65PublicKey: identity.mlDsa65PublicKey,
    },
    senderDeviceCert: localDevice.cert,
    senderMailboxId: localDevice.mailboxId,
    senderDeliveryToken: identity.accessKey,
    signature,
    content,
  };
}

async function verifyInnerPayload(inner: SealedInnerPayload): Promise<boolean> {
  if (!inner || !inner.senderDeviceCert || !inner.senderUserPublicKeys || !inner.content) {
    return false;
  }
  const certOk = await verifyDeviceCertificate(inner.senderDeviceCert, inner.senderUserPublicKeys);
  if (!certOk) return false;
  if (inner.senderDeviceCert.mailboxId !== inner.senderMailboxId) return false;

  const canonical = JSON.stringify(inner.content);
  return verifyEd25519Message(
    `meshvault-content-v2:${inner.senderMailboxId}:${canonical}`,
    inner.signature,
    inner.senderDeviceCert.ed25519PublicKey
  );
}

/**
 * Asynchronous PQXDH Initiation:
 * Encrypts a message to a recipient device even when the recipient's phone is locked or powered off.
 * Verifies the recipient's Ed25519 + ML-DSA-65 device cert and Signed Prekey before encapsulating.
 */
export async function sealPqxdhInitEnvelope(params: {
  identity: UserIdentitySecrets;
  localDevice: LocalDeviceSecrets;
  recipientUserKeys: UserPublicKeyBundle;
  recipientBundle: RemoteDeviceBundle;
  content: DecryptedEnvelopeContent;
}): Promise<{ envelope: SealedSenderEnvelope; session: RatchetSessionState }> {
  const { identity, localDevice, recipientUserKeys, recipientBundle, content } = params;

  // 1. Verify recipient's post-quantum device certificate & signed prekey
  const certOk = await verifyDeviceCertificate(recipientBundle.device, recipientUserKeys);
  if (!certOk) {
    throw new Error('Recipient device certificate failed Ed25519 + ML-DSA-65 verification.');
  }
  const spkOk = verifySignedPrekey(
    recipientBundle.signedPrekey,
    recipientBundle.device.ed25519PublicKey
  );
  if (!spkOk) {
    throw new Error('Recipient signed prekey signature verification failed.');
  }

  // 2. Hybrid Classical (X25519) + Post-Quantum (ML-KEM-768) encapsulation
  const ephX = x25519.keygen();
  const dhSpk = x25519.getSharedSecret(
    ephX.secretKey,
    fromBase64(recipientBundle.signedPrekey.x25519PublicKey)
  );
  const kemSpk = ml_kem768.encapsulate(
    fromBase64(recipientBundle.signedPrekey.mlKem768PublicKey)
  );

  const secrets: Uint8Array[] = [dhSpk, kemSpk.sharedSecret];
  let otpkId: string | undefined;
  let otpkKemCt: string | undefined;

  if (recipientBundle.oneTimePrekey) {
    const dhOtpk = x25519.getSharedSecret(
      ephX.secretKey,
      fromBase64(recipientBundle.oneTimePrekey.x25519PublicKey)
    );
    const kemOtpk = ml_kem768.encapsulate(
      fromBase64(recipientBundle.oneTimePrekey.mlKem768PublicKey)
    );
    secrets.push(dhOtpk, kemOtpk.sharedSecret);
    otpkId = recipientBundle.oneTimePrekey.keyId;
    otpkKemCt = toBase64(kemOtpk.cipherText);
  }

  const masterIkm = concatBytes(...secrets);
  const salt = encoder.encode(`meshvault-pqxdh-v2:${recipientBundle.mailboxId}`);
  const derived = await hkdfSha256(masterIkm, salt, 'meshvault-v2/pqxdh-root', 96);
  const rootKey = derived.slice(0, 32);
  const initSendChain = derived.slice(32, 64);
  const initRecvChain = derived.slice(64, 96);

  const { nextChainKey, messageKey } = await kdfChainStep(initSendChain);

  const inner = buildInnerPayload(identity, localDevice, content);
  const encrypted = await encryptRawAesGcm(messageKey, encoder.encode(JSON.stringify(inner)));

  const localRatchetDh = x25519.keygen();
  const session: RatchetSessionState = {
    peerMailboxId: recipientBundle.mailboxId,
    peerUserId: recipientBundle.device.userId,
    rootKeyB64: toBase64(rootKey),
    sendChainKeyB64: toBase64(nextChainKey),
    recvChainKeyB64: toBase64(initRecvChain),
    sendCount: 1,
    recvCount: 0,
    localDhPublicKey: toBase64(localRatchetDh.publicKey),
    localDhSecretKey: toBase64(localRatchetDh.secretKey),
    remoteDhPublicKey: recipientBundle.signedPrekey.x25519PublicKey,
    remoteKemPublicKey: recipientBundle.device.mlKem768PublicKey,
    pqStepsSinceRekey: 0,
    skippedKeys: {},
    updatedAt: Date.now(),
  };

  const envelope: SealedSenderEnvelope = {
    v: 2,
    mode: 'pqxdh_init',
    ephX25519Pub: toBase64(ephX.publicKey),
    spkId: recipientBundle.signedPrekey.keyId,
    spkKemCt: toBase64(kemSpk.cipherText),
    otpkId,
    otpkKemCt,
    dhPub: session.localDhPublicKey,
    msgNum: 0,
    nonce: encrypted.nonce,
    ciphertext: encrypted.ciphertext,
  };

  return { envelope, session };
}

/**
 * Subsequent Message Encryption via Double Ratchet + Periodic ML-KEM-768 Post-Compromise Re-Keying.
 */
export async function sealRatchetEnvelope(params: {
  identity: UserIdentitySecrets;
  localDevice: LocalDeviceSecrets;
  session: RatchetSessionState;
  content: DecryptedEnvelopeContent;
}): Promise<{ envelope: SealedSenderEnvelope; session: RatchetSessionState }> {
  const { identity, localDevice, content } = params;
  const nextSession: RatchetSessionState = {
    ...params.session,
    skippedKeys: { ...params.session.skippedKeys },
  };

  let pqRekeyCt: string | undefined;

  // Periodic Post-Quantum Post-Compromise Security ratchet step
  if (nextSession.pqStepsSinceRekey >= PQ_REKEY_INTERVAL && nextSession.remoteKemPublicKey) {
    const freshDh = x25519.keygen();
    const dhSecret = x25519.getSharedSecret(
      freshDh.secretKey,
      fromBase64(nextSession.remoteDhPublicKey)
    );
    const pqEnc = ml_kem768.encapsulate(fromBase64(nextSession.remoteKemPublicKey));
    const { newRootKey, newChainKey } = await kdfRootRatchet(
      fromBase64(nextSession.rootKeyB64),
      dhSecret,
      pqEnc.sharedSecret
    );
    nextSession.rootKeyB64 = toBase64(newRootKey);
    nextSession.sendChainKeyB64 = toBase64(newChainKey);
    nextSession.localDhPublicKey = toBase64(freshDh.publicKey);
    nextSession.localDhSecretKey = toBase64(freshDh.secretKey);
    nextSession.sendCount = 0;
    nextSession.pqStepsSinceRekey = 0;
    pqRekeyCt = toBase64(pqEnc.cipherText);
  }

  const msgNum = nextSession.sendCount;
  const { nextChainKey, messageKey } = await kdfChainStep(fromBase64(nextSession.sendChainKeyB64));
  nextSession.sendChainKeyB64 = toBase64(nextChainKey);
  nextSession.sendCount = msgNum + 1;
  nextSession.pqStepsSinceRekey += 1;
  nextSession.updatedAt = Date.now();

  const inner = buildInnerPayload(identity, localDevice, content);
  const encrypted = await encryptRawAesGcm(messageKey, encoder.encode(JSON.stringify(inner)));
  const senderMailboxTag = await computeSenderMailboxTag(
    localDevice.mailboxId,
    nextSession.peerMailboxId
  );

  const envelope: SealedSenderEnvelope = {
    v: 2,
    mode: 'ratchet',
    senderMailboxTag,
    dhPub: nextSession.localDhPublicKey,
    msgNum,
    pqRekeyCt,
    nonce: encrypted.nonce,
    ciphertext: encrypted.ciphertext,
  };

  return { envelope, session: nextSession };
}

/**
 * Unseal an incoming SealedSenderEnvelope (either PQXDH Init or Double Ratchet).
 * Returns the authenticated SealedInnerPayload, updated session, and optional consumed one-time prekey ID.
 */
export async function unsealEnvelope(params: {
  localDevice: LocalDeviceSecrets;
  envelope: SealedSenderEnvelope;
  findSignedPrekey: (keyId: string) => Promise<SignedPrekeySecrets | undefined>;
  findOneTimePrekey: (keyId: string) => Promise<OneTimePrekeySecrets | undefined>;
  findSessionByTag: (tag: string) => Promise<RatchetSessionState | undefined>;
}): Promise<{
  inner: SealedInnerPayload;
  session: RatchetSessionState;
  consumedOtpkId?: string;
}> {
  const { localDevice, envelope, findSignedPrekey, findOneTimePrekey, findSessionByTag } = params;

  if (envelope.mode === 'pqxdh_init') {
    if (!envelope.ephX25519Pub || !envelope.spkId || !envelope.spkKemCt) {
      throw new Error('Malformed PQXDH init envelope.');
    }
    const spk = await findSignedPrekey(envelope.spkId);
    if (!spk) {
      throw new Error(`Signed prekey ${envelope.spkId} not found locally.`);
    }

    const dhSpk = x25519.getSharedSecret(
      fromBase64(spk.x25519SecretKey),
      fromBase64(envelope.ephX25519Pub)
    );
    const kemSpkSs = ml_kem768.decapsulate(
      fromBase64(envelope.spkKemCt),
      fromBase64(spk.mlKem768SecretKey)
    );

    const secrets: Uint8Array[] = [dhSpk, kemSpkSs];
    let consumedOtpkId: string | undefined;

    if (envelope.otpkId && envelope.otpkKemCt) {
      const otpk = await findOneTimePrekey(envelope.otpkId);
      if (!otpk) {
        throw new Error(`One-time prekey ${envelope.otpkId} already consumed or missing.`);
      }
      const dhOtpk = x25519.getSharedSecret(
        fromBase64(otpk.x25519SecretKey),
        fromBase64(envelope.ephX25519Pub)
      );
      const kemOtpkSs = ml_kem768.decapsulate(
        fromBase64(envelope.otpkKemCt),
        fromBase64(otpk.mlKem768SecretKey)
      );
      secrets.push(dhOtpk, kemOtpkSs);
      consumedOtpkId = otpk.keyId;
    }

    const masterIkm = concatBytes(...secrets);
    const salt = encoder.encode(`meshvault-pqxdh-v2:${localDevice.mailboxId}`);
    const derived = await hkdfSha256(masterIkm, salt, 'meshvault-v2/pqxdh-root', 96);
    const rootKey = derived.slice(0, 32);
    // Note: initiator's sendChain is responder's recvChain, and initiator's recvChain is responder's sendChain
    const initRecvChain = derived.slice(32, 64);
    const initSendChain = derived.slice(64, 96);

    const { nextChainKey, messageKey } = await kdfChainStep(initRecvChain);
    const plainBytes = await decryptRawAesGcm(messageKey, {
      nonce: envelope.nonce,
      ciphertext: envelope.ciphertext,
    });
    const inner = JSON.parse(decoder.decode(plainBytes)) as SealedInnerPayload;

    const ok = await verifyInnerPayload(inner);
    if (!ok) {
      throw new Error('Sender certificate or signature verification failed on PQXDH init.');
    }

    const session: RatchetSessionState = {
      peerMailboxId: inner.senderMailboxId,
      peerUserId: inner.senderUserId,
      rootKeyB64: toBase64(rootKey),
      sendChainKeyB64: toBase64(initSendChain),
      recvChainKeyB64: toBase64(nextChainKey),
      sendCount: 0,
      recvCount: 1,
      localDhPublicKey: spk.x25519PublicKey,
      localDhSecretKey: spk.x25519SecretKey,
      remoteDhPublicKey: envelope.dhPub || envelope.ephX25519Pub,
      remoteKemPublicKey: inner.senderDeviceCert.mlKem768PublicKey,
      pqStepsSinceRekey: 0,
      skippedKeys: {},
      updatedAt: Date.now(),
    };

    return { inner, session, consumedOtpkId };
  }

  // --- Ratchet Mode ---
  if (!envelope.senderMailboxTag || typeof envelope.msgNum !== 'number') {
    throw new Error('Malformed ratchet envelope.');
  }
  const existing = await findSessionByTag(envelope.senderMailboxTag);
  if (!existing) {
    throw new Error('No ratchet session found for incoming sender tag.');
  }

  const nextSession: RatchetSessionState = {
    ...existing,
    skippedKeys: { ...existing.skippedKeys },
  };

  const remoteDh = envelope.dhPub || nextSession.remoteDhPublicKey;
  const skipKeyId = `${remoteDh}:${envelope.msgNum}`;
  let messageKey: Uint8Array;

  if (nextSession.skippedKeys[skipKeyId]) {
    messageKey = fromBase64(nextSession.skippedKeys[skipKeyId]);
    delete nextSession.skippedKeys[skipKeyId];
  } else {
    // Check if peer performed a DH / PQ ratchet rekey step
    if (envelope.pqRekeyCt || (envelope.dhPub && envelope.dhPub !== nextSession.remoteDhPublicKey)) {
      const dhSecret = x25519.getSharedSecret(
        fromBase64(nextSession.localDhSecretKey),
        fromBase64(remoteDh)
      );
      const pqSecret = envelope.pqRekeyCt
        ? ml_kem768.decapsulate(
            fromBase64(envelope.pqRekeyCt),
            fromBase64(localDevice.mlKem768SecretKey)
          )
        : undefined;
      const { newRootKey, newChainKey } = await kdfRootRatchet(
        fromBase64(nextSession.rootKeyB64),
        dhSecret,
        pqSecret
      );
      nextSession.rootKeyB64 = toBase64(newRootKey);
      nextSession.recvChainKeyB64 = toBase64(newChainKey);
      nextSession.remoteDhPublicKey = remoteDh;
      nextSession.recvCount = 0;
    }

    if (envelope.msgNum < nextSession.recvCount) {
      throw new Error('Replay or expired ratchet message number.');
    }

    const gap = envelope.msgNum - nextSession.recvCount;
    if (gap > MAX_SKIPPED_KEYS) {
      throw new Error('Ratchet gap exceeded maximum skipped key window.');
    }

    let chainKey = fromBase64(nextSession.recvChainKeyB64);
    for (let n = nextSession.recvCount; n < envelope.msgNum; n++) {
      const step = await kdfChainStep(chainKey);
      chainKey = step.nextChainKey;
      nextSession.skippedKeys[`${remoteDh}:${n}`] = toBase64(step.messageKey);
    }

    const currentStep = await kdfChainStep(chainKey);
    nextSession.recvChainKeyB64 = toBase64(currentStep.nextChainKey);
    nextSession.recvCount = envelope.msgNum + 1;
    messageKey = currentStep.messageKey;
  }

  const plainBytes = await decryptRawAesGcm(messageKey, {
    nonce: envelope.nonce,
    ciphertext: envelope.ciphertext,
  });
  const inner = JSON.parse(decoder.decode(plainBytes)) as SealedInnerPayload;

  const ok = await verifyInnerPayload(inner);
  if (!ok) {
    throw new Error('Sender signature verification failed on ratchet message.');
  }

  // Prune skipped keys map if large
  const skippedEntries = Object.keys(nextSession.skippedKeys);
  if (skippedEntries.length > MAX_SKIPPED_KEYS) {
    for (const oldKey of skippedEntries.slice(0, skippedEntries.length - MAX_SKIPPED_KEYS)) {
      delete nextSession.skippedKeys[oldKey];
    }
  }
  nextSession.updatedAt = Date.now();

  return { inner, session: nextSession };
}
