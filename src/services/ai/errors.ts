import OpenAI from "openai";

const descriptions = {
  CONFIG: "Check the server's OpenRouter configuration.",
  INPUT: "Invalid generation options or messages.",
  AUTH: "OpenRouter rejected the credentials or permissions.",
  CREDITS: "Insufficient OpenRouter credits.",
  RATE_LIMIT: "OpenRouter rate limit reached.",
  NETWORK: "Could not connect to OpenRouter.",
  TIMEOUT: "OpenRouter request timed out.",
  UNAVAILABLE: "The provider could not complete the request.",
  REQUEST: "OpenRouter rejected the request.",
  EMPTY: "The model returned no text.",
  JSON: "The model response failed JSON validation.",
} as const;

export class AIError extends Error {
  constructor(readonly code: keyof typeof descriptions, readonly status?: number) {
    super(descriptions[code]);
    this.name = "AIError";
  }
}

export function fromStatus(status?: number): AIError {
  switch (status) {
    case 401: case 403: return new AIError("AUTH", status);
    case 402: return new AIError("CREDITS", status);
    case 408: case 504: return new AIError("TIMEOUT", status);
    case 429: return new AIError("RATE_LIMIT", status);
    default: return new AIError(status === undefined || status >= 500 ? "UNAVAILABLE" : "REQUEST", status);
  }
}

export function normalize(error: unknown): AIError {
  if (error instanceof AIError) return error;
  if (error instanceof OpenAI.APIConnectionTimeoutError) return new AIError("TIMEOUT");
  if (error instanceof OpenAI.APIConnectionError || error instanceof TypeError) return new AIError("NETWORK");
  if (error instanceof OpenAI.APIError) {
    const code = Number(error.code ?? error.error?.code);
    return fromStatus(error.status ?? (Number.isInteger(code) && code > 0 ? code : undefined));
  }
  return new AIError("UNAVAILABLE");
}
