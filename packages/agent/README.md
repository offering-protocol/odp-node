# `@offering-protocol/agent`

Agent-oriented composition across directory discovery and per-Service catalog discovery.

For mixed Directory discovery, use `search()` from `@offering-protocol/directory`. A Collection
result supplies its owning `service.service_origin` and `collection.id`; use those with
`createOdpServiceClient({ serviceUrl: result.service.service_origin })`, inspect the Service, and
call `getCollection(result.collection.id)` to obtain live details. A Directory entry is cached
metadata, not the authoritative Collection. `createOdpAgent`'s cross-Service Offering search uses
the Service-only `searchServices()` method; mixed search does not change that orchestration.

## Install

```sh
npm install @offering-protocol/agent
```

## Cloudflare Workers

Use Node.js for the full Agent workflow. Running Node.js behind Cloudflare's proxy or firewall is
different from executing this package inside a Cloudflare Worker.

Inside Workers, two limitations remain even when core's bundled ODP validators can run:

- **Networking:** Cloudflare Workers do not support all the Node.js networking features used by the
  Agent's default HTTP transport. Replacing that transport with plain `fetch` does not preserve all
  its destination-validation protections.
- **Service-provided schemas:** The Agent retrieves schemas from target Services to validate
  Offering attributes and resolve Actions. Processing those schemas requires generating JavaScript
  during the request, which Cloudflare Workers prohibit. Precompiling the SDK's bundled ODP schemas
  does not address these separately retrieved schemas.

An Offering with an unusable Attribute Schema is returned without its attributes and with a scoped
issue. An Action that needs an unresolved schema cannot be fully resolved. Do not treat successful
Service inspection as proof that all Agent operations work in Workers.

These restrictions do not disable normal schema retrieval on Node.js. The Agent retrieves the
supporting documents it needs, subject to its existing network and resource limits.

