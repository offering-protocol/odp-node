import { describe, expect, it, vi } from "vitest";

import {
  OdpRequestError,
  createOdpAgent,
  createOdpServiceClient,
  type FederatedDiscoveryEvent
} from "../../src/index.js";

const serviceDocument = {
  odp_version: "1.0",
  name: "Example",
  description: "Example catalog",
  language: "en",
  localizations: ["en"],
  operations: [
    { authentication: "not-required", name: "list-offerings" },
    { authentication: "not-required", name: "get-offering" },
    { authentication: "not-required", name: "search-offerings" }
  ],
  search_capabilities: {
    filters: {
      inline: [
        {
          id: "stock",
          title: "Filter",
          description: "Filter",
          operators: ["eq"],
          type: "boolean",
          refinable: true
        }
      ]
    }
  },
  http: { endpoint_base: "/odp" }
};

function directoryService(origin: string, name: string) {
  return {
    service_origin: origin,
    name,
    description: `${name} catalog`,
    language: "en",
    localizations: ["en"],
    operations: [
      { authentication: "not-required", name: "list-offerings" },
      { authentication: "not-required", name: "get-offering" },
      { authentication: "not-required", name: "search-offerings" }
    ],
    indexed_at: "2026-08-02T00:00:00Z"
  };
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/odp+json" }
  });
}

function directoryJson(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    headers: { "content-type": "application/json" }
  });
}

