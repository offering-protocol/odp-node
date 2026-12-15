import CachePolicy from "http-cache-semantics";
import { storageForbidden } from "./cache-identity.js";
import type { OdpCacheRecord } from "./cache.js";

export function hasExplicitFreshness(headers: CachePolicy.Headers, shared: boolean): boolean {
  const control = String(headers["cache-control"] ?? "").toLowerCase();
  const expires = headers["expires"];
  return (
    /(?:^|,)\s*max-age\s*=\s*(?:"\d+"|\d+)\s*(?:,|$)/u.test(control) ||
    (shared && /(?:^|,)\s*s-maxage\s*=\s*(?:"\d+"|\d+)\s*(?:,|$)/u.test(control)) ||
    (typeof expires === "string" && Number.isFinite(Date.parse(expires)))
  );
}

export function mappingFresh(record: OdpCacheRecord): boolean {
  return record.redirectExpiresAt === undefined
    ? record.finalUrl === record.url
    : record.finalMethod !== undefined && record.redirectExpiresAt > Date.now();
}

export class RedirectChain {
  private expiresAt?: number;
  storable = true;

  constructor(
    private readonly partition: string | undefined,
    private readonly cached: OdpCacheRecord | undefined,
    private readonly evict: () => Promise<void> | void
  ) {}

  matches(url: URL, method: string): boolean {
    const record = this.cached;
    return (
      this.storable &&
      method === "GET" &&
      record !== undefined &&
      record.finalUrl === String(url) &&
      (record.finalMethod === "GET" ||
        (record.finalMethod === undefined && record.url === record.finalUrl))
    );
  }

  async follow(response: Response): Promise<void> {
    const headers = response.headers;
    const vary = headers.get("vary");
    if (
      storageForbidden(this.partition, headers) ||
      (vary !== null &&
        vary
          .split(",")
          .some((name) => !["accept", "accept-language"].includes(name.trim().toLowerCase())))
    ) {
      this.storable = false;
      if (this.cached !== undefined) await this.evict();
      return;
    }
    const shared = this.partition === undefined;
    const metadata = { status: response.status, headers: Object.fromEntries(headers.entries()) };
    // A resource fallback or heuristic lifetime cannot make a redirect fresh.
    const policy = new CachePolicy({ method: "GET", headers: {} }, metadata, { shared });
    const remaining = hasExplicitFreshness(metadata.headers, shared)
      ? Math.max(0, policy.maxAge() - policy.age())
      : 0;
    this.expiresAt = Math.min(this.expiresAt ?? Infinity, Date.now() + remaining * 1000);
  }

  metadata(method: string) {
    return {
      finalMethod: method,
      ...(this.expiresAt === undefined ? {} : { redirectExpiresAt: this.expiresAt })
    };
  }
}
