import Dexie, { type Table } from 'dexie';
import type {
  CallLogRecord,
  ContactRecord,
  EncryptedBlobPayload,
  LocalDeviceSecrets,
  MediaTransferState,
  MessageRecord,
  MessageStatus,
  OneTimePrekeySecrets,
  OutboxRecord,
  RatchetSessionState,
  SignedPrekeySecrets,
  UserIdentitySecrets,
  VaultBackupSnapshot,
} from '../types/protocol';
import {
  aesGcmDecryptBytes,
  aesGcmDecryptJson,
  aesGcmEncryptBytes,
  aesGcmEncryptJson,
  fromBase64,
  generateNonExportableMasterKey,
  importRawAes256Key,
} from '../crypto/pqIdentity';

interface KeyStoreRow {
  id: 'master';
  key: CryptoKey;
}

interface EncryptedKvRow {
  id: string;
  payload: EncryptedBlobPayload;
  updatedAt: number;
}

interface EncryptedMessageRow {
  id: string;
  peerUserId: string;
  timestamp: number;
  payload: EncryptedBlobPayload;
}

interface EncryptedMediaRow {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  payload: EncryptedBlobPayload;
  updatedAt: number;
}

class MeshVaultV2DB extends Dexie {
  keyStore!: Table<KeyStoreRow, string>;
  kv!: Table<EncryptedKvRow, string>;
  signedPrekeys!: Table<EncryptedKvRow, string>;
  oneTimePrekeys!: Table<EncryptedKvRow, string>;
  sessions!: Table<EncryptedKvRow, string>;
  contacts!: Table<EncryptedKvRow, string>;
  messages!: Table<EncryptedMessageRow, string>;
  outbox!: Table<EncryptedKvRow, string>;
  callLogs!: Table<EncryptedKvRow, string>;
  localMedia!: Table<EncryptedMediaRow, string>;

  constructor() {
    super('MeshVaultV2DB');
    this.version(1).stores({
      keyStore: 'id',
      kv: 'id',
      signedPrekeys: 'id, updatedAt',
      oneTimePrekeys: 'id, updatedAt',
      sessions: 'id, updatedAt',
      contacts: 'id, updatedAt',
      messages: 'id, peerUserId, [peerUserId+timestamp], timestamp',
      outbox: 'id, updatedAt',
      callLogs: 'id, updatedAt',
    });
    this.version(2).stores({
      localMedia: 'fileId, updatedAt',
    });
  }
}

const db = new MeshVaultV2DB();
let cachedMasterKey: CryptoKey | null = null;

async function getMasterKey(): Promise<CryptoKey> {
  if (cachedMasterKey) return cachedMasterKey;
  const row = await db.keyStore.get('master');
  if (row?.key) {
    cachedMasterKey = row.key;
    return row.key;
  }
  const key = await generateNonExportableMasterKey();
  await db.keyStore.put({ id: 'master', key });
  cachedMasterKey = key;
  return key;
}

export interface LocalAppSettings {
  pushEnabled: boolean;
  strictPqCalls: boolean;
  readReceipts: boolean;
  autoDownloadMedia: boolean;
  allowUsernameSearch: boolean;
  lastBackupAt?: number;
  customRelays: string[];
}

export const DEFAULT_APP_SETTINGS: LocalAppSettings = {
  pushEnabled: false,
  strictPqCalls: false,
  readReceipts: true,
  autoDownloadMedia: true,
  allowUsernameSearch: false,
  customRelays: [],
};

export async function saveIdentity(identity: UserIdentitySecrets): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, identity);
  await db.kv.put({ id: 'identity', payload, updatedAt: Date.now() });
}

export async function loadIdentity(): Promise<UserIdentitySecrets | null> {
  const row = await db.kv.get('identity');
  if (!row) return null;
  const key = await getMasterKey();
  return aesGcmDecryptJson<UserIdentitySecrets>(key, row.payload);
}

export async function saveLocalDevice(device: LocalDeviceSecrets): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, device);
  await db.kv.put({ id: 'localDevice', payload, updatedAt: Date.now() });
}

export async function loadLocalDevice(): Promise<LocalDeviceSecrets | null> {
  const row = await db.kv.get('localDevice');
  if (!row) return null;
  const key = await getMasterKey();
  return aesGcmDecryptJson<LocalDeviceSecrets>(key, row.payload);
}

export async function saveAppSettings(settings: LocalAppSettings): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, settings);
  await db.kv.put({ id: 'settings', payload, updatedAt: Date.now() });
}

