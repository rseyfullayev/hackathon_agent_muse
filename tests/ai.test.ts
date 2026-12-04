import assert from "node:assert/strict";
import { afterEach, before, mock, test } from "node:test";
import OpenAI from "openai";
import { z } from "zod";
import { AIError, generateJSON, generateText, generateWithHistory, streamText } from "../src/services/ai/index.js";
import { getClient } from "../src/services/ai/client.js";
import { readConfig } from "../src/services/ai/config.js";

before(() => {
  process.env.OPENROUTER_API_KEY = "unit-test";
  process.env.OPENROUTER_MODEL = "meta/muse-glimmer-30b";
  process.env.OPENROUTER_BASE_URL = "https://unit-test.invalid";
  // Even a missing SDK mock cannot contact an external host.
  mock.method(globalThis, "fetch", () => { throw new Error("Unexpected network call"); });
});
afterEach(() => { getClient().completions.create = originalCreate; });
const originalCreate = OpenAI.Chat.Completions.prototype.create;

function stub(implementation: (...args: unknown[]) => unknown) {
  return mock.method(getClient().completions, "create", implementation);
}
function completion(content: string) {
  return { model: "reported", choices: [{ message: { content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6, cost: 0 } };
}
function code(expected: AIError["code"]) {
  return (e: unknown) => e instanceof AIError && e.code === expected && !e.message.includes("sensitive");
}

test("configuration validates credentials and destination before use", () => {
  assert.equal(readConfig({ OPENROUTER_API_KEY: "test" }).model, "meta/muse-glimmer-30b");
  const valid = { OPENROUTER_API_KEY: "test" };
  for (const source of [{}, { OPENROUTER_API_KEY: " " }, { ...valid, OPENROUTER_MODEL: "" },
    { ...valid, OPENROUTER_BASE_URL: "http://example.org" },
    { ...valid, OPENROUTER_BASE_URL: "https://user:pass@example.org" }]) {
    assert.throws(() => readConfig(source), code("CONFIG"));
  }
});

test("text preserves raw content, usage, cost and provider model", async () => {
  stub(() => completion(" hello "));
  const response = await generateText({ prompt: "hello" });
  assert.equal(response.content, " hello ");
  assert.equal(response.model, "reported");
  assert.ok(response.latencyMs >= 0);
  assert.deepEqual(response.usage, { inputTokens: 4, outputTokens: 2, totalTokens: 6, costUSD: 0 });
});

test("history forwards overrides and preserves message order", async () => {
  const create = stub(() => ({ ...completion("ok"), usage: undefined }));
  const messages = [{ role: "assistant" as const, content: "previous" }, { role: "user" as const, content: "next" }];
  assert.equal((await generateWithHistory({ messages, systemPrompt: "instructions", model: "override",
    temperature: 0, maxTokens: 7 })).usage, undefined);
  assert.deepEqual(create.mock.calls[0]?.arguments[0], { messages: [{ role: "system", content: "instructions" }, ...messages],
    model: "override", temperature: 0, max_tokens: 7, stream: false });
});

test("invalid generation options are rejected locally", async () => {
  const create = stub(() => completion(""));
  for (const input of [{ prompt: " " }, { prompt: "x", temperature: 3 }, { prompt: "x", maxTokens: 0 }]) {
    await assert.rejects(generateText(input), code("INPUT"));
  }
  assert.equal(create.mock.callCount(), 0);
});

const schema = z.object({ count: z.number().int() });
test("structured JSON sends the schema and returns typed data", async () => {
  const create = stub(() => completion('{"count":4}'));
  const result = await generateJSON({ prompt: "count", schema });
  assert.equal(result.data.count, 4);
  const body = z.object({ response_format: z.unknown() }).parse(create.mock.calls[0]?.arguments[0]);
  assert.deepEqual(body.response_format, { type: "json_schema",
    json_schema: { name: "response", strict: true, schema: z.toJSONSchema(schema, { target: "draft-7", io: "input" }) } });
});

for (const content of ["sensitive invalid JSON", '{"count":"sensitive"}']) {
  test("JSON validation rejects " + (content.startsWith("{") ? "schema mismatch" : "malformed JSON"), async () => {
    const create = stub(() => completion(content));
    await assert.rejects(generateJSON({ prompt: "count", schema }), code("JSON"));
    assert.equal(create.mock.callCount(), 1);
  });
}

for (const [status, expected, attempts] of [[400, "REQUEST", 1], [401, "AUTH", 1], [402, "CREDITS", 1],
  [429, "RATE_LIMIT", 3], [503, "UNAVAILABLE", 3], [408, "TIMEOUT", 3]] as const) {
  test(`maps HTTP ${status} after ${attempts} attempt(s)`, async () => {
    const create = stub(() => { throw new OpenAI.APIError(status, {}, "sensitive", new Headers()); });
    await assert.rejects(generateText({ prompt: "test" }), code(expected));
    assert.equal(create.mock.callCount(), attempts);
  });
}

for (const [error, expected] of [[new OpenAI.APIConnectionError({}), "NETWORK"],
  [new OpenAI.APIConnectionTimeoutError(), "TIMEOUT"]] as const) {
  test(`bounds SDK ${expected} retries`, async () => {
    const create = stub(() => { throw error; });
    await assert.rejects(generateText({ prompt: "test" }), code(expected));
    assert.equal(create.mock.callCount(), 3);
  });
}

test("recovers from transient in-band provider failure", async () => {
  const create = stub(() => completion("ok"));
  create.mock.mockImplementationOnce(() => ({ error: { code: 502 } }));
  assert.equal((await generateText({ prompt: "test" })).content, "ok");
  assert.equal(create.mock.callCount(), 2);
});

test("empty completion is an error", async () => {
  stub(() => completion("  "));
  await assert.rejects(generateText({ prompt: "test" }), code("EMPTY"));
});

async function* chunks() {
  yield { model: "reported", choices: [{ delta: { content: "ok" } }] };
  yield { choices: [{ delta: {}, finish_reason: "stop" }] };
  yield { choices: [], usage: completion("").usage };
}
test("stream delivers text and final usage including trailing usage-only chunks", async () => {
  stub(chunks);
  const events = [];
  for await (const event of streamText({ prompt: "test" })) events.push(event);
  assert.deepEqual(events[0], { type: "text", text: "ok" });
  const last = events.at(-1);
  assert.ok(last?.type === "done");
  assert.equal(last.response.usage?.totalTokens, 6);
  assert.equal(last.response.model, "reported");
  assert.equal(last.response.content, "ok");
});

test("truncated stream fails without replaying visible text", async () => {
  const create = stub(async function* () { yield { choices: [{ delta: { content: "partial" } }] }; });
  const stream = streamText({ prompt: "test" });
  assert.deepEqual((await stream.next()).value, { type: "text", text: "partial" });
  await assert.rejects(stream.next(), code("UNAVAILABLE"));
  assert.equal(create.mock.callCount(), 1);
});
