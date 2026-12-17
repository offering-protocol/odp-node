# @offering-protocol/directory

## 0.6.0

### Minor Changes

- [#81](https://github.com/offering-protocol/odp-node/pull/81) [`5dfb311`](https://github.com/offering-protocol/odp-node/commit/5dfb31131d4406f28a491382c392eb5bde6e438a) Thanks [@nkavian](https://github.com/nkavian)! - Validate Offering search constraints against advertised Service and Collection capabilities.
  Bound automatic read retries for HTTP 429 and 503 and expose caller controls for disabling retries
  and shortening the waiting budget.

## 0.5.0

### Minor Changes

- [#77](https://github.com/offering-protocol/odp-node/pull/77) [`823a0b7`](https://github.com/offering-protocol/odp-node/commit/823a0b76ac13c8227c0382f05f517f19f0eacca5) Thanks [@nkavian](https://github.com/nkavian)! - Expose per-Service Offering search results with provider refinement counts. Honor shared search
  freshness and redirect cache restrictions, scope validators to matching GET targets, and repeat
  stale searches without POST preconditions. Distinguish byte-limit failures and preserve HTTP
  status when an error body is oversized.

## 0.4.2

### Patch Changes

- [#68](https://github.com/offering-protocol/odp-node/pull/68) [`a906d71`](https://github.com/offering-protocol/odp-node/commit/a906d71941b6a90db9f07107b0b9594e140aeeda) Thanks [@nkavian](https://github.com/nkavian)! - Use directory.offeringprotocol.org for production Directory API requests. Keep the sandbox API origin unchanged.

## 0.4.1

### Patch Changes

- [#67](https://github.com/offering-protocol/odp-node/pull/67) [`f5c95a1`](https://github.com/offering-protocol/odp-node/commit/f5c95a16ac086659aadd5f554af7dfd59ae7d43c) Thanks [@nkavian](https://github.com/nkavian)! - Support Arc and Monad payment options in Service advertisements, Agent discovery, and Directory filters and results.

- Updated dependencies [[`f5c95a1`](https://github.com/offering-protocol/odp-node/commit/f5c95a16ac086659aadd5f554af7dfd59ae7d43c)]:
  - @offering-protocol/core@0.4.0

## 0.4.0

### Minor Changes

- [#62](https://github.com/offering-protocol/odp-node/pull/62) [`4131b6a`](https://github.com/offering-protocol/odp-node/commit/4131b6aa6191276197016ae89c10e917469e1556) Thanks [@nkavian](https://github.com/nkavian)! - Replace typed Service-to-Service attribution with publisher metadata in mixed directory results. Preserve additional response fields and accept omitted or null publisher attribution.

## 0.3.0

### Minor Changes

- [#59](https://github.com/offering-protocol/odp-node/pull/59) [`270e8b4`](https://github.com/offering-protocol/odp-node/commit/270e8b433a70892b72a7a56af5f015a8a75d51f1) Thanks [@nkavian](https://github.com/nkavian)! - Support source-aware Directory discovery and source filters for search and suggestions. Mixed results include the exact discovery document URL and allow imported metadata to be absent. Native ODP Service search retains its existing validation contract.

### Patch Changes

- Updated dependencies [[`7f1d59b`](https://github.com/offering-protocol/odp-node/commit/7f1d59b5c86351d4a64dceb76c5919ab1cf4d42b)]:
  - @offering-protocol/core@0.3.8

## 0.2.6

### Patch Changes

- [#54](https://github.com/offering-protocol/odp-node/pull/54) [`73447fc`](https://github.com/offering-protocol/odp-node/commit/73447fc45eda1d8cf59deacd25922617cb19c0c0) Thanks [@nkavian](https://github.com/nkavian)! - Add typed trust protocol filters and facets to Directory search.

- [#58](https://github.com/offering-protocol/odp-node/pull/58) [`857e213`](https://github.com/offering-protocol/odp-node/commit/857e213175ab9324dc33ed86319344ab6fd41932) Thanks [@nkavian](https://github.com/nkavian)! - Support filtered Directory suggestions through POST while retaining Service-only keyword suggestions.

- [#58](https://github.com/offering-protocol/odp-node/pull/58) [`857e213`](https://github.com/offering-protocol/odp-node/commit/857e213175ab9324dc33ed86319344ab6fd41932) Thanks [@nkavian](https://github.com/nkavian)! - Add mixed Service and Collection Directory search, continuation support, and name suggestions. Preserve Service-only discovery methods and expose unknown future result types without discarding their data.

- [#52](https://github.com/offering-protocol/odp-node/pull/52) [`e2befe8`](https://github.com/offering-protocol/odp-node/commit/e2befe8d5f4b9adcc51633834d5f7377eb2f5014) Thanks [@zhoodar](https://github.com/zhoodar)! - Improve ODP conformance, validation, transport safety, caching, and failure handling across the Agent, Directory, and Service packages.

## 0.2.5

### Patch Changes

- [#44](https://github.com/offering-protocol/odp-node/pull/44) [`34d50e2`](https://github.com/offering-protocol/odp-node/commit/34d50e2a55f4d9559a97aab95ffebf91af3b2e75) Thanks [@nkavian](https://github.com/nkavian)! - Keep Service authoring strict while Agent readers isolate unrecognized optional capabilities, unsafe Action extensions, and unsupported protocol descriptors.

- Updated dependencies [[`34d50e2`](https://github.com/offering-protocol/odp-node/commit/34d50e2a55f4d9559a97aab95ffebf91af3b2e75), [`2ffd265`](https://github.com/offering-protocol/odp-node/commit/2ffd2656b82c641b0363d9b795c227a61e788e7a), [`2ffd265`](https://github.com/offering-protocol/odp-node/commit/2ffd2656b82c641b0363d9b795c227a61e788e7a)]:
  - @offering-protocol/core@0.3.6

## 0.2.4

### Patch Changes

- [#31](https://github.com/offering-protocol/odp-node/pull/31) [`2e02552`](https://github.com/offering-protocol/odp-node/commit/2e02552e1ac49d0157e979cc6dfc880c1a9689db) Thanks [@nkavian](https://github.com/nkavian)! - Support optional Service website, documentation, support, and status links.

- Updated dependencies [[`2e02552`](https://github.com/offering-protocol/odp-node/commit/2e02552e1ac49d0157e979cc6dfc880c1a9689db)]:
  - @offering-protocol/core@0.3.2

## 0.2.3

### Patch Changes

- [#28](https://github.com/offering-protocol/odp-node/pull/28) [`2a04125`](https://github.com/offering-protocol/odp-node/commit/2a041253458b7b9762b5d13856b4952c75ce7fc5) Thanks [@nkavian](https://github.com/nkavian)! - Add bounded payment-option advertisements, directory filters, and protocol-option facets.

- Updated dependencies [[`2a04125`](https://github.com/offering-protocol/odp-node/commit/2a041253458b7b9762b5d13856b4952c75ce7fc5)]:
  - @offering-protocol/core@0.3.1

## 0.2.2

### Patch Changes

- [#26](https://github.com/offering-protocol/odp-node/pull/26) [`4fefd79`](https://github.com/offering-protocol/odp-node/commit/4fefd79839af6f69070633d6c78c96ea1d9583c1) Thanks [@nkavian](https://github.com/nkavian)! - Accept an empty directory suggestion result when no indexed keywords match the requested prefix.

## 0.2.1

### Patch Changes

- [#24](https://github.com/offering-protocol/odp-node/pull/24) [`9d32b52`](https://github.com/offering-protocol/odp-node/commit/9d32b52829218ca871ac0603a07d446ac2730b8f) Thanks [@nkavian](https://github.com/nkavian)! - Use the InFlow production and sandbox directory API origins.

- Updated dependencies [[`9d32b52`](https://github.com/offering-protocol/odp-node/commit/9d32b52829218ca871ac0603a07d446ac2730b8f), [`9d32b52`](https://github.com/offering-protocol/odp-node/commit/9d32b52829218ca871ac0603a07d446ac2730b8f)]:
  - @offering-protocol/core@0.3.0

## 0.2.0

### Minor Changes

- [#22](https://github.com/offering-protocol/odp-node/pull/22) [`8cc9c1c`](https://github.com/offering-protocol/odp-node/commit/8cc9c1c2007fc6dc08f30dec745ab4a29ec8d6ba) Thanks [@nkavian](https://github.com/nkavian)! - Implement typed operation, enrollment, payment, and Action authentication descriptors, authenticated-content signals, and access-context cache isolation.

- [#22](https://github.com/offering-protocol/odp-node/pull/22) [`8cc9c1c`](https://github.com/offering-protocol/odp-node/commit/8cc9c1c2007fc6dc08f30dec745ab4a29ec8d6ba) Thanks [@nkavian](https://github.com/nkavian)! - Add validated list and search continuation entry points for short-lived Agent clients.

### Patch Changes

- Updated dependencies [[`8cc9c1c`](https://github.com/offering-protocol/odp-node/commit/8cc9c1c2007fc6dc08f30dec745ab4a29ec8d6ba)]:
  - @offering-protocol/core@0.2.0

## 0.1.0

### Minor Changes

- [#11](https://github.com/offering-protocol/odp-node/pull/11) [`667c819`](https://github.com/offering-protocol/odp-node/commit/667c819bda517163ee248c63ae371cdc0210fa10) Thanks [@nkavian](https://github.com/nkavian)! - Add the canonical production and sandbox Service directory client.

- [#1](https://github.com/offering-protocol/odp-node/pull/1) [`a43822c`](https://github.com/offering-protocol/odp-node/commit/a43822c43933fe638c7cc9c125e08b9a62f26664) Thanks [@nkavian](https://github.com/nkavian)! - Establish the official ODP Node.js package boundaries and repository toolchain.

### Patch Changes

- [#14](https://github.com/offering-protocol/odp-node/pull/14) [`9e3ea26`](https://github.com/offering-protocol/odp-node/commit/9e3ea26171262e983a5c322ebd05dfb7332e433f) Thanks [@nkavian](https://github.com/nkavian)! - Harden bounded streaming, cancellation, Resource Identity checks, static catalog relationships, and stateless continuations across the Node.js reference implementation.

- Updated dependencies [[`b01edad`](https://github.com/offering-protocol/odp-node/commit/b01edad0943e4596a608dc76ba9f62ad38dcb11a), [`be5b7b4`](https://github.com/offering-protocol/odp-node/commit/be5b7b497f72bcdee34ebe457225767c6ddd539e), [`94c5525`](https://github.com/offering-protocol/odp-node/commit/94c5525cee997c9004f6513aaac86fbc10ee110e), [`a43822c`](https://github.com/offering-protocol/odp-node/commit/a43822c43933fe638c7cc9c125e08b9a62f26664), [`ee4879e`](https://github.com/offering-protocol/odp-node/commit/ee4879e01b9d76abc0dbaca22f472e7bc43595d2)]:
  - @offering-protocol/core@0.1.0
