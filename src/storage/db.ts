import Dexie, { type Table } from 'dexie';
import type {
  DecryptedMessage,
  DecryptedMessageContent,
  DeviceRecord,
  EncryptedBlobPayload,
  FileRecord,
  LocalDeviceSecrets,
  MessageDeliveryStatus,
  MessageRecord,
  SettingRecord,
  UserIdentitySecrets,
  UserRecord,
} from '../types/protocol';
import {
  aesGcmDecryptBytes,
  aesGcmDecryptJson,
  aesGcmEncryptBytes,
  aesGcmEncryptJson,
  deriveMasterKeyFromPassphrase,
  fromBase64,
  generateNonExportableMasterKey,
  randomBytes,
  toBase64,
} from '../crypto/pqIdentity';

const ENV_DEFAULT_RELAY_URL =
  typeof import.meta !== 'undefined' &&
  typeof import.meta.env?.VITE_DEFAULT_RELAY_URL === 'string'
    ? import.meta.env.VITE_DEFAULT_RELAY_URL.trim()
    : '';

export const PLACEHOLDER_RELAY_URL = 'wss://meshvault-relay.workers.dev';
export const DEFAULT_RELAY_URL = ENV_DEFAULT_RELAY_URL || PLACEHOLDER_RELAY_URL;
export const HAS_CONFIGURED_DEFAULT_RELAY = Boolean(ENV_DEFAULT_RELAY_URL);

const KEY_MASTER_HANDLE = '__vault_master_key';
const KEY_PASSPHRASE_SALT = '__vault_passphrase_salt';
const KEY_PASSPHRASE_CHECK = '__vault_passphrase_check';
const KEY_IDENTITY_SECRETS = '__vault_identity_secrets';
const KEY_LOCAL_DEVICE = '__vault_local_device';

export class MeshVaultDatabase extends Dexie {
  users!: Table<UserRecord, string>;
  devices!: Table<DeviceRecord, string>;
  messages!: Table<MessageRecord, string>;
  files!: Table<FileRecord, string>;
  settings!: Table<SettingRecord, string>;

  constructor() {
    super('MeshVaultDB');
    this.version(1).stores({
      users: 'userId, displayName, isSelf, addedAt',
      devices: 'deviceId, userId, label, os, lastSeen, isOnline, publicKeyBundle',
      messages: 'msgId, chatUserId, senderUserId, senderDeviceId, timestamp, status, encryptedPayload',
      files: 'fileId, msgId, fileName, mimeType, size, encryptedBlob',
      settings: 'key, value',
    });
  }
}

export const db = new MeshVaultDatabase();

let activeMasterKey: CryptoKey | null = null;

/**
 * Initialize or unlock the AES-256-GCM Local Storage Master Key.
 * - Without passphrase: loads/creates a non-exportable CryptoKey handle inside IndexedDB.
 * - With passphrase: derives an AES-256-GCM key via PBKDF2-SHA256 (310k iterations).
 */
export async function ensureMasterKey(passphrase?: string): Promise<CryptoKey> {
  if (activeMasterKey && !passphrase) {
    return activeMasterKey;
  }

  const saltRow = await db.settings.get(KEY_PASSPHRASE_SALT);

  if (passphrase) {
    const salt = saltRow
      ? fromBase64(saltRow.value as string)
      : randomBytes(16);
    const derived = await deriveMasterKeyFromPassphrase(passphrase, salt);

    const checkRow = await db.settings.get(KEY_PASSPHRASE_CHECK);
    if (checkRow) {
      const verified = await aesGcmDecryptJson<{ magic: string }>(
        derived,
        checkRow.value as EncryptedBlobPayload
      );
      if (verified.magic !== 'meshvault-ok') {
        throw new Error('Incorrect local vault passphrase.');
      }
    } else {
      await db.settings.put({ key: KEY_PASSPHRASE_SALT, value: toBase64(salt) });
      const checkPayload = await aesGcmEncryptJson(derived, { magic: 'meshvault-ok' });
      await db.settings.put({ key: KEY_PASSPHRASE_CHECK, value: checkPayload });
    }
    activeMasterKey = derived;
    return derived;
  }

  if (saltRow) {
    throw new Error('PASSPHRASE_REQUIRED');
  }

  const existingHandle = await db.settings.get(KEY_MASTER_HANDLE);
  if (existingHandle?.value instanceof CryptoKey) {
    activeMasterKey = existingHandle.value;
    return activeMasterKey;
  }

  const freshKey = await generateNonExportableMasterKey();
  await db.settings.put({ key: KEY_MASTER_HANDLE, value: freshKey });
  activeMasterKey = freshKey;
  return freshKey;
}

export async function isPassphraseProtected(): Promise<boolean> {
  const row = await db.settings.get(KEY_PASSPHRASE_SALT);
  return Boolean(row);
}

export async function hasInitializedVault(): Promise<boolean> {
  const idRow = await db.settings.get(KEY_IDENTITY_SECRETS);
  const devRow = await db.settings.get(KEY_LOCAL_DEVICE);
  return Boolean(idRow && devRow);
}

