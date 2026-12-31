import { describe, expect, it } from "vitest";

import { MeshyApiError, RateLimitExceededError, TaskLimitReachedError } from "../types";
import { createBrowserTransport, createDirectTransport, type FetchLike } from "../transport";

interface FetchCall {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

interface StubResponse {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
  /** Raw text override for non-JSON bodies (e.g. an HTML gateway error). */
  text?: string;
}

function stubFetch(responses: StubResponse[]): { fetchImpl: FetchLike; calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  const queue = [...responses];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body });
    const next = queue.shift();
    if (!next) throw new Error("stub fetch exhausted");
    const status = next.status ?? 200;
    const text = next.text ?? JSON.stringify(next.body ?? null);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: new Headers(next.headers),
      text: async () => text,
    };
  };
  return { fetchImpl, calls };
}

describe("createBrowserTransport", () => {
  it("POSTs through the proxy with the x-meshy-key header and a JSON body", async () => {
    const { fetchImpl, calls } = stubFetch([{ body: { id: "mesh-0001" } }]);
    const transport = createBrowserTransport({ getKey: () => "msy_test_key", fetchImpl });

    const json = await transport("/openapi/v2/text-to-3d", {
      method: "POST",
      body: { prompt: "a knight" },
    });

    expect(json).toEqual({ id: "mesh-0001" });
    expect(calls[0]!.url).toBe("/api/meshy/openapi/v2/text-to-3d");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.headers["x-meshy-key"]).toBe("msy_test_key");
    expect(calls[0]!.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(calls[0]!.body!)).toEqual({ prompt: "a knight" });
  });

  it("reads the key at call time, not at construction time", async () => {
    const { fetchImpl, calls } = stubFetch([{ body: {} }, { body: {} }]);
    let key = "first-key";
    const transport = createBrowserTransport({ getKey: () => key, fetchImpl });

    await transport("/openapi/v2/balance");
    key = "second-key";
    await transport("/openapi/v2/balance");

    expect(calls[0]!.headers["x-meshy-key"]).toBe("first-key");
    expect(calls[1]!.headers["x-meshy-key"]).toBe("second-key");
  });

  it("defaults to GET with no body", async () => {
    const { fetchImpl, calls } = stubFetch([{ body: { balance: 500 } }]);
    const transport = createBrowserTransport({ getKey: () => "k", fetchImpl });

    const json = await transport("/openapi/v2/balance");

    expect(json).toEqual({ balance: 500 });
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.body).toBeUndefined();
  });
});

describe("createDirectTransport", () => {
  it("calls api.meshy.ai with a Bearer Authorization header", async () => {
    const { fetchImpl, calls } = stubFetch([{ body: { balance: 240 } }]);
    const transport = createDirectTransport({ apiKey: "msy_live_key", fetchImpl });

    const json = await transport("/openapi/v2/balance");

    expect(json).toEqual({ balance: 240 });
    expect(calls[0]!.url).toBe("https://api.meshy.ai/openapi/v2/balance");
    expect(calls[0]!.headers["Authorization"]).toBe("Bearer msy_live_key");
  });
});

describe("error mapping (shared by both transports)", () => {
  /** Send one request that gets this response; hand back what it threw. */
  const errorFrom = (response: StubResponse): Promise<unknown> => {
    const { fetchImpl } = stubFetch([response]);
    return createDirectTransport({ apiKey: "k", fetchImpl })("/openapi/v2/balance").then(
      () => {
        throw new Error("expected the transport to throw");
      },
      (error: unknown) => error,
    );
  };

  const rateLimited = (headers?: Record<string, string>): StubResponse => ({
    status: 429,
    body: { code: "rate_limit_exceeded", message: "slow down" },
    headers,
  });

  it("throws RateLimitExceededError on a 429 with code rate_limit_exceeded", async () => {
    const error = await errorFrom(rateLimited());

    expect(error).toBeInstanceOf(RateLimitExceededError);
    expect(error).toBeInstanceOf(MeshyApiError);
    expect(error).toMatchObject({
      status: 429,
      code: "rate_limit_exceeded",
      message: "slow down",
      retryAfterMs: null,
    });
  });

  it("reads Retry-After seconds into retryAfterMs", async () => {
    expect(await errorFrom(rateLimited({ "Retry-After": "30" }))).toMatchObject({
      retryAfterMs: 30_000,
    });
  });

  it.each(["soon", "", "-5", "1.5", "Wed, 21 Oct 2026 07:28:00 GMT"])(
    "ignores a Retry-After it can't read as whole seconds: %j",
    async (value) => {
      const error = await errorFrom(rateLimited({ "Retry-After": value }));

      expect(error).toBeInstanceOf(RateLimitExceededError);
      expect(error).toMatchObject({ retryAfterMs: null });
    },
  );

  it("treats a 429 with no readable code as a rate limit, the safe reading", async () => {
    const error = await errorFrom({ status: 429, text: "Too Many Requests" });

    expect(error).toBeInstanceOf(RateLimitExceededError);
    expect(error).toMatchObject({ message: "Too Many Requests" });
  });

  it.each(["pending_task_limit_reached", "concurrent_task_limit_reached"])(
    "throws TaskLimitReachedError on a 429 with code %s, keeping the code",
    async (code) => {
      const error = await errorFrom({ status: 429, body: { code, message: "queue full" } });

      expect(error).toBeInstanceOf(TaskLimitReachedError);
      expect(error).not.toBeInstanceOf(RateLimitExceededError);
      expect(error).toMatchObject({ status: 429, code, message: "queue full" });
    },
  );

  it("throws MeshyApiError with status, code, and message on other failures", async () => {
    const error = await errorFrom({
      status: 402,
      body: { code: "insufficient_credits", message: "no credits" },
    });

    expect(error).toBeInstanceOf(MeshyApiError);
    expect(error).toMatchObject({
      status: 402,
      code: "insufficient_credits",
      message: "no credits",
    });
  });

  it("survives a non-JSON error body", async () => {
    const error = await errorFrom({ status: 502, text: "<html>502 Bad Gateway</html>" });

    expect(error).toBeInstanceOf(MeshyApiError);
    expect(error).toMatchObject({ status: 502, code: null });
    expect((error as MeshyApiError).message).toMatch(/502 Bad Gateway/);
  });
});