describe("ODP agent", () => {
  it("searches bounded Services concurrently and emits results in directory order", async () => {
    const services = [
      directoryService("https://slow.example", "Slow"),
      directoryService("https://fast.example", "Fast"),
      directoryService("https://later.example", "Later")
    ];
    let releaseSlow: (() => void) | undefined;
    const slow = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let fastCompleted = false;
    let active = 0;
    let maximumActive = 0;

    const directoryTransport = vi.fn(() => Promise.resolve(directoryJson({ items: services })));
    const agent = createOdpAgent({
      environment: "sandbox",
      directoryTransport,
      serviceClient(service) {
        return createOdpServiceClient({
          serviceUrl: service.service_origin,
          transport: vi.fn(async (input) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname === "/.well-known/odp") return json(serviceDocument);
            active += 1;
            maximumActive = Math.max(maximumActive, active);
            if (service.name === "Slow") await slow;
            if (service.name === "Fast") fastCompleted = true;
            active -= 1;
            return json({
              odp_version: "1.0",
              items: [{ id: service.name.toLowerCase(), name: service.name }]
            });
          }),
          cachePartition: "test"
        });
      }
    });

    const collect = async (): Promise<FederatedDiscoveryEvent[]> => {
      const events: FederatedDiscoveryEvent[] = [];
      for await (const event of agent.searchOfferingsAcrossServices({
        services: { query: "compute" },
        offerings: { query: "gpu" },
        concurrency: 2,
        maxServices: 3,
        maxOfferingsPerService: 1
      }))
        events.push(event);
      return events;
    };
    const result = collect();
    await vi.waitFor(() => expect(fastCompleted).toBe(true));
    releaseSlow?.();
    const events = await result;

    expect(agent.environment).toBe("sandbox");
    expect(maximumActive).toBe(2);
    expect(events.map((event) => event?.service.name)).toEqual(["Slow", "Fast", "Later"]);
    expect(directoryTransport).toHaveBeenCalledWith(
      new URL("https://sandbox.inflowpay.ai/v1/services/search"),
      expect.objectContaining({ method: "POST" })
    );
  });

  it("reports one Service failure without discarding successful results", async () => {
    const services = [
      directoryService("https://bad.example", "Bad"),
      directoryService("https://good.example", "Good")
    ];
    const agent = createOdpAgent({
      directoryTransport: vi.fn(() => Promise.resolve(directoryJson({ items: services }))),
      serviceClient(service) {
        return createOdpServiceClient({
          serviceUrl: service.service_origin,
          transport: vi.fn((input) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname === "/.well-known/odp") return Promise.resolve(json(serviceDocument));
            if (service.name === "Bad") return Promise.resolve(json({ title: "Unavailable" }, 503));
            return Promise.resolve(
              json({ odp_version: "1.0", items: [{ id: "good", name: "Good" }] })
            );
          }),
          cachePartition: "test"
        });
      }
    });

    const events = [];
    for await (const event of agent.searchOfferingsAcrossServices()) events.push(event);

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: "issue", service: { name: "Bad" } });
    expect(events[1]).toMatchObject({
      type: "offering",
      service: { name: "Good" },
      offering: { id: "good" }
    });
  });

  it("rejects invalid orchestration bounds before making a request", async () => {
    const directoryTransport = vi.fn(() => Promise.resolve(directoryJson({ items: [] })));
    const iterator = createOdpAgent({ directoryTransport })
      .searchOfferingsAcrossServices({ concurrency: 17 })
      [Symbol.asyncIterator]();
    await expect(iterator.next()).rejects.toThrow(
      "concurrency must be an integer from 1 through 16"
    );
    expect(directoryTransport).not.toHaveBeenCalled();
  });
  it("does not leave a rejected Service search unhandled when the consumer stops early", async () => {
    const services = [
      directoryService("https://one.example", "One"),
      directoryService("https://two.example", "Two"),
      directoryService("https://three.example", "Three")
    ];
    const unhandled: unknown[] = [];
    const capture = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", capture);
    try {
      const agent = createOdpAgent({
        directoryTransport: vi.fn(() => Promise.resolve(directoryJson({ items: services }))),
        serviceClient(service) {
          return createOdpServiceClient({
            serviceUrl: service.service_origin,
            transport: vi.fn(async (input) => {
              const url = new URL(input instanceof Request ? input.url : String(input));
              if (url.pathname === "/.well-known/odp") return json(serviceDocument);
              if (service.name !== "One") {
                // Long enough that this search is still in flight when the consumer breaks.
                await new Promise((resolve) => setTimeout(resolve, 10));
                throw new Error("service exploded");
              }
              return json({ odp_version: "1.0", items: [{ id: "one", name: "One" }] });
            }),
            cachePartition: "test"
          });
        }
      });

      for await (const event of agent.searchOfferingsAcrossServices({ concurrency: 3 })) {
        expect(event.type).toBe("offering");
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      // Every scheduled search used to be an unattended promise; one rejecting after the consumer
      // stopped brought the process down under Node's default rejection handling.
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", capture);
    }
  });

  it("stops in-flight Service searches once the consumer stops iterating", async () => {
    const services = [
      directoryService("https://one.example", "One"),
      directoryService("https://two.example", "Two")
    ];
    const signals: AbortSignal[] = [];
    const agent = createOdpAgent({
      directoryTransport: vi.fn(() => Promise.resolve(directoryJson({ items: services }))),
      serviceClient(service) {
        return createOdpServiceClient({
          serviceUrl: service.service_origin,
          transport: vi.fn(async (input: URL, init?: RequestInit) => {
            const url = new URL(String(input));
            if (url.pathname === "/.well-known/odp") return json(serviceDocument);
            const signal = init?.signal;
            if (signal instanceof AbortSignal) signals.push(signal);
            if (service.name === "Two") await new Promise((resolve) => setTimeout(resolve, 20));
            return json({
              odp_version: "1.0",
              items: [{ id: service.name.toLowerCase(), name: service.name }]
            });
          }),
          cachePartition: "test"
        });
      }
    });

    for await (const event of agent.searchOfferingsAcrossServices({ concurrency: 2 })) {
      void event;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("holds concurrency at the bound even when a task is submitted mid-release", async () => {
    // `createScheduler` is not exported, so exercise it through the public path with a bound of 1.
    const services = Array.from({ length: 4 }, (_value, index) =>
      directoryService(`https://s${String(index)}.example`, `S${String(index)}`)
    );
    let active = 0;
    let maximumActive = 0;
    const agent = createOdpAgent({
      directoryTransport: vi.fn(() => Promise.resolve(directoryJson({ items: services }))),
      serviceClient(service) {
        return createOdpServiceClient({
          serviceUrl: service.service_origin,
          transport: vi.fn(async (input) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname === "/.well-known/odp") return json(serviceDocument);
            active += 1;
            maximumActive = Math.max(maximumActive, active);
            await new Promise((resolve) => setTimeout(resolve, 5));
            active -= 1;
            return json({ odp_version: "1.0", items: [{ id: "x", name: service.name }] });
          }),
          cachePartition: "test"
        });
      }
    });
    const events = [];
    for await (const event of agent.searchOfferingsAcrossServices({ concurrency: 1 }))
      events.push(event);
    expect(events).toHaveLength(4);
    expect(maximumActive).toBe(1);
  });

  it("surfaces an abort as an abort rather than a per-Service issue", async () => {
    const controller = new AbortController();
    const agent = createOdpAgent({
      directoryTransport: vi.fn(() =>
        Promise.resolve(directoryJson({ items: [directoryService("https://one.example", "One")] }))
      ),
      serviceClient(service) {
        return createOdpServiceClient({
          serviceUrl: service.service_origin,
          transport: vi.fn(async (input: URL, init?: RequestInit) => {
            const url = new URL(String(input));
            if (url.pathname === "/.well-known/odp") return json(serviceDocument);
            controller.abort();
            await new Promise((resolve) => setTimeout(resolve, 1));
            init?.signal?.throwIfAborted();
            return json({ odp_version: "1.0", items: [] });
          }),
          cachePartition: "test"
        });
      }
    });
    await expect(
      (async () => {
        await drain(agent.searchOfferingsAcrossServices({ signal: controller.signal }));
      })()
    ).rejects.toThrow();
  });

  it("uses list-collection-offerings when only a Collection is named", async () => {
    const paths: string[] = [];
    const agent = createOdpAgent({
      directoryTransport: vi.fn(() =>
        Promise.resolve(directoryJson({ items: [directoryService("https://one.example", "One")] }))
      ),
      serviceClient(service) {
        return createOdpServiceClient({
          serviceUrl: service.service_origin,
          transport: vi.fn((input) => {
            const url = new URL(input instanceof Request ? input.url : String(input));
            if (url.pathname === "/.well-known/odp")
              return Promise.resolve(
                json({
                  ...serviceDocument,
                  operations: [
                    ...serviceDocument.operations,
                    { authentication: "not-required", name: "list-collection-offerings" }
                  ]
                })
              );
            paths.push(url.pathname);
            return Promise.resolve({ odp_version: "1.0", items: [] }).then((value) => json(value));
          }),
          cachePartition: "test"
        });
      }
    });
    await drain(agent.searchOfferingsAcrossServices({ offerings: { collection_id: "compute" } }));
    expect(paths).toEqual(["/odp/collections/compute/offerings"]);
  });
});