/** Identity & Local Device Encrypted Persistence */
export async function saveLocalVaultIdentity(
  identity: UserIdentitySecrets,
  localDevice: LocalDeviceSecrets,
  passphrase?: string
): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    void navigator.storage.persist().catch(() => {});
  }
  const key = await ensureMasterKey(passphrase);
  const encId = await aesGcmEncryptJson(key, identity);
  const encDev = await aesGcmEncryptJson(key, localDevice);

  await db.transaction('rw', [db.settings, db.users, db.devices], async () => {
    await db.settings.put({ key: KEY_IDENTITY_SECRETS, value: encId });
    await db.settings.put({ key: KEY_LOCAL_DEVICE, value: encDev });

    await db.users.put({
      userId: identity.userId,
      displayName: identity.displayName,
      isSelf: true,
      addedAt: identity.createdAt,
      publicKeys: {
        ed25519PublicKey: identity.ed25519PublicKey,
        mlDsa65PublicKey: identity.mlDsa65PublicKey,
      },
      rendezvousSecret: identity.networkSecret,
      safetyNumber: 'LOCAL-IDENTITY',
      verified: true,
    });

    await db.devices.put({
      deviceId: localDevice.deviceId,
      userId: identity.userId,
      label: localDevice.label,
      os: localDevice.os,
      lastSeen: Date.now(),
      isOnline: true,
      publicKeyBundle: localDevice.cert,
    });
  });
}

export async function loadLocalVaultIdentity(): Promise<{
  identity: UserIdentitySecrets;
  localDevice: LocalDeviceSecrets;
} | null> {
  const idRow = await db.settings.get(KEY_IDENTITY_SECRETS);
  const devRow = await db.settings.get(KEY_LOCAL_DEVICE);
  if (!idRow || !devRow) return null;

  const key = await ensureMasterKey();
  const identity = await aesGcmDecryptJson<UserIdentitySecrets>(
    key,
    idRow.value as EncryptedBlobPayload
  );
  const localDevice = await aesGcmDecryptJson<LocalDeviceSecrets>(
    key,
    devRow.value as EncryptedBlobPayload
  );
  return { identity, localDevice };
}

/** Settings Helpers */
export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await db.settings.get(key);
  return row ? (row.value as T) : fallback;
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
  await db.settings.put({ key, value });
}

/** Contacts & Devices */
export async function upsertUser(user: UserRecord): Promise<void> {
  await db.users.put(user);
}

export async function getAllUsers(): Promise<UserRecord[]> {
  return db.users.orderBy('addedAt').toArray();
}

export async function upsertDevice(device: DeviceRecord): Promise<void> {
  await db.devices.put(device);
}

export async function getDevicesForUser(userId: string): Promise<DeviceRecord[]> {
  return db.devices.where('userId').equals(userId).toArray();
}

export async function getAllDevices(): Promise<DeviceRecord[]> {
  return db.devices.toArray();
}

export async function deleteContact(userId: string): Promise<void> {
  await db.transaction('rw', [db.users, db.devices, db.messages, db.files], async () => {
    const msgs = await db.messages.where('chatUserId').equals(userId).toArray();
    const msgIds = msgs.map((m) => m.msgId);
    if (msgIds.length > 0) {
      await db.files.where('msgId').anyOf(msgIds).delete();
      await db.messages.where('chatUserId').equals(userId).delete();
    }
    await db.devices.where('userId').equals(userId).delete();
    await db.users.delete(userId);
  });
}

export async function setDeviceOnlineState(deviceId: string, isOnline: boolean): Promise<void> {
  await db.devices.update(deviceId, {
    isOnline,
    lastSeen: Date.now(),
  });
}

/** Encrypted Messages */
export async function saveEncryptedMessage(params: {
  msgId: string;
  chatUserId: string;
  senderUserId: string;
  senderDeviceId: string;
  timestamp: number;
  status: MessageDeliveryStatus;
  content: DecryptedMessageContent;
}): Promise<DecryptedMessage> {
  const key = await ensureMasterKey();
  const encryptedPayload = await aesGcmEncryptJson(key, params.content);

  const existing = await db.messages.get(params.msgId);
  const rank: Record<MessageDeliveryStatus, number> = {
    failed: 0,
    sending: 1,
    sent: 2,
    delivered: 3,
    read: 4,
  };
  const effectiveStatus =
    existing && rank[existing.status] > rank[params.status]
      ? existing.status
      : params.status;

  const record: MessageRecord = {
    msgId: params.msgId,
    chatUserId: params.chatUserId,
    senderUserId: params.senderUserId,
    senderDeviceId: params.senderDeviceId,
    timestamp: params.timestamp,
    status: effectiveStatus,
    encryptedPayload,
  };

  await db.messages.put(record);
  return {
    msgId: record.msgId,
    chatUserId: record.chatUserId,
    senderUserId: record.senderUserId,
    senderDeviceId: record.senderDeviceId,
    timestamp: record.timestamp,
    status: record.status,
    content: params.content,
  };
}

