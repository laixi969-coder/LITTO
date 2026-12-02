/** Secret handling for settings returned to / received from the browser: keys never leave the server in clear text. */
const secretField = /(?:(?:api|access|secret).?key|token|password|secret|authorization|cookie)$/i;
const maskPrefix = "••••";
export const isMasked = (v: unknown) => typeof v === "string" && v.startsWith(maskPrefix);
const mask = (v: string) => v.length > 8 ? `${maskPrefix}${v.slice(-4)}` : v ? maskPrefix : "";

type SecretCipher = { cipher: string; iv: string; tag: string };

function isEncrypted(value: unknown): value is SecretCipher & { littoSecretVersion: 1 | 2 } {
  if (!value || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return (record.littoSecretVersion === 1 || record.littoSecretVersion === 2)
    && typeof record.cipher === "string" && typeof record.iv === "string" && typeof record.tag === "string";
}

export function encryptSecrets(value: unknown, encrypt: (value: string) => SecretCipher, key = ""): unknown {
  if (secretField.test(key)) {
    if (typeof value === "string" && value) return { littoSecretVersion: 1, ...encrypt(value) };
    if (value && typeof value === "object") return isEncrypted(value) ? value : { littoSecretVersion: 2, ...encrypt(JSON.stringify(value)) };
  }
  if (Array.isArray(value)) return value.map(item => encryptSecrets(item, encrypt));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, encryptSecrets(item, encrypt, name)]));
  return value;
}

export function decryptSecrets(value: unknown, decrypt: (value: SecretCipher) => string, key = ""): unknown {
  if (secretField.test(key) && isEncrypted(value)) {
    const plain = decrypt(value);
    return value.littoSecretVersion === 1 ? plain : JSON.parse(plain);
  }
  if (Array.isArray(value)) return value.map(item => decryptSecrets(item, decrypt));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, decryptSecrets(item, decrypt, name)]));
  }
  return value;
}

export function hasPlainSecrets(value: unknown, key = ""): boolean {
  if (secretField.test(key) && value && (typeof value === "string" || typeof value === "object")) return !isEncrypted(value);
  if (Array.isArray(value)) return value.some(item => hasPlainSecrets(item));
  return !!value && typeof value === "object" && Object.entries(value).some(([name, item]) => hasPlainSecrets(item, name));
}

/** Deep copy with every secret-looking field masked. */
export function maskSecrets<T>(value: T, mode: "mask" | "redact" = "mask"): T {
  if (Array.isArray(value)) return value.map(item => maskSecrets(item, mode)) as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => {
      if (secretField.test(key)) {
        if (mode === "redact") return [key, item ? "[REDACTED]" : ""];
        if (typeof item === "string") return [key, mask(item)];
        if (item && typeof item === "object") return [key, maskPrefix];
      }
      return [key, maskSecrets(item, mode)];
    })) as T;
  }
  return value;
}

/** When the client sends a masked placeholder back, keep the stored secret instead of overwriting it with the mask. */
export function restoreSecrets<T>(incoming: T, stored: unknown): T {
  if (Array.isArray(incoming)) return incoming.map((value, index) => {
    const id = value && typeof value === "object" ? (value as { id?: unknown }).id : undefined;
    const previous = Array.isArray(stored)
      ? id !== undefined ? stored.find(item => item && typeof item === "object" && item.id === id) : stored[index]
      : undefined;
    return restoreSecrets(value, previous);
  }) as T;
  if (incoming && typeof incoming === "object") {
    if ("littoSecretVersion" in incoming && (incoming.littoSecretVersion === 1 || incoming.littoSecretVersion === 2))
      throw Object.assign(new Error("不能提交服务端加密记录，请使用明文或已有的脱敏值"), { status: 400 });
    const old = (stored && typeof stored === "object" ? stored : {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(incoming as Record<string, unknown>).map(([k, v]) => [k, secretField.test(k) && isMasked(v) ? old[k] ?? "" : restoreSecrets(v, old[k])])) as T;
  }
  return incoming;
}