export async function loadAppSettings(): Promise<LocalAppSettings> {
  const row = await db.kv.get('settings');
  if (!row) return { ...DEFAULT_APP_SETTINGS };
  const key = await getMasterKey();
  const saved = await aesGcmDecryptJson<Partial<LocalAppSettings>>(key, row.payload);
  return { ...DEFAULT_APP_SETTINGS, ...saved };
}

export async function saveSignedPrekey(spk: SignedPrekeySecrets): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, spk);
  await db.signedPrekeys.put({ id: spk.keyId, payload, updatedAt: Date.now() });
}

export async function getSignedPrekey(keyId: string): Promise<SignedPrekeySecrets | undefined> {
  const row = await db.signedPrekeys.get(keyId);
  if (!row) return undefined;
  const key = await getMasterKey();
  return aesGcmDecryptJson<SignedPrekeySecrets>(key, row.payload);
}

export async function saveOneTimePrekeys(list: OneTimePrekeySecrets[]): Promise<void> {
  const key = await getMasterKey();
  const rows: EncryptedKvRow[] = [];
  const now = Date.now();
  for (const pk of list) {
    rows.push({
      id: pk.keyId,
      payload: await aesGcmEncryptJson(key, pk),
      updatedAt: now,
    });
  }
  await db.oneTimePrekeys.bulkPut(rows);
}

export async function getOneTimePrekey(keyId: string): Promise<OneTimePrekeySecrets | undefined> {
  const row = await db.oneTimePrekeys.get(keyId);
  if (!row) return undefined;
  const key = await getMasterKey();
  return aesGcmDecryptJson<OneTimePrekeySecrets>(key, row.payload);
}

export async function deleteOneTimePrekey(keyId: string): Promise<void> {
  await db.oneTimePrekeys.delete(keyId);
}

export async function saveRatchetSession(session: RatchetSessionState): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, session);
  await db.sessions.put({ id: session.peerMailboxId, payload, updatedAt: Date.now() });
}

export async function getRatchetSession(
  peerMailboxId: string
): Promise<RatchetSessionState | undefined> {
  const row = await db.sessions.get(peerMailboxId);
  if (!row) return undefined;
  const key = await getMasterKey();
  return aesGcmDecryptJson<RatchetSessionState>(key, row.payload);
}

export async function listRatchetSessions(): Promise<RatchetSessionState[]> {
  const rows = await db.sessions.toArray();
  const key = await getMasterKey();
  return Promise.all(rows.map((r) => aesGcmDecryptJson<RatchetSessionState>(key, r.payload)));
}

export async function saveContact(contact: ContactRecord): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, contact);
  await db.contacts.put({ id: contact.userId, payload, updatedAt: Date.now() });
}

export async function getContact(userId: string): Promise<ContactRecord | undefined> {
  const row = await db.contacts.get(userId);
  if (!row) return undefined;
  const key = await getMasterKey();
  return aesGcmDecryptJson<ContactRecord>(key, row.payload);
}

export async function listContacts(): Promise<ContactRecord[]> {
  const rows = await db.contacts.toArray();
  const key = await getMasterKey();
  const list = await Promise.all(
    rows.map((r) => aesGcmDecryptJson<ContactRecord>(key, r.payload))
  );
  return list.sort((a, b) => (b.lastMessageAt ?? b.createdAt) - (a.lastMessageAt ?? a.createdAt));
}

export async function saveMessage(msg: MessageRecord): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, msg);
  await db.messages.put({
    id: msg.id,
    peerUserId: msg.peerUserId,
    timestamp: msg.timestamp,
    payload,
  });
}

export async function getMessageById(messageId: string): Promise<MessageRecord | null> {
  const row = await db.messages.get(messageId);
  if (!row) return null;
  const key = await getMasterKey();
  return aesGcmDecryptJson<MessageRecord>(key, row.payload);
}

export async function updateMessageStatus(
  messageId: string,
  status: MessageStatus
): Promise<MessageRecord | null> {
  const msg = await getMessageById(messageId);
  if (!msg) return null;
  const rank: Record<MessageStatus, number> = {
    failed: 0,
    queued: 1,
    stored: 2,
    delivered: 3,
    read: 4,
  };
  if (rank[status] < rank[msg.status] && status !== 'failed') {
    return msg;
  }
  const updated: MessageRecord = { ...msg, status };
  await saveMessage(updated);
  return updated;
}