For hosting an ODP catalog rather than calling other Services, use the
[Service package's Workers example](../../examples/odp-service-cloudflare/README.md).

## Discover Offerings Across Services

`createOdpAgent` searches the canonical directory and then searches each matching Service. Results
are emitted in directory order, while Service requests run with bounded concurrency. A failed
Service produces an `issue` event without discarding results from other Services.

```ts
import { createOdpAgent } from "@offering-protocol/agent";

const agent = createOdpAgent({ environment: "sandbox" });

for await (const event of agent.searchOfferingsAcrossServices({
  services: { filters: { keywords: ["gpu"] } },
  offerings: { filters: [{ id: "region", operator: "eq", value: "us-west" }] }
})) {
  if (event.type === "offering") useOffering(event.service, event.offering);
  else reportServiceIssue(event.service, event.issue);
}
```

The defaults search at most 10 Services, retain at most 10 terse Offerings per Service, and run four
Service searches concurrently. Callers can lower or raise those bounds within the documented
limits. The directory endpoint remains fixed by the selected production or sandbox environment.

Applications can supply `serviceClient` to configure authentication, payment-capable transport,
localization, persistent caching, or access-context cache partitions for each discovered Service.

Use `searchOfferingsByService` on the Agent returned by `createOdpAgent` to retain the
initial page's refinement groups for each Service, including Services with no items. Counts
describe the full search even when `maxOfferingsPerService` caps the returned items.
A failed continuation yields the validated result followed immediately by an issue for the
same Service. Consume both events. The flattened iterator emits the retained Offerings before
the issue. A failure before the first valid page yields just the issue.

Use `client.searchOfferingsDetails(options)` for the initial page and its refinement
diagnostics. The result contains `page` and `refinements`. Grouped search exposes the same
metadata in `refinementDetails` on the result event. Each `resolved` entry pairs an accepted
group with its effective definition. Each entry in `issues` identifies the rejected filter
by `filterId` and `kind`. An unresolved definition is reported as `unresolved_filter`.
An omitted requested group is allowed. Ordinary searches also omit rejected groups.
A continuation failure produces a separate issue event after the retained result.

```ts
for await (const result of agent.searchOfferingsByService({
  offerings: { query: "gpu", refinements: ["region"] },
  maxOfferingsPerService: 5
})) {
  if (result.type === "issue") reportServiceIssue(result.service, result.issue);
  else useCatalog(result.service, result.items, result.refinements);
}
```

## Inspect a Service

`inspectService` retrieves `/.well-known/odp`, validates the Service Document, and returns the
normalized capabilities an agent needs before navigating the catalog.

```ts
import { createInMemoryOdpCache, inspectService } from "@offering-protocol/agent";

const cache = createInMemoryOdpCache();
const service = await inspectService({
  serviceUrl: "https://compute.example",
  acceptLanguage: "en",
  cache
});

service.capabilities.operations;
service.capabilities.enrollment;
service.capabilities.payments;
service.capabilities.trust;
```

Inspection filters unrecognized enrollment, payment, and trust protocol descriptors for compatible
ODP versions. Recognized descriptors remain subject to the complete Service Document contract.

The agent package owns HTTP freshness, validation, conditional revalidation, redirect safety, and
request coalescing. Responses without explicit freshness metadata receive a four-hour fallback.
Explicit `Cache-Control` and `Expires` metadata takes precedence.

The default transport resolves every destination, rejects non-public addresses, pins connections to
the validated address, and does not inherit proxy settings. Local HTTP development is disabled by
default. Set `allowLocalNetwork: true` only for an explicit `localhost`, `127.0.0.1`, or `[::1]`
Service. A caller-supplied transport owns equivalent network policy.

Applications that need persistence can implement `OdpCache`. The interface stores opaque cache
records only; applications do not need to reproduce HTTP cache policy. Cache keys partition request
variants such as `Accept-Language`.

The built-in in-memory cache is optional. Without a supplied cache, each inspection fetches a fresh
Service Document.

## Navigate Collections

`createOdpServiceClient` refreshes Service inspection through its cache and exposes lazy item and
page iterables. It uses only operations advertised by the Service Document and creates an in-memory
cache when the application does not supply persistent storage.

Service Document, Collection, search, and search-definition fallback lifetimes are independently
configurable through `cacheFallbacks`; protocol defaults apply when they are omitted.

```ts
const odp = createOdpServiceClient({ serviceUrl: "https://compute.example", cache });
const results = odp.searchCollections({ parent_id: null });

for await (const collection of results.items) {
  useCollection(collection);
}
```

Applications can inject a fetch-compatible `transport` that handles live AEP, MPP, or x402
challenges. The client preserves response headers on `OdpRequestError` for that composition.
Catalog caching is disabled for a custom transport unless the non-secret `cachePartition` value
identifies its stable access context. A custom inspection transport without a partition uses a
cache local to its Service client; standalone `inspectService` bypasses the supplied cache in that
case. The default anonymous cache never retains responses marked `Cache-Control: private`.

Initial search responses are cached only when the Service supplies explicit freshness through
`Cache-Control` or `Expires`. The cache and request coalescer distinguish the complete search body,
representation, language, and access context. A search response without explicit freshness is not
stored. The configurable search fallback does not make it cacheable. Only shared caches use
`s-maxage`. A stale POST search starts at the original endpoint without GET validators.

Every redirect must permit storage. Cached results are fresh only while every redirect and the
target remain fresh. A redirect without explicit freshness requires a new source lookup.
Validators apply only to a matching GET destination. Persistent cache adapters should preserve
`finalMethod` and `redirectExpiresAt` with each record.

The `items` and `pages` iterables are independent. Iterating both starts two traversals, allowing
each consumer to stop without advancing or buffering the other.

Short-lived clients can resume a Service-provided `next` reference with `continueListCollections`,
`continueSearchCollections`, `continueListOfferings`, or `continueSearchOfferings`. Continuations
are retrieved with GET and remain subject to the same-origin, response, redirect, and traversal
limits as an uninterrupted sequence.

`getCollectionSearchCapabilities` returns validated Filter Definitions, Sort Definitions with their
filters resolved, and scoped `issues`. Callers do not need to retrieve linked definition pages,
merge Service and Collection scopes, or resolve sort references.

## Discover Offerings

The same client lists all accessible Offerings, lists direct members of one Collection, performs
structured Offering search, retrieves Offering details, and resolves the effective search
capabilities for either the Service or one Collection.

```ts
const results = odp.searchOfferings({
  collection_id: "compute",
  filters: [{ id: "region", operator: "eq", value: "us-west" }],
  refinements: ["region"]
});

for await (const offering of results.items) {
  useOffering(offering);
}
```

Offering retrieval uses a five-minute fallback freshness when the response does not supply HTTP
cache metadata. Search responses retain the explicit-freshness-only behavior described above.

Full Offering retrieval resolves and bundles the referenced JSON Schema, validates `attributes`,
and returns the self-contained schema as `attribute_schema`. Invalid or unavailable attributes are
omitted and described in the result's scoped `issues` array. Terse retrieval does not perform this
enrichment. Cross-document schema composition uses `$ref`; `$dynamicRef` accepts only a fragment
reference such as `#node`.

Attribute Schema processing is limited to 256 KiB per document, 16 documents, eight reference
levels, one MiB for the complete graph, and 30 seconds for graph resolution. Regular-expression
patterns are limited to 1,000 characters and patterns containing nested unbounded quantifiers are
rejected. Validation stops at the first error. These are SDK safety ceilings; callers can impose a
shorter deadline with an `AbortSignal` but cannot raise the ceilings.

Action targets are normalized to absolute URLs during full Offering retrieval. Their supporting
documents remain lazy: `resolveAction(offeringId, actionId)` resolves a compact request schema or
validates an OpenAPI 3.1 document and selects its unique `operation_id`. It never invokes the
Action. An OpenAPI Action may omit its `url` when the Service Document declares
`http.openapi.url`; an Action URL overrides that Service-wide default.

```ts
const offering = await odp.getOffering("gpu-h100");

if (offering.actions?.some(({ id }) => id === "quote")) {
  const quote = await odp.resolveAction(offering.id, "quote");
  inspectAction(quote);
}
```

Attribute Schema and OpenAPI retrieval uses `supportingTransport`, which defaults to anonymous
`fetch` rather than the catalog `transport`. A custom supporting transport must not attach
credentials and does not use the shared cache. The default supporting transport can reuse
anonymous entries. OpenAPI documents are limited to one MiB and 32 JSON nesting levels.

## Errors

Catalog and supporting document byte limits throw `OdpResponseTooLargeError`, a `RangeError`
with code `response_too_large` and a byte `limit`. Inspection uses the same code on
`OdpInspectionError`. Discovery preserves a Service failure in `issue.cause`. Attribute Schema
and capability failures expose the size code on their scoped issue. An oversized error body
is discarded while the HTTP status is retained.

`OdpInspectionError` reports an invalid or unavailable Service Document. Catalog HTTP failures use
`OdpRequestError`, which preserves the response status, headers, and parsed ODP Problem Details when
available. Invalid protocol resources throw `OdpValidationError` from the Core package. Federated
discovery converts an individual Service failure into an `issue` event so other Service results
remain available.

## Related Documentation

- [Directory integration](../directory/README.md)
- [Core models and validation](../core/README.md)
- [Service integration](../service/README.md)
- [Runnable Agent example](../../examples/odp-agent-discovery/README.md)
- [Normative specification and schemas](https://www.offeringprotocol.org/)

## Offering search inputs

Direct and federated searches validate selectors against each Service's effective catalog.
A missing Collection source or unresolved capability source leaves unknown selectors eligible.
Known contradictions and quarantined identifiers fail before the search POST. Decimal values
in an `in` expression compare numerically and date-times compare by instant.

An `OdpValidationError` for an Offering search request carries an issue path and keyword.
For catalog constraints, `filter` and `sort` identify the unsupported ID in `params.id`.
The `operator` issue also includes the requested operator and `allowed` operators. A `value`
issue includes the filter ID, operator and expected type. A `refinement` issue supplies
the unsupported IDs in `params.ids`. Federated searches preserve this error as `issue.cause`.

## Read retries

A read operation shares up to three retries and 30 seconds of scheduled waiting across
redirects and pages. Eligible 429 and 503 responses honor a valid `Retry-After` within
the remaining budget. A 503 without a delay uses exponential backoff with jitter.
Malformed delays and a missing delay on 429 return the HTTP failure immediately.

Set `readRetry: false` on the client to disable retries. Use `readRetry: { maxWaitMs: 1000 }`
to reduce the cumulative wait or `deadlineMs` for an absolute retry cutoff in Unix milliseconds.
Pass an `AbortSignal` to cancel an operation, including an in-flight request or pending delay.

For `createOdpAgent`, Directory reads and concurrent SDK Service clients share the same
budget. A Service client can further restrict retries. Custom transports and independently
implemented clients control their own behavior. The SDK never invokes Actions.
