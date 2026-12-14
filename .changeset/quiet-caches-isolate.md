---
"@offering-protocol/agent": minor
---

Isolate ODP cache entries and pending requests by access context. Anonymous shared caches no longer
retain private HTTP responses. Custom inspection transports need an explicit non-secret partition
to share cache entries, and custom supporting transports do not use the shared cache. Cache adapters
can distinguish list, search, continuation, capability, and action schema responses. Existing cache
keys are not reused.
