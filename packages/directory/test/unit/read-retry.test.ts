import { afterEach, expect, it, vi } from "vitest";
import { createDirectoryClient, type ReadRetryPolicy } from "../../src/index.js";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function failure(status: number, delay?: string) {
  return new Response(null, {
    status,
    headers: delay === undefined ? {} : { "Retry-After": delay }
  });
}

it("bounds attempts and cumulative waiting using Retry-After and caller limits", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  async function check(
    status: number,
    delay: string | undefined,
    attempts: number,
    elapsed: number,
    readRetry?: ReadRetryPolicy
  ) {
    const transport = vi.fn(() => Promise.resolve(failure(status, delay)));
    const directory = createDirectoryClient({
      transport,
      ...(readRetry === undefined ? {} : { readRetry })
    });
    const start = Date.now();
    const result = expect(
      directory.searchServices().pages[Symbol.asyncIterator]().next()
    ).rejects.toMatchObject({ status });
    await vi.runAllTimersAsync();
    await result;
    expect(transport).toHaveBeenCalledTimes(attempts);
    expect(Date.now() - start).toBe(elapsed);
  }
  for (const status of [429, 503]) {
    await check(status, "0", 4, 0);
    await check(status, "10", 4, 30000);
    await check(status, "30", 2, 30000);
    for (const bad of [
      "31",
      "60",
      "bad",
      "-1",
      "1.5",
      "Wed, 31 Feb 2021 00:00:00 GMT",
      "9999999999999999999999"
    ])
      await check(status, bad, 1, 0);
    await check(status, "0", 1, 0, false);
    await check(status, "1", 2, 1000, { maxWaitMs: 1500 });
    await check(status, "1", 1, 0, { deadlineMs: Date.now() + 500 });
    await check(status, new Date(Date.now() + 1000).toUTCString(), 4, 1000);
  }
  await check(429, undefined, 1, 0);
  await check(503, undefined, 4, 2625);
  for (const status of [401, 402, 403, 410, 422, 500, 502]) await check(status, "0", 1, 0);
});

it("recovers without replaying the redirect or completed pages", async () => {
  const calls: string[] = [];
  const client = createDirectoryClient({
    transport: (input, init) => {
      calls.push(
        String(init?.method) + " " + (input instanceof Request ? input.url : String(input))
      );
      const attempt = calls.length;
      if (attempt === 1)
        return Promise.resolve(
          new Response(null, { status: 303, headers: { location: "/start" } })
        );
      if (attempt === 3) return Promise.resolve(Response.json({ items: [], next: "/more" }));
      return Promise.resolve(failure(429, "0"));
    }
  });
  const pages = client.searchServices().pages[Symbol.asyncIterator]();
  await pages.next();
  await expect(pages.next()).rejects.toMatchObject({ status: 429 });
  expect(calls.map((call) => call.replace("https://directory.offeringprotocol.org", ""))).toEqual([
    "POST /v1/services/search",
    "GET /start",
    "GET /start",
    "GET /more",
    "GET /more",
    "GET /more"
  ]);
});

it("aborts a pending wait before a second dispatch", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const transport = vi.fn(() => Promise.resolve(failure(429, "5")));
  const directory = createDirectoryClient({ transport });
  const pending = directory
    .searchServices({}, { signal: controller.signal })
    .pages[Symbol.asyncIterator]()
    .next();
  await vi.advanceTimersByTimeAsync(10);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await vi.advanceTimersByTimeAsync(6000);
  expect(transport).toHaveBeenCalledTimes(1);
});