/** Consumes an async iterable for its side effects, without binding an unused loop variable. */
async function drain(iterable: AsyncIterable<unknown>): Promise<void> {
  for await (const item of iterable) void item;
}

it("keeps initial provider groups alongside capped, empty and failed results", async () => {
  const services = ["one", "two", "empty", "incompatible"].map((name) =>
    directoryService("https://" + name + ".example", name)
  );
  const requests: string[] = [];
  const agent = createOdpAgent({
    directoryTransport: () => Promise.resolve(directoryJson({ items: services })),
    serviceClient: (service) =>
      createOdpServiceClient({
        serviceUrl: service.service_origin,
        transport: (url) => {
          if (url.pathname === "/.well-known/odp")
            return Promise.resolve(
              json(
                service.name === "incompatible"
                  ? { ...serviceDocument, operations: serviceDocument.operations.slice(0, 2) }
                  : service.name === "two"
                    ? {
                        ...serviceDocument,
                        search_capabilities: {
                          filters: {
                            inline: serviceDocument.search_capabilities.filters.inline.map(
                              (filter) => ({ ...filter, type: "string" })
                            )
                          }
                        }
                      }
                    : serviceDocument
              )
            );
          requests.push(url.pathname + url.search);
          const first = service.name === "one";
          if (service.name === "empty")
            return Promise.resolve(json({ odp_version: "1.0", items: [] }));
          if (url.pathname === "/next")
            return Promise.resolve(
              json({
                odp_version: "1.0",
                items: [
                  { id: "b", name: "B" },
                  { id: "c", name: "C" }
                ],
                next: "/unused"
              })
            );
          return Promise.resolve(
            json({
              odp_version: "1.0",
              items: [{ id: "a", name: "A" }],
              next: "/next?cursor=a%2Fb",
              refinements: [
                {
                  filter_id: "stock",
                  values: [{ value: first ? true : "true", count: first ? 40 : 70 }]
                }
              ]
            })
          );
        }
      })
  });
  const request = {
    offerings: { query: "plants", refinements: ["stock"] },
    maxOfferingsPerService: 2
  };
  const results = [];
  for await (const result of agent.searchOfferingsByService(request)) results.push(result);
  expect(results).toMatchObject([
    {
      type: "result",
      service: { name: "one" },
      items: [{ id: "a" }, { id: "b" }],
      refinements: [{ filter_id: "stock", values: [{ value: true, count: 40 }] }]
    },
    {
      type: "result",
      service: { name: "two" },
      items: [{ id: "a" }, { id: "b" }],
      refinements: [{ filter_id: "stock", values: [{ value: "true", count: 70 }] }]
    },
    { type: "result", service: { name: "empty" }, items: [], refinements: [] },
    { type: "issue", service: { name: "incompatible" } }
  ]);
  expect(requests.filter((path) => path === "/next?cursor=a%2Fb")).toHaveLength(2);
  expect(requests).toHaveLength(5);
  const events = [];
  for await (const event of agent.searchOfferingsAcrossServices(request)) events.push(event.type);
  expect(events).toEqual(["offering", "offering", "offering", "offering", "issue"]);
});

