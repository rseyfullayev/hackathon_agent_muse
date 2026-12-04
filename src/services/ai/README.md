# Server-side OpenRouter integration

From the project root, use Node.js 22+ and npm. Each teammate runs the following once and sets their own key in the resulting local `.env`.

```sh
npm ci
cp -n .env.example .env
```

| Variable | Value |
| --- | --- |
| `OPENROUTER_API_KEY` | Required. Use a personal OpenRouter key or inject a secret in the server environment. |
| `OPENROUTER_MODEL` | Defaults to `meta/muse-glimmer-30b`. |
| `OPENROUTER_BASE_URL` | Defaults to `https://openrouter.ai/api/v1`. Only set this to a trusted HTTPS endpoint because it receives the key. |

Load the environment in the calling Node process (for example, `node --env-file=.env dist/scripts/smoke-ai.js`). Configuration is read on first use. Restart the process after rotating credentials. Import the module only in server code. Keep keys out of browser builds and public environment variables. [Create an OpenRouter key](https://openrouter.ai/settings/keys)

## API

The examples use the relative import from the project's `scripts/` directory. Adjust the path for other callers. TypeScript resolves the Node ESM `.js` extension to the source file.

```ts
generateText(input: TextInput): Promise<AIResponse>
generateJSON<T>(input: JSONInput<T>): Promise<JSONResponse<T>>
generateWithHistory(input: HistoryInput): Promise<AIResponse>
streamText(input: TextInput): AsyncGenerator<StreamEvent, void>
```

Every function accepts optional `systemPrompt`, `model`, `temperature` (0–2), and `maxTokens` (positive integer, default 1024). Omitting temperature uses the provider default. Responses include text, the reported model, and elapsed milliseconds including retries. When token counts are available, `usage` contains `inputTokens`, `outputTokens`, and `totalTokens`. `costUSD` appears only when reported.

```ts
import { z } from "zod";
import { generateText, generateJSON, generateWithHistory, streamText } from "../src/services/ai/index.js";

const text = await generateText({
  prompt: "Suggest a short project name for a tide tracker.",
  systemPrompt: "Use plain English.",
  temperature: 0.3,
  maxTokens: 256,
});
const name = text.content;

const structured = await generateJSON({
  prompt: "List three names for a tide tracker.",
  schema: z.object({ names: z.array(z.string()).length(3) }),
});
const names: string[] = structured.data.names;

const followUp = await generateWithHistory({
  messages: [
    { role: "user", content: "Suggest a name for a tide tracker." },
    { role: "assistant", content: name },
    { role: "user", content: "Explain the name in one sentence." },
  ],
});

for await (const event of streamText({ prompt: "Describe a tide pool." })) {
  if (event.type === "text") process.stdout.write(event.text);
  else console.log(event.response.usage);
}
```

History is supplied by the caller on each request. A system prompt precedes the supplied messages. Streaming yields text deltas and a final `done` event with the full response. Exiting the loop early ends consumption.

## Model capabilities

OpenRouter lists text and image input, text output, temperature, maximum tokens, and structured outputs for Muse Glimmer. This module exposes text messages and chat streaming. Structured generation sends a strict JSON Schema and validates the returned JSON with Zod. Use a Zod schema representable as JSON Schema. Provider schema subsets and output limits vary by endpoint and model override. [Model endpoint metadata](https://openrouter.ai/api/v1/models/meta/muse-glimmer-30b/endpoints) · [Streaming protocol](https://openrouter.ai/docs/api/reference/streaming)

## Verification

```sh
npm run build
npm test
npm run smoke:ai
```

The first two commands work without credentials. Unit tests mock the SDK and block HTTP. The manual smoke command loads `.env`, requests a short completion, and prints the model, latency, and available usage. It requires a funded key and may incur charges, including on retries.

## Troubleshooting

Catch the exported `AIError` and inspect its `code`. Its messages omit credentials, prompts, completions, and raw upstream diagnostics.

| Code | Action |
| --- | --- |
| CONFIG / INPUT | Check server environment, nonblank messages, parameter ranges, and schema compatibility. |
| AUTH / CREDITS | Check key permissions or available OpenRouter balance. |
| RATE_LIMIT | Reduce concurrency or wait before sending another request. |
| TIMEOUT / NETWORK / UNAVAILABLE | Check connectivity and provider availability. |
| REQUEST | Check model access, context length, output limits, and supported parameters. |
| EMPTY / JSON | Check the prompt, schema, and output budget. Truncated JSON fails validation. |

Transient failures receive up to two retries after 250 ms and 500 ms. Each attempt has a 60-second timeout. A stream that has already yielded text surfaces its error immediately so callers can handle partial output.

## Terminal commands

Set your personal key in `.env` or export `OPENROUTER_API_KEY`. All three commands use the configured OpenRouter model and base URL.

```sh
npm run ai -- "Suggest three project names."
npm run ai -- --stream --usage "Describe a tide pool."
npm run --silent ai -- --schema ./schema.json "Suggest a project name."
npm run ai:openai -- "Suggest three project names."
npm run ai:codex -- "Explain the AI module in this repository."
```

For the schema example, save `{"type":"object","properties":{"name":{"type":"string"}},"required":["name"],"additionalProperties":false}` as `schema.json`. The module validates the reply and prints JSON to stdout. Use npm's `--silent` for piping. Usage metadata goes to stderr.

`ai:openai` streams through the Python OpenAI CLI (tested command syntax for 1.11.1). `ai:codex` starts an interactive coding session using the Codex CLI on PATH. Omit the prompt to open its terminal UI. Provider overrides apply to that invocation. With environment-key authentication Codex may display a fallback model metadata warning. Both external commands connect directly to OpenRouter. [Codex provider setup](https://openrouter.ai/docs/cookbook/coding-agents/codex-cli)
