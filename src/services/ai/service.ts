import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import type { ChatCompletionCreateParamsBase } from "openai/resources/chat/completions";
import { getClient } from "./client.js";
import { options } from "./config.js";
import { AIError, fromStatus, normalize } from "./errors.js";
import type { AIResponse, HistoryInput, JSONInput, JSONResponse, StreamEvent, TextInput } from "./types.js";

const history = options.extend({
  messages: z.array(z.object({
    role: z.enum(["user", "assistant", "system"]),
    content: z.string().refine(text => text.trim().length > 0),
  })).min(1),
});

function request(input: HistoryInput): ChatCompletionCreateParamsBase {
  const parsed = history.safeParse(input);
  if (!parsed.success) throw new AIError("INPUT");
  const { messages, systemPrompt, temperature, maxTokens, model } = parsed.data;
  if (systemPrompt) messages.unshift({ role: "system", content: systemPrompt });
  return { messages, model: model ?? getClient().model, temperature, max_tokens: maxTokens };
}

function withPrompt(input: TextInput): HistoryInput {
  return { ...input, messages: [{ role: "user", content: input.prompt }] };
}

const reportedUsage = z.object({
  prompt_tokens: z.number().int().nonnegative(),
  completion_tokens: z.number().int().nonnegative(),
  total_tokens: z.number().int().nonnegative(),
  cost: z.number().nonnegative().nullish(),
});

function usage(value: unknown): AIResponse["usage"] {
  const parsed = reportedUsage.safeParse(value);
  if (!parsed.success) return undefined;
  const { prompt_tokens, completion_tokens, total_tokens, cost } = parsed.data;
  return { inputTokens: prompt_tokens, outputTokens: completion_tokens, totalTokens: total_tokens,
    ...(cost != null && { costUSD: cost }) };
}

function checkProvider(value: object, finishReason?: string | null) {
  if ("error" in value && value.error) {
    const status = z.object({ code: z.number() }).safeParse(value.error);
    throw fromStatus(status.success ? status.data.code : undefined);
  }
  if (finishReason === "error") throw new AIError("UNAVAILABLE");
}

async function backoff(error: unknown, attempt: number) {
  const failure = normalize(error);
  if (attempt >= 2 || !["TIMEOUT", "NETWORK", "UNAVAILABLE", "RATE_LIMIT"].includes(failure.code)) throw failure;
  await delay(250 * 2 ** attempt);
}

async function complete(body: ChatCompletionCreateParamsBase): Promise<AIResponse> {
  const { completions } = getClient();
  const start = performance.now();
  for (let attempt = 0; ; attempt++) {
    const deadline = AbortSignal.timeout(60_000);
    try {
      const result = await completions.create({ ...body, stream: false }, { signal: deadline });
      const choice = result.choices?.[0];
      checkProvider(result, choice?.finish_reason);
      const content = choice?.message?.content;
      if (!content?.trim()) throw new AIError("EMPTY");
      return { content, model: result.model, usage: usage(result.usage), latencyMs: Math.round(performance.now() - start) };
    } catch (error) {
      await backoff(deadline.aborted ? new AIError("TIMEOUT") : error, attempt);
    }
  }
}

export async function generateWithHistory(input: HistoryInput): Promise<AIResponse> {
  return complete(request(input));
}

export async function generateText(input: TextInput): Promise<AIResponse> {
  return generateWithHistory(withPrompt(input));
}

export async function generateJSON<T>(input: JSONInput<T>): Promise<JSONResponse<T>> {
  const body = request(withPrompt(input));
  let schema;
  try {
    schema = z.toJSONSchema(input.schema, { target: "draft-7", io: "input" });
  } catch {
    throw new AIError("INPUT");
  }
  const result = await complete({ ...body, response_format: {
    type: "json_schema", json_schema: { name: "response", strict: true, schema },
  } });
  try {
    const data = await input.schema.parseAsync(JSON.parse(result.content));
    return { ...result, data };
  } catch {
    throw new AIError("JSON");
  }
}

export async function* streamText(input: TextInput): AsyncGenerator<StreamEvent, void> {
  const body = request(withPrompt(input));
  const { completions } = getClient();
  const start = performance.now();
  for (let attempt = 0; ; attempt++) {
    let content = "";
    let model = body.model;
    let finished = false;
    let tokens: AIResponse["usage"];
    const deadline = AbortSignal.timeout(60_000);
    try {
      const stream = await completions.create({ ...body, stream: true, stream_options: { include_usage: true } }, { signal: deadline });
      for await (const chunk of stream) {
        const choice = chunk.choices?.[0];
        checkProvider(chunk, choice?.finish_reason);
        model = chunk.model || model;
        if (choice?.finish_reason) finished = true;
        if (chunk.usage) tokens = usage(chunk.usage) ?? tokens;
        const text = choice?.delta?.content;
        if (text) {
          content += text;
          yield { type: "text", text };
        }
      }
      if (deadline.aborted) throw new AIError("TIMEOUT");
      if (!finished) throw new AIError("UNAVAILABLE");
      if (!content.trim()) throw new AIError("EMPTY");
      yield { type: "done", response: { model, content, usage: tokens, latencyMs: Math.round(performance.now() - start) } };
      return;
    } catch (error) {
      const failure = deadline.aborted ? new AIError("TIMEOUT") : normalize(error);
      if (content) throw failure;
      await backoff(failure, attempt);
    }
  }
}