it("keeps typed byte limits in aggregate Directory and Service failures", async () => {
  const oversized = () =>
    Promise.resolve(
      new Response("x".repeat(524289), { headers: { "content-type": "application/json" } })
    );
  const directory = createOdpAgent({ directoryTransport: oversized });
  await expect(
    directory.searchOfferingsByService()[Symbol.asyncIterator]().next()
  ).rejects.toMatchObject({ code: "response_too_large" });
  const agent = createOdpAgent({
    directoryTransport: () =>
      Promise.resolve(directoryJson({ items: [directoryService("https://one.example", "One")] })),
    serviceClient: ({ service_origin }) =>
      createOdpServiceClient({
        serviceUrl: service_origin,
        transport: (url) =>
          Promise.resolve(
            url.pathname === "/.well-known/odp"
              ? json(serviceDocument)
              : json({ padding: "x".repeat(524289) })
          )
      })
  });
  await expect(
    agent.searchOfferingsByService()[Symbol.asyncIterator]().next()
  ).resolves.toMatchObject({
    value: { type: "issue", issue: { cause: { code: "response_too_large" } } }
  });
});

describe.each(["search", "browse", "collection"])("%s partial discovery", (mode) => {
  it.each(["429", "invalid", "first", "cap", "abort"])("handles %s", async (scenario) => {
    const items = Array.from({ length: 10 }, (_, i) => ({ id: "plant" + i, name: "Plant" }));
    const groups =
      mode === "search" ? [{ filter_id: "stock", values: [{ value: true, count: 40 }] }] : [];
    const services = ["one", "two"].map((name) =>
      directoryService("https://" + name + ".example", name)
    );
    const controller = new AbortController();
    const paths: string[] = [];
    const agent = createOdpAgent({
      directoryTransport: () => Promise.resolve(directoryJson({ items: services })),
      serviceClient: (service) =>
        createOdpServiceClient({
          serviceUrl: service.service_origin,
          transport: (url) => {
            if (url.pathname === "/.well-known/odp")
              return Promise.resolve(
                json({
                  ...serviceDocument,
                  operations: [
                    ...serviceDocument.operations,
                    { authentication: "not-required", name: "list-collection-offerings" }
                  ]
                })
              );
            if (service.name === "two")
              return Promise.resolve(
                json({ odp_version: "1.0", items: [{ id: "other", name: "Other" }] })
              );
            paths.push(url.pathname);
            if (url.pathname === "/next") {
              if (scenario === "abort") {
                controller.abort();
                return Promise.reject(new DOMException("Aborted", "AbortError"));
              }
              if (scenario === "invalid")
                return Promise.resolve(json({ odp_version: "1.0", items: [...items, {}] }));
            }
            if (scenario === "first" || url.pathname === "/next")
              return Promise.resolve(
                new Response(null, { status: 429, headers: { "Retry-After": "60" } })
              );
            return Promise.resolve(
              json({
                odp_version: "1.0",
                items,
                next: "/next",
                ...(groups.length ? { refinements: groups } : {})
              })
            );
          }
        })
    });
    const request = {
      offerings:
        mode === "search"
          ? { query: "plants", refinements: ["stock"] }
          : mode === "collection"
            ? { collection_id: "plants" }
            : {},
      maxOfferingsPerService: scenario === "cap" ? 10 : 11,
      signal: controller.signal
    };
    const firstPath =
      mode === "search"
        ? "/odp/offerings/search"
        : mode === "collection"
          ? "/odp/collections/plants/offerings"
          : "/odp/offerings";
    if (scenario === "abort") {
      await expect(drain(agent.searchOfferingsByService(request))).rejects.toMatchObject({
        name: "AbortError"
      });
      expect(paths).toEqual([firstPath, "/next"]);
      return;
    }
    for (const flat of [false, true]) {
      paths.length = 0;
      const events = [];
      const stream = flat
        ? agent.searchOfferingsAcrossServices(request)
        : agent.searchOfferingsByService(request);
      for await (const event of stream) events.push(event);
      const success = flat
        ? items.map((offering) => ({ type: "offering", offering }))
        : [{ type: "result", items, refinements: groups }];
      expect(events).toMatchObject([
        ...(scenario === "first" ? [] : success),
        ...(scenario === "cap" ? [] : [{ type: "issue", service: { name: "one" } }]),
        flat
          ? { type: "offering", service: { name: "two" }, offering: { id: "other" } }
          : { type: "result", service: { name: "two" }, items: [{ id: "other" }] }
      ]);
      const issue = events.find((event) => event.type === "issue");
      if (scenario === "429" || scenario === "first") {
        expect(issue?.issue.cause).toBeInstanceOf(OdpRequestError);
        expect(issue?.issue.cause).toMatchObject({ status: 429 });
      }
      expect(paths).toEqual(
        scenario === "first" || scenario === "cap" ? [firstPath] : [firstPath, "/next"]
      );
    }
  });
});

