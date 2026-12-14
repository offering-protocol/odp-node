import { beforeEach, expect, it, vi } from "vitest";

import {
  createInMemoryOdpCache,
  createOdpServiceClient,
  inspectService,
  type OdpCacheRecord,
  type OdpTransport
} from "../../src/index.js";
import { createDefaultTransport } from "../../src/network.js";

vi.mock("../../src/network.js", async (load) => ({
  ...(await load<typeof import("../../src/network.js")>()),
  createDefaultTransport: vi.fn()
}));

const origin = "https://example.com";
const service = {
  odp_version: "1.0",
  name: "Public",
  description: "Example catalog",
  language: "en",
  localizations: ["en"],
  operations: [
    { authentication: "not-required", name: "get-collection" },
    { authentication: "not-required", name: "get-offering" },
    { authentication: "not-required", name: "list-collection-offerings" },
    { authentication: "not-required", name: "list-collections" },
    { authentication: "not-required", name: "list-offerings" },
    { authentication: "not-required", name: "search-collections" },
    { authentication: "not-required", name: "search-offerings" }
  ],
  http: { endpoint_base: "/odp" }
};
const schemaUrl = "https://schemas.example/offering.json";
const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  type: "object"
};

function odp(value: unknown, directive = "max-age=600"): Response {
  return Response.json(value, {
    headers: {
      "content-type": "application/odp+json",
      "cache-control": directive,
      etag: '"v1"'
    }
  });
}

beforeEach(() => vi.mocked(createDefaultTransport).mockReset());

function mockTransport(respond: (url: URL, init?: RequestInit) => Response) {
  return vi.fn((url: URL, init?: RequestInit) => Promise.resolve(respond(url, init)));
}

it.each(["private-200", "private-304", "shared-304"] as const)(
  "applies shared cache policy for %s on inspection and catalog reads",
  async (scenario) => {
    const hits = new Map<string, number>();
    const transport = mockTransport((url, init) => {
      const count = (hits.get(url.pathname) ?? 0) + 1;
      hits.set(url.pathname, count);
      if (scenario !== "private-200" && count === 2) {
        expect(new Headers(init?.headers).get("if-none-match")).toBe('"v1"');
        return new Response(null, {
          status: 304,
          headers: {
            "cache-control": scenario === "private-304" ? "private, max-age=600" : "max-age=600",
            etag: '"v1"'
          }
        });
      }
      expect(new Headers(init?.headers).has("if-none-match")).toBe(false);
      return odp(
        url.pathname === "/.well-known/odp"
          ? service
          : { id: "sample", name: "Sample", odp_version: "1.0" },
        scenario === "private-200" ? "private, max-age=600" : "max-age=0"
      );
    });
    vi.mocked(createDefaultTransport).mockReturnValue(transport);
    const cache = createInMemoryOdpCache();
    for (let index = 0; index < 3; index += 1) {
      const client = createOdpServiceClient({ serviceUrl: origin, cache });
      expect((await client.getOffering("sample")).name).toBe("Sample");
    }
    const count = scenario === "shared-304" ? 2 : 3;
    expect([...hits.values()]).toEqual([count, count]);
  }
);

it.each([
  { initial: "", updated: "*", hitsExpected: 3 },
  { initial: "Accept", updated: "X-Tenant", hitsExpected: 3 },
  { initial: "Accept, Content-Type", updated: "content-type, ACCEPT", hitsExpected: 2 }
])(
  "handles Vary $initial -> $updated across inspection, offerings, and schemas",
  async (scenario) => {
    const hits = new Map<string, number>();
    const transport = mockTransport((url, init) => {
      const count = (hits.get(url.href) ?? 0) + 1;
      hits.set(url.href, count);
      const conditional = new Headers(init?.headers).get("if-none-match");
      if (count === 2) {
        expect(conditional).toBe('"v1"');
        return new Response(null, {
          status: 304,
          headers: { "cache-control": "max-age=600", etag: '"v1"', vary: scenario.updated }
        });
      }
      expect(conditional).toBeNull();
      const schemaRead = url.href === schemaUrl;
      const body = schemaRead
        ? schema
        : url.pathname === "/.well-known/odp"
          ? service
          : { id: "sample", name: "Sample", odp_version: "1.0", schema: { url: schemaUrl } };
      return Response.json(body, {
        headers: {
          "content-type": schemaRead ? "application/schema+json" : "application/odp+json",
          "cache-control": "max-age=0",
          etag: '"v1"',
          ...(scenario.initial === "" ? {} : { vary: scenario.initial })
        }
      });
    });
    vi.mocked(createDefaultTransport).mockReturnValue(transport);
    const cache = createInMemoryOdpCache();
    for (let index = 0; index < 3; index += 1) {
      const client = createOdpServiceClient({ serviceUrl: origin, cache });
      expect(await client.getOffering("sample")).toMatchObject({ attribute_schema: schema });
    }
    expect([...hits.values()]).toEqual(Array(3).fill(scenario.hitsExpected));
  }
);

