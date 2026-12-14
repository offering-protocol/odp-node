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

export function isPrivateSharedResponse(partition: string | undefined, headers: Headers): boolean {
  return (
    partition === undefined &&
    /(?:^|,)\s*private\s*(?:=|,|$)/iu.test(headers.get("cache-control") ?? "")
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