export async function updateMessageStatus(
  msgId: string,
  status: MessageDeliveryStatus,
  readMeta?: { readByDevice?: string; readAt?: number }
): Promise<void> {
  const existing = await db.messages.get(msgId);
  if (!existing) return;

  // Never downgrade a read receipt back to delivered/sent
  const rank: Record<MessageDeliveryStatus, number> = {
    failed: 0,
    sending: 1,
    sent: 2,
    delivered: 3,
    read: 4,
  };
  const nextStatus = rank[status] >= rank[existing.status] ? status : existing.status;

  if (readMeta) {
    const key = await ensureMasterKey();
    const content = await aesGcmDecryptJson<DecryptedMessageContent>(
      key,
      existing.encryptedPayload
    );
    const updatedContent: DecryptedMessageContent = {
      ...content,
      readByDevice: readMeta.readByDevice ?? content.readByDevice,
      readAt: readMeta.readAt ?? content.readAt,
    };
    const encryptedPayload = await aesGcmEncryptJson(key, updatedContent);
    await db.messages.update(msgId, { status: nextStatus, encryptedPayload });
  } else {
    await db.messages.update(msgId, { status: nextStatus });
  }
}

export async function getMessagesForChat(chatUserId: string): Promise<DecryptedMessage[]> {
  const rows = await db.messages
    .where('chatUserId')
    .equals(chatUserId)
    .sortBy('timestamp');

  const key = await ensureMasterKey();
  const decrypted: DecryptedMessage[] = [];
  for (const row of rows) {
    try {
      const content = await aesGcmDecryptJson<DecryptedMessageContent>(
        key,
        row.encryptedPayload
      );
      decrypted.push({
        msgId: row.msgId,
        chatUserId: row.chatUserId,
        senderUserId: row.senderUserId,
        senderDeviceId: row.senderDeviceId,
        timestamp: row.timestamp,
        status: row.status,
        content,
      });
    } catch {
      // Skip unreadable corrupted row
    }
  }
  return decrypted;
}

export async function getPendingOutgoingMessages(
  chatUserId: string,
  senderUserId: string
): Promise<DecryptedMessage[]> {
  const msgs = await getMessagesForChat(chatUserId);
  return msgs.filter(
    (m) =>
      m.senderUserId === senderUserId &&
      (m.status === 'sent' || m.status === 'sending')
  );
}

export async function getAllMessages(): Promise<DecryptedMessage[]> {
  const rows = await db.messages.orderBy('timestamp').toArray();
  const key = await ensureMasterKey();
  const decrypted: DecryptedMessage[] = [];
  for (const row of rows) {
    try {
      const content = await aesGcmDecryptJson<DecryptedMessageContent>(
        key,
        row.encryptedPayload
      );
      decrypted.push({
        msgId: row.msgId,
        chatUserId: row.chatUserId,
        senderUserId: row.senderUserId,
        senderDeviceId: row.senderDeviceId,
        timestamp: row.timestamp,
        status: row.status,
        content,
      });
    } catch {
      // Skip corrupted
    }
  }
  return decrypted;
}

/** Encrypted File Storage (AES-256-GCM at rest) */
export async function saveEncryptedFile(params: {
  fileId: string;
  msgId: string;
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}): Promise<void> {
  const key = await ensureMasterKey();
  const encryptedBlob = await aesGcmEncryptBytes(key, params.bytes);
  await db.files.put({
    fileId: params.fileId,
    msgId: params.msgId,
    fileName: params.fileName,
    mimeType: params.mimeType,
    size: params.bytes.byteLength,
    encryptedBlob,
  });
}

export async function loadDecryptedFile(fileId: string): Promise<{
  fileName: string;
  mimeType: string;
  size: number;
  blob: Blob;
} | null> {
  const record = await db.files.get(fileId);
  if (!record) return null;

  const key = await ensureMasterKey();
  const bytes = await aesGcmDecryptBytes(key, record.encryptedBlob);
  return {
    fileName: record.fileName,
    mimeType: record.mimeType,
    size: record.size,
    blob: new Blob([bytes], { type: record.mimeType || 'application/octet-stream' }),
  };
}

/** Export Encrypted Vault Snapshot & Secure Wipe */
export async function exportEncryptedVaultSnapshot(): Promise<string> {
  const [users, devices, messages, files, settings] = await Promise.all([
    db.users.toArray(),
    db.devices.toArray(),
    db.messages.toArray(),
    db.files.toArray(),
    db.settings.toArray(),
  ]);

  // Exclude non-serializable CryptoKey handle from JSON export
  const exportableSettings = settings.filter((s) => s.key !== KEY_MASTER_HANDLE);

  return JSON.stringify(
    {
      format: 'meshvault-encrypted-backup-v1',
      exportedAt: new Date().toISOString(),
      counts: {
        users: users.length,
        devices: devices.length,
        messages: messages.length,
        files: files.length,
      },
      data: {
        users,
        devices,
        messages,
        files,
        settings: exportableSettings,
      },
    },
    null,
    2
  );
}

export async function wipeLocalDatabase(): Promise<void> {
  activeMasterKey = null;
  await db.delete();
  await db.open();
}