it("shares retries across Directory, concurrent Services and continuation reads", async () => {
  const services = ["one", "two", "unaffected"].map((name) =>
    directoryService("https://" + name + ".example", name)
  );
  let directoryCalls = 0;
  const first: string[] = [];
  const continuations: string[] = [];
  const transient = () => new Response(null, { status: 429, headers: { "retry-after": "0" } });
  const agent = createOdpAgent({
    directoryTransport: () =>
      Promise.resolve(++directoryCalls === 1 ? transient() : directoryJson({ items: services })),
    serviceClient: (service) =>
      createOdpServiceClient({
        serviceUrl: service.service_origin,
        transport: (url) => {
          if (url.pathname === "/.well-known/odp") return Promise.resolve(json(serviceDocument));
          if (url.pathname === "/more") {
            continuations.push(service.name);
            return Promise.resolve(transient());
          }
          first.push(service.name);
          return Promise.resolve(
            json({
              odp_version: "1.0",
              items: [{ id: "p", name: "Plant" }],
              refinements: [{ filter_id: "stock", values: [{ value: true, count: 40 }] }],
              ...(service.name === "unaffected" ? {} : { next: "/more" })
            })
          );
        }
      })
  });
  const events = [];
  for await (const event of agent.searchOfferingsByService({
    offerings: { query: "plant", refinements: ["stock"] }
  }))
    events.push(event);
  expect(events.map((e) => [e.service.name, e.type])).toEqual([
    ["one", "result"],
    ["one", "issue"],
    ["two", "result"],
    ["two", "issue"],
    ["unaffected", "result"]
  ]);
  for (const e of events)
    if (e.type === "result") {
      expect(e.items).toHaveLength(1);
      expect(e.refinements).toMatchObject([{ values: [{ count: 40 }] }]);
    } else expect(e.issue.cause).toMatchObject({ status: 429 });
  expect(directoryCalls).toBe(2);
  expect(first.sort()).toEqual(["one", "two", "unaffected"]);
  expect(continuations).toHaveLength(4);
});

