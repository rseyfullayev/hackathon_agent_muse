import { env } from "node:process";
import { z } from "zod";
import { AIError } from "./errors.js";

const environment = z.object({
  OPENROUTER_API_KEY: z.string().trim().min(1),
  OPENROUTER_MODEL: z.string().trim().min(1).default("meta/muse-glimmer-30b"),
  OPENROUTER_BASE_URL: z.url({ protocol: /^https$/ }).default("https://openrouter.ai/api/v1"),
});

export function readConfig(source: NodeJS.ProcessEnv = env) {
  if ("window" in globalThis) throw new AIError("CONFIG");
  const result = environment.safeParse(source);
  if (!result.success) throw new AIError("CONFIG");
  const { OPENROUTER_API_KEY: apiKey, OPENROUTER_MODEL: model, OPENROUTER_BASE_URL: baseURL } = result.data;
  const url = new URL(baseURL);
  if (url.username || url.password || url.search || url.hash) throw new AIError("CONFIG");
  return { apiKey, model, baseURL };
}

export const options = z.object({
  model: z.string().trim().min(1).optional(),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().positive().default(1024),
  systemPrompt: z.string().trim().min(1).optional(),
});
