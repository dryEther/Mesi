/**
 * MeshVault Strict PQ Call Mode — WebRTC Encoded Transform Worker
 *
 * Applies frame-level AES-256-GCM encryption/decryption inside a dedicated
 * Web Worker using the 256-bit media sub-key derived from the hybrid
 * X25519 + ML-KEM-768 session key.
 *
 * Frame wire layout: [unencrypted header bytes] || [ciphertext + 16-byte GCM tag] || [12-byte IV] || [1-byte magic 0x4D]
 */

interface EncodedFrameLike {
  data: ArrayBuffer;
  timestamp?: number;
  type?: string;
}

interface RTCTransformEventLike extends Event {
  transformer: {
    readable: ReadableStream<EncodedFrameLike>;
    writable: WritableStream<EncodedFrameLike>;
    options?: {
      operation?: 'encrypt' | 'decrypt';
    };
  };
}

const FRAME_MAGIC = 0x4d; // 'M' for MeshVault Strict PQ frame
const IV_LENGTH = 12;

let mediaCryptoKey: CryptoKey | null = null;
let frameCounter = 0;

async function setMediaKey(rawKeyBytes: Uint8Array<ArrayBuffer>): Promise<void> {
  mediaCryptoKey = await crypto.subtle.importKey(
    'raw',
    rawKeyBytes,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
  frameCounter = 0;
}

function buildFrameNonce(timestamp: number): Uint8Array<ArrayBuffer> {
  const buf = new ArrayBuffer(IV_LENGTH);
  const view = new DataView(buf);
  const count = (frameCounter = (frameCounter + 1) >>> 0);
  view.setUint32(0, count, false);
  view.setUint32(4, timestamp >>> 0, false);
  crypto.getRandomValues(new Uint8Array(buf, 8, 4));
  return new Uint8Array(buf);
}

function getUnencryptedHeaderLength(frame: EncodedFrameLike): number {
  // Preserve minimal codec header bytes so WebRTC packetizers stay happy
  if (frame.type === 'key') return 10;
  if (frame.type === 'delta') return 3;
  return 1; // Audio frames (Opus TOC byte)
}

async function encryptFrame(
  frame: EncodedFrameLike,
  controller: TransformStreamDefaultController<EncodedFrameLike>
): Promise<void> {
  if (!mediaCryptoKey || frame.data.byteLength <= 1) {
    controller.enqueue(frame);
    return;
  }

  try {
    const src = new Uint8Array(frame.data);
    const headerLen = Math.min(getUnencryptedHeaderLength(frame), src.byteLength - 1);
    const header = src.slice(0, headerLen);
    const payload = src.slice(headerLen);
    const iv = buildFrameNonce(frame.timestamp ?? 0);

    const encrypted = new Uint8Array(
      await crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: header,
        },
        mediaCryptoKey,
        payload
      )
    );

    const out = new Uint8Array(headerLen + encrypted.byteLength + IV_LENGTH + 1);
    out.set(header, 0);
    out.set(encrypted, headerLen);
    out.set(iv, headerLen + encrypted.byteLength);
    out[out.byteLength - 1] = FRAME_MAGIC;

    frame.data = out.buffer;
    controller.enqueue(frame);
  } catch {
    // Drop corrupted frame rather than leaking plaintext
  }
}

async function decryptFrame(
  frame: EncodedFrameLike,
  controller: TransformStreamDefaultController<EncodedFrameLike>
): Promise<void> {
  if (!mediaCryptoKey || frame.data.byteLength <= IV_LENGTH + 17) {
    controller.enqueue(frame);
    return;
  }

  const src = new Uint8Array(frame.data);
  if (src[src.byteLength - 1] !== FRAME_MAGIC) {
    // Non-PQ frame received while transitioning
    controller.enqueue(frame);
    return;
  }

  try {
    const headerLen = Math.min(getUnencryptedHeaderLength(frame), src.byteLength - IV_LENGTH - 17);
    const header = src.slice(0, headerLen);
    const ivStart = src.byteLength - IV_LENGTH - 1;
    const iv = src.slice(ivStart, src.byteLength - 1);
    const ciphertext = src.slice(headerLen, ivStart);

    const decrypted = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv,
          additionalData: header,
        },
        mediaCryptoKey,
        ciphertext
      )
    );

    const out = new Uint8Array(headerLen + decrypted.byteLength);
    out.set(header, 0);
    out.set(decrypted, headerLen);
    frame.data = out.buffer;
    controller.enqueue(frame);
  } catch {
    // Drop frames failing authentication tag verification
  }
}

function attachTransform(
  operation: 'encrypt' | 'decrypt',
  readable: ReadableStream<EncodedFrameLike>,
  writable: WritableStream<EncodedFrameLike>
): void {
  const transform = new TransformStream<EncodedFrameLike, EncodedFrameLike>({
    transform: operation === 'encrypt' ? encryptFrame : decryptFrame,
  });
  readable.pipeThrough(transform).pipeTo(writable).catch(() => {
    // Stream closed on call teardown
  });
}

// Standard WebRTC Encoded Transform API (Safari, Firefox, modern Chromium)
self.addEventListener('rtctransform', (event: Event) => {
  const rtcEvent = event as RTCTransformEventLike;
  const op = rtcEvent.transformer.options?.operation ?? 'encrypt';
  attachTransform(op, rtcEvent.transformer.readable, rtcEvent.transformer.writable);
});

// Key updates & Chromium legacy createEncodedStreams fallback
self.onmessage = async (event: MessageEvent) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'setKey' && msg.rawKey instanceof ArrayBuffer) {
    await setMediaKey(new Uint8Array(msg.rawKey));
    self.postMessage({ type: 'keyReady' });
  } else if (msg.type === 'clearKey') {
    mediaCryptoKey = null;
  } else if (msg.type === 'attachStreams' && msg.readable && msg.writable) {
    attachTransform(msg.operation === 'decrypt' ? 'decrypt' : 'encrypt', msg.readable, msg.writable);
  }
};