export async function updateMessageMediaState(
  messageId: string,
  transferState: MediaTransferState
): Promise<MessageRecord | null> {
  const msg = await getMessageById(messageId);
  if (!msg || !msg.media) return null;
  const updated: MessageRecord = {
    ...msg,
    media: {
      ...msg.media,
      transferState,
    },
  };
  await saveMessage(updated);
  return updated;
}

export async function listMessages(peerUserId: string): Promise<MessageRecord[]> {
  const rows = await db.messages
    .where('[peerUserId+timestamp]')
    .between([peerUserId, Dexie.minKey], [peerUserId, Dexie.maxKey])
    .toArray();
  const key = await getMasterKey();
  return Promise.all(rows.map((r) => aesGcmDecryptJson<MessageRecord>(key, r.payload)));
}

/* -------------------------------------------------------------------------- */
/*  Local Sender/Receiver Encrypted Media Storage (0 Bytes on Worker!)        */
/* -------------------------------------------------------------------------- */

export async function saveLocalMediaBlob(params: {
  fileId: string;
  fileName: string;
  mimeType: string;
  bytes: Uint8Array;
}): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptBytes(key, params.bytes);
  await db.localMedia.put({
    fileId: params.fileId,
    fileName: params.fileName,
    mimeType: params.mimeType,
    size: params.bytes.byteLength,
    payload,
    updatedAt: Date.now(),
  });
}

export async function loadLocalMediaBlob(fileId: string): Promise<{
  fileName: string;
  mimeType: string;
  size: number;
  bytes: Uint8Array<ArrayBuffer>;
} | null> {
  const row = await db.localMedia.get(fileId);
  if (!row) return null;
  const key = await getMasterKey();
  const bytes = await aesGcmDecryptBytes(key, row.payload);
  return {
    fileName: row.fileName,
    mimeType: row.mimeType,
    size: row.size,
    bytes,
  };
}

export async function hasLocalMediaBlob(fileId: string): Promise<boolean> {
  const count = await db.localMedia.where('fileId').equals(fileId).count();
  return count > 0;
}

export async function saveOutboxItem(item: OutboxRecord): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, item);
  await db.outbox.put({ id: item.id, payload, updatedAt: item.createdAt });
}

export async function deleteOutboxItem(id: string): Promise<void> {
  await db.outbox.delete(id);
}

export async function listOutboxItems(): Promise<OutboxRecord[]> {
  const rows = await db.outbox.orderBy('updatedAt').toArray();
  const key = await getMasterKey();
  return Promise.all(rows.map((r) => aesGcmDecryptJson<OutboxRecord>(key, r.payload)));
}

export async function saveCallLog(log: CallLogRecord): Promise<void> {
  const key = await getMasterKey();
  const payload = await aesGcmEncryptJson(key, log);
  await db.callLogs.put({ id: log.id, payload, updatedAt: log.timestamp });
}

export async function listCallLogs(): Promise<CallLogRecord[]> {
  const rows = await db.callLogs.orderBy('updatedAt').reverse().limit(100).toArray();
  const key = await getMasterKey();
  return Promise.all(rows.map((r) => aesGcmDecryptJson<CallLogRecord>(key, r.payload)));
}

export async function encryptVaultBackupSnapshot(
  identity: UserIdentitySecrets,
  contacts: ContactRecord[]
): Promise<EncryptedBlobPayload> {
  const snapshot: VaultBackupSnapshot = {
    v: 2,
    handle: identity.handle,
    homeRelayUrl: identity.homeRelayUrl,
    displayName: identity.displayName,
    avatarDataUrl: identity.avatarDataUrl,
    contacts: contacts.map((c) => ({
      userId: c.userId,
      handle: c.handle,
      homeRelayUrl: c.homeRelayUrl,
      displayName: c.displayName,
      avatarDataUrl: c.avatarDataUrl,
      userPublicKeys: c.userPublicKeys,
      deliveryToken: c.deliveryToken,
      verified: c.verified,
    })),
    updatedAt: Date.now(),
  };
  const backupKey = await importRawAes256Key(fromBase64(identity.vaultBackupKeyB64));
  return aesGcmEncryptJson(backupKey, snapshot);
}

export async function decryptVaultBackupSnapshot(
  vaultBackupKeyB64: string,
  encryptedBlob: EncryptedBlobPayload
): Promise<VaultBackupSnapshot> {
  const backupKey = await importRawAes256Key(fromBase64(vaultBackupKeyB64));
  return aesGcmDecryptJson<VaultBackupSnapshot>(backupKey, encryptedBlob);
}

export async function wipeEntireVault(): Promise<void> {
  cachedMasterKey = null;
  await db.delete();
  await db.open();
}
