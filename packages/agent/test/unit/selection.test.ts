import { expect, it, vi } from "vitest";
import {
  createOdpAgent,
  createInMemoryOdpCache,
  createOdpServiceClient,
  type OfferingSearchOptions
} from "../../src/index.js";

const document = {
  odp_version: "1.0",
  name: "Plants",
  description: "Plants",
  language: "en",
  localizations: ["en"],
  operations: ["list-offerings", "get-offering", "search-offerings"].map((name) => ({
    name,
    authentication: "not-required"
  })),
  http: { endpoint_base: "/odp" }
};
const origin = "https://one.example";
const entry = { ...document, service_origin: origin, indexed_at: "2026-08-02T00:00:00Z" };
const page = { odp_version: "1.0", items: [{ id: "a", name: "A" }] };
const json = (value: unknown) =>
  Response.json(value, { headers: { "content-type": "application/odp+json" } });
const filter = (value: unknown, id = "kind", operator = "eq") => ({
  filters: [{ id, operator, value }]
});
const cases: [Omit<OfferingSearchOptions, "representation">, string, string, string][] = [
  [{ ...filter("red"), sort: "by-kind" }, "", "sort", ""],
  [filter(12), "value", "", "value"],
  [filter(["red"], "kind", "in"), "operator", "", "operator"],
  [{ sort: "absent" }, "sort", "sort", ""],
  [{ refinements: ["absent"] }, "refinement", "", "refinement"],
  [{ collection_id: "plants", ...filter("plant", "missing") }, "", "", ""],
  [{ collection_id: "plants", ...filter(12) }, "value", "", "value"],
  [filter("plant", "missing"), "filter", "", "filter"],
  [{ collection_id: "plants", sort: "by-kind" }, "", "sort", ""],
  [{ collection_id: "plants", sort: "local" }, "", "", ""],
  [{ refinements: ["colour"] }, "refinement", "", "refinement"]
];

it.each(["direct", "grouped", "flat"])(
  "validates %s queries against each source before dispatch",
  async (mode) => {
    for (const source of ["inline", "filters", "sorts"])
      for (const [fields, full, noFilters, noSorts] of cases) {
        const request = { query: "plant", ...fields };
        const keyword = source === "inline" ? full : source === "filters" ? noFilters : noSorts;
        const calls: string[] = [];
        const def = {
          id: "kind",
          type: "string",
          operators: ["eq"],
          title: "Kind",
          description: "Kind"
        };
        const capabilities = {
          filters: {
            inline: [
              { ...def, refinable: true },
              { ...def, id: "colour" }
            ]
          },
          sorts: {
            inline: [
              {
                id: "by-kind",
                title: "Kind",
                description: "Kind",
                keys: [{ filter_id: "kind", direction: "ascending", missing: "last" }]
              }
            ]
          },
          ...(source === "inline" ? {} : { [source]: { linked: { href: "/source" } } })
        };
        const service = createOdpServiceClient({
          serviceUrl: origin,
          transport: (url, init) => {
            calls.push(String(init?.method) + url.pathname);
            if (url.pathname === "/.well-known/odp")
              return Promise.resolve(json({ ...document, search_capabilities: capabilities }));
            if (url.pathname === "/source")
              return Promise.resolve(
                new Response(null, { status: 503, headers: { "retry-after": "60" } })
              );
            expect(JSON.parse(typeof init?.body === "string" ? init.body : "null")).toMatchObject(
              request
            );
            return Promise.resolve(json(page));
          }
        });
        const issue = {
          name: "OdpValidationError",
          documentType: "Offering search request",
          issues: [{ keyword }]
        };
        if (mode === "direct") {
          const read = service.searchOfferings(request).pages[Symbol.asyncIterator]().next();
          if (keyword) await expect(read).rejects.toMatchObject(issue);
          else expect((await read).value).toMatchObject(page);
        } else {
          const agent = createOdpAgent({
            directoryTransport: () => Promise.resolve(Response.json({ items: [entry] })),
            serviceClient: () => service
          });
          const events =
            mode === "grouped"
              ? agent.searchOfferingsByService({ offerings: request })
              : agent.searchOfferingsAcrossServices({ offerings: request });
          const results = [];
          for await (const event of events) results.push(event);
          expect(results).toMatchObject([
            keyword
              ? { type: "issue", issue: { cause: issue } }
              : { type: mode === "flat" ? "offering" : "result" }
          ]);
        }
        expect(calls).toEqual([
          "GET/.well-known/odp",
          ...(source === "inline" ? [] : ["GET/source"]),
          ...(keyword ? [] : ["POST/odp/offerings/search"])
        ]);
      }
  }
);

