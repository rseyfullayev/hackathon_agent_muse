import OpenAI from "openai";
import { readConfig } from "./config.js";

function initialize() {
  const { model, apiKey, baseURL } = readConfig();
  const sdk = new OpenAI({ apiKey, baseURL, maxRetries: 0, timeout: 60_000, logLevel: "off" });
  return { model, completions: sdk.chat.completions };
}

let client: ReturnType<typeof initialize> | undefined;
export function getClient() {
  return client ??= initialize();
}
