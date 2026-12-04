import type { z } from "zod";
import type { options } from "./config.js";

export type AIOptions = z.input<typeof options>;
export interface TextInput extends AIOptions { prompt: string }
export interface AIMessage { role: "user" | "assistant" | "system"; content: string }
export interface HistoryInput extends AIOptions { messages: readonly AIMessage[] }
export interface JSONInput<T> extends TextInput { schema: z.ZodType<T> }

export interface AIResponse {
  content: string;
  model: string;
  usage?: { inputTokens: number; outputTokens: number; totalTokens: number; costUSD?: number };
  latencyMs: number;
}
export interface JSONResponse<T> extends AIResponse { data: T }
export type StreamEvent = { type: "text"; text: string } | { type: "done"; response: AIResponse };
