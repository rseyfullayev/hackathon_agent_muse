import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { z } from "zod";
import { AIError, generateJSON, generateText, streamText } from "../src/services/ai/index.js";
import { readConfig } from "../src/services/ai/config.js";

const [mode, ...args] = process.argv.slice(2);
const help = `npm run ai -- [--stream | --schema FILE] [--usage] "prompt"
npm run ai:openai -- "prompt"
npm run ai:codex -- ["initial coding prompt"]

--schema FILE   Validate the reply against a JSON Schema file.
--usage         Write model, latency and reported usage to stderr.
All commands read OPENROUTER_API_KEY from the environment or .env.`;

class CLIError extends Error {}

function launch(command: string, argv: string[], env = process.env) {
  const child = spawnSync(command, argv, { stdio: "inherit", env });
  if (child.error) throw new CLIError(`Could not start ${command}. Check that it is installed and on PATH.`);
  process.exitCode = child.status ?? 1;
}

async function main() {
  if (args.includes("--help") || args.includes("-h")) {
    console.log(help);
    return;
  }
  if (existsSync(".env")) process.loadEnvFile(".env");
  if (mode === "openai") {
    const prompt = args.join(" ");
    if (!prompt.trim()) throw new CLIError("Supply a prompt. Use --help for examples.");
    const { apiKey, model, baseURL } = readConfig();
    launch("openai", ["-b", baseURL, "api", "chat.completions.create", "-m", model, "-g", "user", prompt, "--stream"],
      { ...process.env, OPENAI_API_KEY: apiKey });
    return;
  }
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options: {
    stream: { type: "boolean" }, usage: { type: "boolean" }, schema: { type: "string" },
  } });
  const prompt = positionals.join(" ");
  if (!prompt.trim()) throw new CLIError("Supply a prompt. Use --help for examples.");
  if (values.schema !== undefined && values.stream) throw new CLIError("Choose either --stream or --schema.");
  let response;
  if (values.schema !== undefined) {
    let schema;
    try {
      const document = z.record(z.string(), z.unknown()).parse(JSON.parse(await readFile(values.schema, "utf8")));
      schema = z.fromJSONSchema(document);
    } catch {
      throw new CLIError("Could not load the JSON Schema file. Check its path and schema.");
    }
    const result = await generateJSON({ prompt, schema });
    console.log(JSON.stringify(result.data));
    response = result;
  } else if (values.stream) {
    for await (const event of streamText({ prompt })) {
      if (event.type === "text") process.stdout.write(event.text);
      else response = event.response;
    }
    process.stdout.write("\n");
  } else {
    response = await generateText({ prompt });
    console.log(response.content);
  }
  if (values.usage && response) {
    const { model, usage, latencyMs } = response;
    console.error(JSON.stringify({ model, usage, latencyMs }));
  }
}

try {
  await main();
} catch (error) {
  console.error(error instanceof AIError || error instanceof CLIError ? error.message : "CLI failed. Check the arguments with --help.");
  process.exitCode = 1;
}
