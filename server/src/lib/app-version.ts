let cached: string | null | undefined;

/** The deployment version, or null when FREEAPI_VERSION is not configured. */
export function getAppVersion(): string | null {
  if (cached !== undefined) return cached;
  cached = process.env.FREEAPI_VERSION?.trim() || null;
  return cached;
}

/** Test seam — the resolver caches, and env changes must be able to take effect. */
export function resetAppVersionCache(): void {
  cached = undefined;
}
