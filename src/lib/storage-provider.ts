export type StorageProvider = "local" | "r2";

export function getStorageProvider(): StorageProvider {
  const provider = process.env.STORAGE_PROVIDER;
  if (provider === "local") return "local";
  if (provider === "r2") return "r2";

  if (process.env.NODE_ENV !== "production") {
    return "local";
  }

  throw new Error("Invalid STORAGE_PROVIDER. Use 'local' or 'r2'.");
}

export function shouldUseLocal(provider: StorageProvider) {
  return provider === "local";
}

export function shouldUseR2(provider: StorageProvider) {
  return provider === "r2";
}