it("does not let an injected inspector use or replace the anonymous Service Document", async () => {
  const publicTransport = mockTransport(() => odp(service));
  const custom = mockTransport(() => odp({ ...service, name: "Private" }));
  vi.mocked(createDefaultTransport).mockReturnValue(publicTransport);
  const cache = createInMemoryOdpCache();
  const options = { serviceUrl: origin, cache };
  await inspectService(options);
  const client = createOdpServiceClient({ ...options, inspectionTransport: custom });
  expect((await client.inspect()).document.name).toBe("Private");
  expect((await client.inspect()).freshness).toBe("fresh");
  expect(custom).toHaveBeenCalledOnce();
  expect((await inspectService({ ...options, fetch: custom })).document.name).toBe("Private");
  expect((await inspectService(options)).document.name).toBe("Public");
  expect(publicTransport).toHaveBeenCalledOnce();
});

it("rejects an empty partition and coalesces a declared partition with the default inspector", async () => {
  const transport = mockTransport(() => odp(service, "private, max-age=600"));
  vi.mocked(createDefaultTransport).mockReturnValue(transport);
  const options = { serviceUrl: origin, cache: createInMemoryOdpCache() };
  await expect(inspectService({ ...options, cachePartition: "" })).rejects.toThrow(RangeError);
  const isolated = { ...options, cachePartition: "account" };
  await Promise.all([inspectService(isolated), inspectService(isolated)]);
  expect((await inspectService(isolated)).freshness).toBe("fresh");
  expect(transport).toHaveBeenCalledOnce();
});

it("does not share supporting cache records or pending fetches with injected transports", async () => {
  const defaults = mockTransport((url) => {
    if (url.href === schemaUrl)
      return Response.json(
        { ...schema, title: "Public" },
        {
          headers: { "content-type": "application/schema+json", "cache-control": "max-age=600" }
        }
      );
    return odp(
      url.pathname === "/.well-known/odp"
        ? service
        : {
            id: "sample",
            name: "Sample",
            odp_version: "1.0",
            schema: { url: schemaUrl },
            actions: [
              {
                authentication: "not-required",
                id: "buy",
                rel: "purchase",
                http: { href: "/buy", method: "POST", request: { schema: { url: schemaUrl } } }
              }
            ]
          }
    );
  });
  const custom = (title: string) =>
    mockTransport(() =>
      Response.json(
        { ...schema, title },
        {
          headers: { "content-type": "application/schema+json", "cache-control": "max-age=600" }
        }
      )
    );
  vi.mocked(createDefaultTransport).mockReturnValue(defaults);
  const cache = createInMemoryOdpCache();
  const writes: OdpCacheRecord[] = [];
  const options = {
    serviceUrl: origin,
    cache: {
      ...cache,
      async set(record: OdpCacheRecord) {
        writes.push(record);
        await cache.set(record);
      }
    }
  };
  const read = (supportingTransport?: OdpTransport) =>
    createOdpServiceClient({
      ...options,
      ...(supportingTransport === undefined ? {} : { supportingTransport })
    }).getOffering("sample");
  await read();
  const [first, second] = await Promise.all([read(custom("A")), read(custom("B"))]);
  expect(first.attribute_schema?.["title"]).toBe("A");
  expect(second.attribute_schema?.["title"]).toBe("B");
  expect((await read()).attribute_schema?.["title"]).toBe("Public");
  expect(defaults.mock.calls.filter(([url]) => url.href === schemaUrl)).toHaveLength(1);
  const resolved = await createOdpServiceClient(options).resolveAction("sample", "buy");
  expect(resolved).toMatchObject({ request_schema: { title: "Public" } });
  expect(
    writes.filter((record) => record.url === schemaUrl).map((record) => record.resourceClass)
  ).toEqual(["attribute-schema", "action-request-schema"]);
});

it("exposes different resource classes for list and continuation reads", async () => {
  const writes: OdpCacheRecord[] = [];
  const transport = mockTransport((url) =>
    url.pathname === "/.well-known/odp"
      ? odp(service)
      : odp({
          odp_version: "1.0",
          items: [],
          ...(url.pathname === "/odp/next" ? {} : { next: "/odp/next" })
        })
  );
  const cache = createInMemoryOdpCache();
  const client = createOdpServiceClient({
    serviceUrl: origin,
    cachePartition: "test",
    transport,
    cache: {
      ...cache,
      async set(record) {
        writes.push(record);
        await cache.set(record);
      }
    }
  });
  for await (const page of client.listCollections().pages) expect(page.items).toEqual([]);
  for await (const page of client.listOfferings().pages) expect(page.items).toEqual([]);
  expect(writes.map((record) => record.resourceClass)).toEqual([
    "service-document",
    "collection-list",
    "collection-continuation",
    "offering-list",
    "offering-continuation"
  ]);
  expect(writes.filter((record) => record.url === `${origin}/odp/next`)).toHaveLength(2);
});

it("does not borrow a list continuation's fallback for a search continuation", async () => {
  const next = "/odp/next";
  const transport = mockTransport((url) =>
    url.pathname === "/.well-known/odp"
      ? odp(service)
      : Response.json(
          { odp_version: "1.0", items: [] },
          {
            headers: { "content-type": "application/odp+json" }
          }
        )
  );
  const client = createOdpServiceClient({ serviceUrl: origin, cachePartition: "test", transport });
  for await (const page of client.continueListOfferings(next).pages) expect(page.items).toEqual([]);
  for await (const page of client.continueSearchOfferings(next).pages)
    expect(page.items).toEqual([]);
  expect(transport.mock.calls.filter(([url]) => url.pathname === next)).toHaveLength(2);
});