it("keeps structured type guidance and compares in values by their advertised type", async () => {
  for (const [kind, values, valid] of [
    ["decimal", ["1.00", "1.0"], false],
    ["decimal", ["-0.0", "0"], false],
    ["decimal", ["1.00000000000000001", "1.00000000000000002"], true],
    ["date-time", ["2024-03-01T00:30:00.1Z", "2024-02-29T19:30:00.100-05:00"], false],
    ["date-time", ["2024-03-01T00:30:00.000000001Z", "2024-03-01T00:30:00.000000002Z"], true],
    ["date", ["2023-02-29"], false],
    ["date", ["2024-02-29"], true],
    ["integer", [1], true],
    ["integer", [1.5], false],
    ["number", ["1.5"], false],
    ["decimal", [1], false],
    ["decimal", ["1."], false],
    ["date-time", [1], false],
    ["date-time", ["2024-03-01"], false],
    ["date-time", ["2024-03-01 00:30:00Z"], false],
    ["number", [1.5], true],
    ["boolean", [true, "true"], false],
    ["string", ["1.0", "1.00"], true]
  ] as const) {
    let posts = 0;
    const service = createOdpServiceClient({
      serviceUrl: origin,
      transport: (url) => {
        if (url.pathname === "/.well-known/odp")
          return Promise.resolve(
            json({
              ...document,
              search_capabilities: {
                filters: {
                  inline: [
                    {
                      id: "kind",
                      type: kind,
                      operators: ["in"],
                      title: "Kind",
                      description: "Kind"
                    }
                  ]
                }
              }
            })
          );
        posts++;
        return Promise.resolve(json(page));
      }
    });
    const read = service
      .searchOfferings(filter(values, "kind", "in"))
      .pages[Symbol.asyncIterator]()
      .next();
    if (valid) await read;
    else
      await expect(read).rejects.toMatchObject({
        issues: [
          {
            path: "/filters/0/value",
            keyword: "value",
            params: { id: "kind", expected: kind, operator: "in" }
          }
        ]
      });
    expect(posts).toBe(valid ? 1 : 0);
  }
});

it("validates a shared request independently on each Service", async () => {
  const posts: string[] = [];
  const agent = createOdpAgent({
    directoryTransport: () =>
      Promise.resolve(
        Response.json({
          items: [entry, { ...entry, name: "Other", service_origin: "https://two.example" }]
        })
      ),
    serviceClient: (s) =>
      createOdpServiceClient({
        serviceUrl: s.service_origin,
        transport: (url) => {
          if (url.pathname === "/.well-known/odp")
            return Promise.resolve(
              json({
                ...document,
                search_capabilities: {
                  filters: {
                    inline: [
                      {
                        id: "kind",
                        type: s.service_origin === origin ? "boolean" : "string",
                        title: "Kind",
                        description: "Kind",
                        operators: ["eq"]
                      }
                    ]
                  }
                }
              })
            );
          posts.push(url.origin);
          return Promise.resolve(json(page));
        }
      })
  });
  const results = [];
  for await (const event of agent.searchOfferingsByService({ offerings: filter("red") }))
    results.push(event);
  expect(results).toMatchObject([
    {
      type: "issue",
      service: { service_origin: origin },
      issue: {
        cause: { issues: [{ keyword: "value", params: { id: "kind", expected: "boolean" } }] }
      }
    },
    { type: "result", items: page.items }
  ]);
  expect(posts).toEqual(["https://two.example"]);
});

it("isolates simultaneous inspection retries when clients share a cache", async () => {
  const cache = createInMemoryOdpCache();
  const transport = vi.fn(() =>
    Promise.resolve(new Response(null, { status: 503, headers: { "retry-after": "0" } }))
  );
  const options = { cache, cachePartition: "test", transport, serviceUrl: origin };
  const result = await Promise.allSettled([
    createOdpServiceClient(options).inspect(),
    createOdpServiceClient({ ...options, readRetry: false }).inspect()
  ]);
  expect(result.map((value) => value.status)).toEqual(["rejected", "rejected"]);
  expect(transport).toHaveBeenCalledTimes(5);
});

it("applies disabled retries to the default Directory transport", async () => {
  const fetch = vi.fn(() =>
    Promise.resolve(new Response(null, { status: 429, headers: { "retry-after": "0" } }))
  );
  vi.stubGlobal("fetch", fetch);
  try {
    const results = createOdpAgent({ readRetry: false }).searchOfferingsByService();
    await expect(results[Symbol.asyncIterator]().next()).rejects.toMatchObject({ status: 429 });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    vi.unstubAllGlobals();
  }
});
