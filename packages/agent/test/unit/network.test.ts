import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { gzipSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { createInMemoryOdpCache } from "../../src/cache.js";
import { createDefaultTransport } from "../../src/network.js";
import { createOdpServiceClient, OdpResponseTooLargeError } from "../../src/index.js";
import { requestOdpValue, requestSupportingJson } from "../../src/transport.js";
import { inspectService } from "../../src/inspection.js";

const servers: ReturnType<typeof createServer>[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error === undefined ? resolve() : reject(error)))
    );
  }
});

describe("default ODP transport", () => {
  it("classifies an actual fetch socket failure as a connection error", async () => {
    const server = createServer((request) => request.socket.destroy());
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("server has no TCP port");
    await expect(
      inspectService({
        serviceUrl: `http://127.0.0.1:${address.port}`,
        allowLocalNetwork: true
      })
    ).rejects.toMatchObject({ code: "http_error", cause: { name: "TypeError" } });
  });

  it("classifies an actual private destination rejection without making a request", async () => {
    const failure = inspectService({ serviceUrl: "https://127.0.0.1" });
    await expect(failure).rejects.toMatchObject({ code: "blocked_destination" });
    await expect(failure).rejects.toThrow("non-public address");
  });

  it("rejects non-public destinations", async () => {
    await expect(createDefaultTransport()(new URL("https://127.0.0.1/"))).rejects.toThrow(
      "non-public address"
    );
  });

  it("allows explicit loopback development", async () => {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "application/odp+json");
      response.end("{}");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("server has no TCP port");
    const response = await createDefaultTransport(true)(
      new URL(`http://127.0.0.1:${address.port}/`)
    );
    expect(response.status).toBe(200);
  });

  it("does not reuse an inspection cached with loopback access enabled", async () => {
    const serviceUrl = await serve((_request, response) => {
      response.setHeader("content-type", "application/odp+json");
      response.end(
        JSON.stringify({
          odp_version: "1.0",
          name: "Loopback",
          description: "Local test catalog",
          language: "en",
          localizations: ["en"],
          operations: [
            { authentication: "not-required", name: "list-offerings" },
            { authentication: "not-required", name: "get-offering" }
          ],
          http: { endpoint_base: "/odp" }
        })
      );
    });
    const cache = createInMemoryOdpCache();
    const permitted = { serviceUrl, cache, allowLocalNetwork: true };
    expect((await inspectService(permitted)).freshness).toBe("fetched");
    await expect(inspectService({ serviceUrl, cache })).rejects.toMatchObject({
      code: "blocked_destination"
    });
    expect((await inspectService(permitted)).freshness).toBe("fresh");
  });

  it("supports hostname connections that request all resolved addresses", async () => {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "application/odp+json");
      response.end("{}");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("server has no TCP port");
    const response = await createDefaultTransport(true)(
      new URL(`http://localhost:${address.port}/`)
    );
    expect(response.status).toBe(200);
  });
  it("returns a 304 instead of failing to construct the response", async () => {
    // `new Response(body, { status: 304 })` throws, so building every reply with a body made the
    // transport reject on any conditional request and disabled revalidation entirely.
    const url = await serve((_request, response) => {
      response.statusCode = 304;
      response.setHeader("etag", '"v1"');
      response.end();
    });
    const received = await createDefaultTransport(true)(url);
    expect(received.status).toBe(304);
    expect(received.headers.get("etag")).toBe('"v1"');
  });

  it("passes a 204 through without a body", async () => {
    const url = await serve((_request, response) => {
      response.statusCode = 204;
      response.end();
    });
    const received = await createDefaultTransport(true)(url);
    expect(received.status).toBe(204);
  });

  it("refuses a compressed body that decodes past the transport budget", async () => {
    const payload = gzipSync(Buffer.alloc(2 * 1_048_576, 0x61));
    const url = await serve((_request, response) => {
      response.setHeader("content-type", "application/odp+json");
      response.setHeader("content-encoding", "gzip");
      response.end(payload);
    });
    // The wire body is a few kilobytes, so a wire-byte cap alone would have let it through and
    // buffered the whole decompressed result.
    expect(payload.byteLength).toBeLessThan(64_000);
    await expect(createDefaultTransport(true)(url)).rejects.toThrow("decoded byte limit");
  });

  it("accepts a compressed body that stays within the budget", async () => {
    const payload = gzipSync(Buffer.from(JSON.stringify({ padding: "a".repeat(200_000) })));
    const url = await serve((_request, response) => {
      response.setHeader("content-type", "application/odp+json");
      response.setHeader("content-encoding", "gzip");
      response.end(payload);
    });
    const received = await createDefaultTransport(true)(url);
    expect(received.status).toBe(200);
    expect((await received.text()).length).toBeGreaterThan(200_000);
  });

  it("does not follow redirects itself, so every hop can be revalidated", async () => {
    let hits = 0;
    const url = await serve((request, response) => {
      hits += 1;
      if (request.url === "/moved") {
        response.setHeader("content-type", "application/odp+json");
        response.end("{}");
        return;
      }
      response.statusCode = 302;
      response.setHeader("location", "/moved");
      response.end();
    });
    const received = await createDefaultTransport(true)(url);
    expect(received.status).toBe(302);
    expect(received.headers.get("location")).toBe("/moved");
    expect(hits).toBe(1);
  });

  it("refuses a URL that carries credentials", async () => {
    await expect(
      createDefaultTransport(true)(new URL("https://user:secret@example.com/"))
    ).rejects.toThrow("must not contain credentials");
  });

  it("refuses plain HTTP unless local development is enabled", async () => {
    await expect(createDefaultTransport()(new URL("http://example.com/"))).rejects.toThrow(
      "require HTTPS"
    );
    await expect(createDefaultTransport()(new URL("http://localhost/"))).rejects.toThrow(
      "require HTTPS"
    );
  });

  it("refuses a request body that is not a string", async () => {
    const url = await serve((_request, response) => {
      response.end("{}");
    });
    await expect(
      createDefaultTransport(true)(url, { method: "POST", body: new Blob(["{}"]) })
    ).rejects.toThrow("string request bodies");
  });

  it("sends the caller's method, headers and body", async () => {
    let seen: { method?: string; header?: string; body: string } | undefined;
    const url = await serve((request, response) => {
      let body = "";
      request.on("data", (chunk: Buffer) => (body += chunk.toString("utf8")));
      request.on("end", () => {
        seen = {
          ...(request.method === undefined ? {} : { method: request.method }),
          ...(typeof request.headers["x-test"] === "string"
            ? { header: request.headers["x-test"] }
            : {}),
          body
        };
        response.setHeader("content-type", "application/odp+json");
        response.end("{}");
      });
    });
    await createDefaultTransport(true)(url, {
      method: "POST",
      headers: { "x-test": "yes" },
      body: '{"a":1}'
    });
    expect(seen).toEqual({ method: "POST", header: "yes", body: '{"a":1}' });
  });

  it("honours an abort signal", async () => {
    const url = await serve(() => {
      // Never responds, so only the signal can end the request.
    });
    const controller = new AbortController();
    const pending = createDefaultTransport(true)(url, { signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow();
  });

  it("reaches a loopback host over IPv6", async () => {
    const server = createServer((_request, response) => {
      response.setHeader("content-type", "application/odp+json");
      response.end("{}");
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "::1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("server has no TCP port");
    const received = await createDefaultTransport(true)(
      new URL(`http://[::1]:${String(address.port)}/`)
    );
    expect(received.status).toBe(200);
  });

  it("rejects a host that does not resolve", async () => {
    await expect(
      createDefaultTransport()(new URL("https://nonexistent.invalid/"))
    ).rejects.toThrow();
  });
});

/** Starts a loopback HTTP server for the duration of the test and returns its base URL. */
async function serve(
  handler: (request: IncomingMessage, response: ServerResponse) => void
): Promise<URL> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("server has no TCP port");
  return new URL(`http://127.0.0.1:${String(address.port)}/`);
}

const serviceDocument = {
  odp_version: "1.0",
  name: "Local",
  description: "Catalog",
  language: "en",
  localizations: ["en"],
  operations: ["get-offering", "list-offerings", "search-offerings"].map((name) => ({
    authentication: "not-required",
    name
  })),
  http: { endpoint_base: "/odp" }
};
const media = "application/odp+json";

function reader(kind: string, url: URL, partition?: string) {
  const cache = createInMemoryOdpCache();
  const context = partition === undefined ? {} : { cachePartition: partition };
  const transport = createDefaultTransport(true);
  if (kind === "inspection")
    return async () =>
      (await inspectService({ serviceUrl: url.href, allowLocalNetwork: true, cache, ...context }))
        .document;
  if (kind === "supporting")
    return () =>
      requestSupportingJson({
        url,
        cache,
        transport,
        ...context,
        resourceClass: "openapi",
        fallbackTtlMs: 0,
        accept: "application/json",
        mediaTypes: ["application/json"],
        maximumBytes: 1_048_576
      });
  return () =>
    requestOdpValue(
      transport,
      url,
      kind === "search" ? { method: "POST", body: "{}" } : { method: "GET" },
      undefined,
      cache,
      context,
      kind === "search" ? "offering-search" : "offering",
      0
    );
}

it.each([undefined, "isolated"])(
  "admits s-maxage-only search in shared scope, partition %s",
  async (partition) => {
    let calls = 0;
    const url = await serve((req, res) => {
      res.setHeader("Content-Type", media);
      if (req.url === "/.well-known/odp") return res.end(JSON.stringify(serviceDocument));
      calls++;
      res.setHeader("Cache-Control", "s-maxage=600");
      res.end(JSON.stringify({ odp_version: "1.0", items: [] }));
    });
    const client = createOdpServiceClient({
      serviceUrl: url.href,
      allowLocalNetwork: true,
      ...(partition === undefined ? {} : { cachePartition: partition })
    });
    for (let i = 0; i < 2; i++)
      await client.searchOfferings({ query: "test" }).pages[Symbol.asyncIterator]().next();
    expect(calls).toBe(partition === undefined ? 1 : 2);
  }
);

it.each(["inspection", "catalog", "supporting"])(
  "honors repeated 200 and 304 directives on %s",
  async (kind) => {
    for (const restriction of ["private", "no-store"])
      for (const reverse of [true, false])
        for (const revalidate of [false, true]) {
          const fields = [restriction, "max-age=600"];

          const validators: (string | undefined)[] = [];
          const url = await serve((req, res) => {
            validators.push(req.headers["if-none-match"]);
            const seed = revalidate && validators.length === 1;
            const restricted = validators.length === (revalidate ? 2 : 1);
            res.setHeader("Content-Type", kind === "supporting" ? "application/json" : media);
            res.setHeader(
              "Cache-Control",
              seed
                ? "max-age=0"
                : restricted
                  ? reverse
                    ? fields.reverse()
                    : fields
                  : "max-age=600"
            );
            res.setHeader("ETag", '"v1"');
            if (restricted && revalidate) res.statusCode = 304;
            res.end(JSON.stringify(serviceDocument));
          });
          const read = reader(kind, url);
          for (let i = 0; i < (revalidate ? 4 : 3); i++) await read();
          expect(validators).toEqual(
            revalidate ? [undefined, '"v1"', undefined] : [undefined, undefined]
          );
        }
  }
);

it.each(["inspection", "catalog", "supporting"])(
  "bounds every %s redirect hop by its own policy",
  async (kind) => {
    for (const policy of [
      "no-store",
      "private",
      "no-cache",
      "max-age=0",
      "max-age=1",
      "max-age=600",
      "unspecified",
      "vary"
    ]) {
      const paths: string[] = [];
      let sources = 0;
      const url = await serve((req, res) => {
        paths.push(req.url ?? "");
        if (req.url === "/" || req.url === "/.well-known/odp") {
          sources++;
          res.writeHead(302, { location: "/via", "cache-control": "max-age=600" }).end();
          return;
        }
        if (req.url === "/via") {
          if (policy !== "unspecified")
            res.setHeader("cache-control", policy === "vary" ? "max-age=600" : policy);
          if (policy === "vary") res.setHeader("vary", "*");
          if (policy === "max-age=1") res.setHeader("age", "1");
          res.writeHead(302, { location: sources === 1 ? "/a" : "/b" }).end();
          return;
        }
        res.writeHead(200, {
          "content-type": kind === "supporting" ? "application/json" : media,
          "cache-control": "max-age=600",
          etag: '"A"'
        });
        res.end(JSON.stringify({ ...serviceDocument, name: req.url === "/a" ? "A" : "B" }));
      });
      const read = reader(kind, url);
      expect(await read()).toMatchObject({ name: "A" });
      const fresh = policy === "max-age=600";
      expect(await read()).toMatchObject({ name: fresh ? "A" : "B" });
      expect(paths).toHaveLength(fresh ? 3 : 6);
    }
  }
);

it.each([301, 302, 303, 307, 308])(
  "binds validators to the redirected method and URL after %i",
  async (status) => {
    const seen: string[] = [];
    const url = await serve((req, res) => {
      seen.push([req.method, req.url, req.headers["if-none-match"] ?? "-"].join(" "));
      if (req.url === "/") {
        res
          .writeHead(status, {
            location: seen.length < 5 ? "/a" : "/b",
            "cache-control": "max-age=0"
          })
          .end();
        return;
      }
      if (req.headers["if-none-match"] !== undefined) {
        res.writeHead(304, { "cache-control": "max-age=600", etag: '"A"' }).end();
        return;
      }
      res
        .writeHead(200, { "content-type": media, "cache-control": "max-age=0", etag: '"A"' })
        .end("{}");
    });
    const read = reader("search", url);
    for (let i = 0; i < 3; i++) await read();
    const method = status === 307 || status === 308 ? "POST" : "GET";
    expect(seen).toEqual([
      "POST / -",
      method + " /a -",
      "POST / -",
      method === "GET" ? 'GET /a "A"' : "POST /a -",
      "POST / -",
      method + " /b -"
    ]);
  }
);

it.each([true, false])(
  "preserves large HTTP failures and classifies byte overflow, streamed %s",
  async (streamed) => {
    let status = 200,
      size = 0,
      calls = 0;
    const url = await serve((_req, res) => {
      calls++;
      res.statusCode = status;
      res.setHeader("content-type", status === 200 ? media : "application/problem+json");
      if (streamed) res.flushHeaders();
      res.end("{}".padEnd(size));
    });
    for (status of [401, 402, 429])
      for (size of [16384, 16385, 1048577]) {
        const before = calls;
        await expect(reader("catalog", url)()).rejects.toMatchObject({
          status,
          code: "HTTP_ERROR"
        });
        expect(calls).toBe(before + 1);
      }
    status = 200;
    size = 524288;
    await expect(reader("catalog", url)()).resolves.toEqual({});
    size++;
    await expect(reader("catalog", url)()).rejects.toBeInstanceOf(OdpResponseTooLargeError);
    size = 65537;
    await expect(reader("inspection", url)()).rejects.toMatchObject({ code: "response_too_large" });
  }
);

it.each([true, false])(
  "resolves bounded OpenAPI without invoking the operation, streamed %s",
  async (streamed) => {
    const paths: string[] = [];
    const spec = JSON.stringify({
      openapi: "3.1.1",
      info: { title: "Quotes", version: "1" },
      servers: [{ url: "./orders" }, { url: "https://example.com/shop" }],
      paths: {
        "/quotes": { post: { operationId: "quote", responses: { "200": { description: "OK" } } } }
      }
    });
    let size = 1048576;
    const url = await serve((req, res) => {
      paths.push(req.url ?? "");
      if (req.url === "/schema.json") {
        res.writeHead(302, { location: "/spec/openapi.json" }).end();
        return;
      }
      res.setHeader("content-type", "application/json");
      if (streamed) res.flushHeaders();
      res.end(spec.padEnd(size));
    });
    const transport = createDefaultTransport(true);
    const client = createOdpServiceClient({
      serviceUrl: "https://example.com",
      transport: (input) =>
        Promise.resolve(
          Response.json(
            input.pathname === "/.well-known/odp"
              ? serviceDocument
              : {
                  odp_version: "1.0",
                  id: "gpu",
                  name: "GPU",
                  actions: [
                    {
                      id: "quote",
                      rel: "quote",
                      authentication: "not-required",
                      openapi: { url: "/schema.json", operation_id: "quote" }
                    }
                  ]
                },
            { headers: { "content-type": media } }
          )
        ),
      supportingTransport: (input, init) => transport(new URL(input.pathname, url), init)
    });
    await expect(client.resolveAction("gpu", "quote")).resolves.toMatchObject({
      operation: { operationId: "quote" },
      openapi_document: { servers: [{ url: "./orders" }, { url: "https://example.com/shop" }] }
    });
    for (size of [1048577, 9389147])
      await expect(client.resolveAction("gpu", "quote")).rejects.toMatchObject({
        code: "response_too_large",
        limit: 1048576
      });
    expect(paths).toEqual(Array(3).fill(["/schema.json", "/spec/openapi.json"]).flat());
  }
);

it.each(["inspection", "catalog", "supporting"])(
  "evicts a stale %s mapping when a redirect forbids storage",
  async (kind) => {
    const validators: (string | undefined)[] = [];
    const url = await serve((req, res) => {
      validators.push(req.headers["if-none-match"]);
      if (validators.length === 2) {
        res.writeHead(302, { location: "/b", "cache-control": "no-store" }).end();
        return;
      }
      res
        .writeHead(200, {
          "content-type": kind === "supporting" ? "application/json" : media,
          "cache-control": validators.length === 1 ? "max-age=0" : "max-age=600",
          etag: '"v1"'
        })
        .end(JSON.stringify(serviceDocument));
    });
    const read = reader(kind, url);
    for (let i = 0; i < 3; i++) await read();
    expect(validators).toEqual([undefined, '"v1"', undefined, undefined]);
  }
);

it("does not replay a search when the redirected GET confirms another ETag", async () => {
  const paths: string[] = [];
  const url = await serve((req, res) => {
    paths.push(req.url ?? "");
    if (req.url === "/") res.writeHead(303, { location: "/a" }).end();
    else if (paths.length === 2)
      res
        .writeHead(200, { "content-type": media, "cache-control": "max-age=0", etag: '"a"' })
        .end("{}");
    else res.writeHead(304, { etag: '"b"' }).end();
  });
  const read = reader("search", url);
  await read();
  await expect(read()).rejects.toThrow("unusable revalidation");
  expect(paths).toEqual(["/", "/a", "/", "/a"]);
});

it("distinguishes an interrupted success from byte overflow and malformed JSON", async () => {
  let calls = 0;
  const url = await serve((_req, res) => {
    res.setHeader("content-type", media);
    if (++calls === 1) res.end("{");
    else {
      res.writeHead(200, { "content-length": "500" });
      res.write("{}", () => res.destroy());
    }
  });
  const read = reader("catalog", url);
  await expect(read()).rejects.toBeInstanceOf(SyntaxError);
  await expect(read()).rejects.toBeInstanceOf(TypeError);
  expect(calls).toBe(2);
});
