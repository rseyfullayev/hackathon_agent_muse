import { AIError, generateText } from "../src/services/ai/index.js";

try {
  const { model, latencyMs, usage } = await generateText({ prompt: "Reply with the word ready.", maxTokens: 256 });
  console.log({ model, latencyMs, usage });
} catch (error) {
  console.error(error instanceof AIError ? error.message : "Smoke test failed.");
  process.exitCode = 1;
}
