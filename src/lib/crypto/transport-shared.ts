import {
  base64ToBytes,
  bytesToBase64,
  bytesToUtf8,
  randomBytes,
  toArrayBuffer,
  utf8ToBytes,
} from "./encoding";

export interface EncryptedRequestEnvelope {
  v: 1;
  cpk: string; // Client ephemeral ECDH P-256 raw public key (base64, 65 bytes)
  ts: number; // Unix timestamp ms (finite integer)
  nonce: string; // 16-byte random base64
  iv: string; // 12-byte AES-GCM IV base64
  data: string; // Encrypted JSON payload base64
}

export interface EncryptedResponseEnvelope {
  v: 1;
  iv: string;
  data: string;
}

export function buildTransportAad(
  method: string,
  pathname: string,
  ts: number,
  nonce: string
): Uint8Array {
  return utf8ToBytes(`${method.toUpperCase()}|${pathname}|${ts}|${nonce}`);
}

export async function deriveTransportKeys(
  sharedSecretBytes: Uint8Array,
  nonce: string
): Promise<{ reqKey: CryptoKey; resKey: CryptoKey }> {
  const subtle = globalThis.crypto.subtle;
  const hkdfKey = await subtle.importKey(
    "raw",
    toArrayBuffer(sharedSecretBytes),
    "HKDF",
    false,
    ["deriveKey"]
  );
  const salt = toArrayBuffer(utf8ToBytes(nonce));

  const [reqKey, resKey] = await Promise.all([
    subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: toArrayBuffer(utf8ToBytes("xhome-transport-req-v2")),
      },
      hkdfKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    ),
    subtle.deriveKey(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt,
        info: toArrayBuffer(utf8ToBytes("xhome-transport-res-v2")),
      },
      hkdfKey,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    ),
  ]);

  return { reqKey, resKey };
}

/**
 * Browser-side: encrypt request body with ephemeral ECDH P-256 + server public key,
 * binding HTTP method and pathname into AES-GCM AAD.
 */
export async function encryptClientRequest(
  serverPublicKeyRawBase64: string,
  payload: unknown,
  context: { method?: string; pathname: string }
): Promise<{
  envelope: EncryptedRequestEnvelope;
  resKey: CryptoKey;
  aad: Uint8Array;
}> {
  const subtle = globalThis.crypto.subtle;

  const clientPair = await subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"]
  );

  const serverPubKey = await subtle.importKey(
    "raw",
    toArrayBuffer(base64ToBytes(serverPublicKeyRawBase64)),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );

  const sharedBits = await subtle.deriveBits(
    { name: "ECDH", public: serverPubKey },
    clientPair.privateKey,
    256
  );
  const clientPubRaw = await subtle.exportKey("raw", clientPair.publicKey);

  const ts = Date.now();
  const nonce = bytesToBase64(randomBytes(16));
  const iv = randomBytes(12);
  const aad = buildTransportAad(
    context.method || "POST",
    context.pathname,
    ts,
    nonce
  );

  const { reqKey, resKey } = await deriveTransportKeys(
    new Uint8Array(sharedBits),
    nonce
  );

  const cipher = await subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(iv),
      additionalData: toArrayBuffer(aad),
    },
    reqKey,
    toArrayBuffer(utf8ToBytes(JSON.stringify(payload ?? {})))
  );

  return {
    envelope: {
      v: 1,
      cpk: bytesToBase64(new Uint8Array(clientPubRaw)),
      ts,
      nonce,
      iv: bytesToBase64(iv),
      data: bytesToBase64(new Uint8Array(cipher)),
    },
    resKey,
    aad,
  };
}

/**
 * Browser-side: decrypt encrypted response envelope using per-request resKey.
 */
export async function decryptClientResponse<T>(
  envelope: EncryptedResponseEnvelope,
  resKey: CryptoKey,
  aad: Uint8Array
): Promise<T> {
  const plain = await globalThis.crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(base64ToBytes(envelope.iv)),
      additionalData: toArrayBuffer(aad),
    },
    resKey,
    toArrayBuffer(base64ToBytes(envelope.data))
  );
  return JSON.parse(bytesToUtf8(new Uint8Array(plain))) as T;
}
