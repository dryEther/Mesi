import type {
  EncryptedOutboxRef,
  LocalDeviceSecrets,
  MediaOutboxProvider,
  RelayCapabilities,
} from '../types/protocol';
import {
  decryptRawAesGcm,
  encryptRawAesGcm,
  fromBase64,
  randomBytes,
  signEd25519Message,
  toBase64,
  toHex,
} from '../crypto/pqIdentity';
import { normalizeRelayUrl } from '../utils/inviteLink';

/**
 * Pluggable Encrypted Object Storage Interface (Off by default on public relays).
 * Adapters:
 *  - 'none' (Baseline Default): 0 server bytes; sender-hosted P2P only.
 *  - 'r2'   (Cloudflare R2): Host-controlled bucket on private Cloudflare Workers.
 *  - 's3'   (S3-compatible): MinIO, Garage, SeaweedFS, Backblaze B2, AWS S3.
 *  - 'fs'   (Self-hosted): Local encrypted blob directory on VPS / home NAS.
 */
export interface EncryptedBlobStore {
  readonly provider: MediaOutboxProvider;
  putEncryptedBlob(
    id: string,
    ciphertext: Uint8Array,
    ttlSec: number
  ): Promise<{ blobUrl: string }>;
  getEncryptedBlob(id: string, blobUrl?: string): Promise<Uint8Array<ArrayBuffer> | null>;
  deleteEncryptedBlob(id: string): Promise<void>;
  getUsageBytes(): Promise<number>;
}

export class NoneBlobStore implements EncryptedBlobStore {
  public readonly provider: MediaOutboxProvider = 'none';

  async putEncryptedBlob(): Promise<{ blobUrl: string }> {
    throw new Error('Encrypted media outbox is disabled on this relay (zero-storage baseline).');
  }

  async getEncryptedBlob(): Promise<Uint8Array<ArrayBuffer> | null> {
    return null;
  }

  async deleteEncryptedBlob(): Promise<void> {}

  async getUsageBytes(): Promise<number> {
    return 0;
  }
}

export class RelayHttpEncryptedBlobStore implements EncryptedBlobStore {
  public readonly provider: MediaOutboxProvider;
  private readonly homeRelayUrl: string;
  private readonly device: LocalDeviceSecrets;

  constructor(
    provider: Exclude<MediaOutboxProvider, 'none'>,
    homeRelayUrl: string,
    device: LocalDeviceSecrets
  ) {
    this.provider = provider;
    const norm = normalizeRelayUrl(homeRelayUrl);
    if (!norm) throw new Error('Invalid relay URL for encrypted blob store.');
    this.homeRelayUrl = norm;
    this.device = device;
  }

  async putEncryptedBlob(
    id: string,
    ciphertext: Uint8Array,
    ttlSec: number
  ): Promise<{ blobUrl: string }> {
    const ts = Date.now();
    const sig = signEd25519Message(
      `meshvault-blob-put-v2:${this.device.mailboxId}:${id}:${ts}`,
      this.device.ed25519SecretKey
    );
    const bodyBytes = new Uint8Array(ciphertext.byteLength);
    bodyBytes.set(ciphertext);
    const resp = await fetch(
      `${this.homeRelayUrl}/v1/media-outbox/${encodeURIComponent(id)}?ttl=${Math.max(300, Math.floor(ttlSec))}`,
      {
        method: 'PUT',
        headers: {
          'content-type': 'application/octet-stream',
          'x-mv-mailbox': this.device.mailboxId,
          'x-mv-ts': String(ts),
          'x-mv-sig': sig,
        },
        body: bodyBytes.buffer,
      }
    );
    if (!resp.ok) {
      throw new Error(`Encrypted media outbox upload rejected (${resp.status}).`);
    }
    const data = (await resp.json().catch(() => ({}))) as { blobUrl?: string };
    return {
      blobUrl:
        data.blobUrl || `${this.homeRelayUrl}/v1/media-outbox/${encodeURIComponent(id)}`,
    };
  }

  async getEncryptedBlob(
    id: string,
    blobUrl?: string
  ): Promise<Uint8Array<ArrayBuffer> | null> {
    const target =
      blobUrl || `${this.homeRelayUrl}/v1/media-outbox/${encodeURIComponent(id)}`;
    const resp = await fetch(target, { method: 'GET' });
    if (resp.status === 404) return null;
    if (!resp.ok) throw new Error(`Encrypted media fetch failed (${resp.status}).`);
    const buf = await resp.arrayBuffer();
    return new Uint8Array(buf);
  }

  async deleteEncryptedBlob(id: string): Promise<void> {
    const ts = Date.now();
    const sig = signEd25519Message(
      `meshvault-blob-del-v2:${this.device.mailboxId}:${id}:${ts}`,
      this.device.ed25519SecretKey
    );
    await fetch(`${this.homeRelayUrl}/v1/media-outbox/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: {
        'x-mv-mailbox': this.device.mailboxId,
        'x-mv-ts': String(ts),
        'x-mv-sig': sig,
      },
    }).catch(() => {});
  }

  async getUsageBytes(): Promise<number> {
    return 0;
  }
}

export function createEncryptedBlobStore(params: {
  relayCaps: RelayCapabilities | null;
  homeRelayUrl: string;
  device: LocalDeviceSecrets;
  userOptIn: boolean;
}): EncryptedBlobStore {
  const provider = params.relayCaps?.mediaOutboxProvider ?? 'none';
  if (!params.userOptIn || !params.relayCaps?.mediaOutboxEnabled || provider === 'none') {
    return new NoneBlobStore();
  }
  return new RelayHttpEncryptedBlobStore(provider, params.homeRelayUrl, params.device);
}

/**
 * Encrypts raw file bytes locally with a fresh ephemeral 256-bit AES-GCM key
 * and uploads opaque ciphertext to the opt-in EncryptedBlobStore.
 */
export async function encryptAndUploadToOutbox(params: {
  store: EncryptedBlobStore;
  plaintextBytes: Uint8Array;
  ttlHours?: number;
}): Promise<EncryptedOutboxRef | undefined> {
  if (params.store.provider === 'none') return undefined;
  const fileKey = randomBytes(32);
  const encrypted = await encryptRawAesGcm(fileKey, params.plaintextBytes);
  const ciphertextBytes = fromBase64(encrypted.ciphertext);
  const blobId = `ob_${Date.now()}_${toHex(randomBytes(8))}`;
  const ttlSec = Math.max(3600, Math.floor((params.ttlHours ?? 168) * 3600));
  const { blobUrl } = await params.store.putEncryptedBlob(blobId, ciphertextBytes, ttlSec);
  return {
    blobId,
    blobUrl,
    fileKeyB64: toBase64(fileKey),
    nonceB64: encrypted.nonce,
    provider: params.store.provider,
  };
}

export async function downloadAndDecryptFromOutbox(
  ref: EncryptedOutboxRef
): Promise<Uint8Array<ArrayBuffer> | null> {
  const resp = await fetch(ref.blobUrl, { method: 'GET' });
  if (resp.status === 404) return null;
  if (!resp.ok) throw new Error(`Offline encrypted media fetch failed (${resp.status}).`);
  const ciphertextBytes = new Uint8Array(await resp.arrayBuffer());
  const key = fromBase64(ref.fileKeyB64);
  return decryptRawAesGcm(key, {
    nonce: ref.nonceB64,
    ciphertext: toBase64(ciphertextBytes),
  });
}
