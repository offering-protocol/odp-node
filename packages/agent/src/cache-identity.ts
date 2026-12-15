import { createHash } from "node:crypto";

import type { OdpTransport } from "./transport.js";

const transportIds = new WeakMap<OdpTransport, number>();
let nextTransportId = 0;

export interface CacheContext {
  allowLocalNetwork?: boolean;
  cachePartition?: string;
}

export function cacheKey(context: CacheContext, ...inputs: unknown[]): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        context.cachePartition ?? null,
        context.allowLocalNetwork ?? false,
        ...inputs
      ])
    )
    .digest("base64url");
}

export function storageForbidden(partition: string | undefined, headers: Headers): boolean {
  return (
    /(?:^|,)\s*no-store\b/iu.test(headers.get("cache-control") ?? "") ||
    (partition === undefined &&
      /(?:^|,)\s*private\s*(?:=|,|$)/iu.test(headers.get("cache-control") ?? ""))
  );
}

export function retainsVary(cachedVary: string | string[] | undefined, response: Headers): boolean {
  const updated = response.get("vary");
  if (updated === null) return true;
  const previous = varyFields(
    Array.isArray(cachedVary) ? cachedVary.join(",") : (cachedVary ?? "")
  );
  const current = varyFields(updated);
  if (current.has("*") || current.size !== previous.size) return false;
  return [...current].every((field) => previous.has(field));
}

function varyFields(value: string): Set<string> {
  return new Set(
    value
      .split(",")
      .map((field) => field.trim().toLowerCase())
      .filter(Boolean)
  );
}

export function transportIdentity(transport: OdpTransport | undefined): number {
  if (transport === undefined) return 0;
  const existing = transportIds.get(transport);
  if (existing !== undefined) return existing;
  nextTransportId += 1;
  transportIds.set(transport, nextTransportId);
  return nextTransportId;
}