it.each([false, true])(
  "applies caller retry controls across inspection, POST and redirected reads: %s",
  async (enabled) => {
    const paths: string[] = [];
    const client = createOdpServiceClient({
      serviceUrl: "https://one.example",
      ...(enabled ? {} : { readRetry: false as const }),
      transport: (url, init) => {
        paths.push(String(init?.method) + " " + url.pathname);
        if (paths.length === 2) return Promise.resolve(json(serviceDocument));
        if (paths.length === 4)
          return Promise.resolve(
            new Response(null, { status: 307, headers: { location: "/redirected" } })
          );
        if (paths.length === 6)
          return Promise.resolve(
            json({ odp_version: "1.0", items: [{ id: "p", name: "Plant" }], next: "/more" })
          );
        return Promise.resolve(
          new Response(null, { status: 503, headers: { "Retry-After": "0" } })
        );
      }
    });
    const pages = client.searchOfferings({ query: "plant" }).pages[Symbol.asyncIterator]();
    if (enabled) await pages.next();
    await expect(pages.next()).rejects.toMatchObject({ status: 503 });
    const inspection = "GET /.well-known/odp";
    const search = "POST /odp/offerings/search";
    expect(paths).toEqual(
      enabled
        ? [
            inspection,
            inspection,
            search,
            search,
            "POST /redirected",
            "POST /redirected",
            "GET /more"
          ]
        : [inspection]
    );
  }
);

it("isolates invalid refinements from accepted counts and a later HTTP failure", async () => {
  const paths: string[] = [];
  const group = {
    filter_id: "label",
    values: [{ value: "true", count: 43, count_relation: "lower_bound" }]
  };
  const document = {
    ...serviceDocument,
    search_capabilities: {
      filters: {
        inline: ["stock", "label", "price", "omitted"].map((id) => ({
          id,
          title: id,
          description: id,
          operators: ["eq"],
          refinable: true,
          type: id === "stock" ? "boolean" : id === "price" ? "decimal" : "string"
        }))
      }
    }
  };
  const client = createOdpServiceClient({
    serviceUrl: "https://one.example",
    transport: (url, init) => {
      paths.push(String(init?.method) + url.pathname);
      if (url.pathname === "/.well-known/odp") return Promise.resolve(json(document));
      if (url.pathname === "/next")
        return Promise.resolve(
          new Response(null, { status: 429, headers: { "Retry-After": "60" } })
        );
      return Promise.resolve(
        json({
          odp_version: "1.0",
          items: [{ id: "a", name: "A" }],
          next: "/next",
          refinements: [
            { filter_id: "stock", values: [{ value: "true", count: 1 }] },
            group,
            { filter_id: "local", values: [{ value: true, count: 2 }] },
            {
              filter_id: "price",
              values: [
                { value: "1.00", count: 3 },
                { value: "1.0", count: 4 }
              ]
            }
          ]
        })
      );
    }
  });
  const request = {
    query: "a",
    collection_id: "plants",
    refinements: ["stock", "label", "price", "local", "omitted"]
  };
  const expected = {
    resolved: [{ definition: { id: "label", type: "string" }, group }],
    issues: [
      { filterId: "stock", kind: "invalid_value" },
      { filterId: "local", kind: "unresolved_filter" },
      { filterId: "price", kind: "duplicate_value" }
    ]
  };
  const details = await client.searchOfferingsDetails(request);
  expect(details.page).toMatchObject({ items: [{ id: "a" }], refinements: [group] });
  expect(details.refinements).toMatchObject(expected);
  expect(paths).toEqual(["GET/.well-known/odp", "POST/odp/offerings/search"]);
  paths.length = 0;
  const full = await client.searchOfferingsDetails({ ...request, representation: "full" });
  expect(full.refinements).toMatchObject(expected);
  expect(paths).toEqual(["POST/odp/offerings/search"]);
  paths.length = 0;
  const ordinary = await client.searchOfferings(request).pages[Symbol.asyncIterator]().next();
  expect(ordinary.value).toEqual(details.page);
  expect(paths).toEqual(["POST/odp/offerings/search"]);
  paths.length = 0;
  const agent = createOdpAgent({
    directoryTransport: () =>
      Promise.resolve(directoryJson({ items: [directoryService("https://one.example", "One")] })),
    serviceClient: () => client
  });
  const events = [];
  for await (const event of agent.searchOfferingsByService({ offerings: request }))
    events.push(event);
  expect(events).toMatchObject([
    { type: "result", items: [{ id: "a" }], refinements: [group], refinementDetails: expected },
    { type: "issue", issue: { cause: { status: 429 } } }
  ]);
  expect(paths).toEqual(["POST/odp/offerings/search", "GET/next"]);
});
