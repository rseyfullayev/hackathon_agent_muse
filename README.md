# Use Muse in Codex CLI

Run `./muse` in a terminal in this project. It launches the native Codex interactive interface with Muse Glimmer via OpenRouter. Use its normal prompts, file tools, approvals and follow-ups.

## Team setup

1. Install Codex CLI and put `codex` on PATH. The launcher uses Bash and Python 3's standard library. It works on macOS, Linux and WSL. [Codex installation](https://developers.openai.com/codex/cli/)
2. Run `cp -n .env.example .env` and enter your personal OpenRouter key in the private `.env` once. Nonempty project settings override exported OpenRouter settings.
3. Run `./muse` or supply an opening task:

   ```sh
   ./muse "Walk me through this repository."
   ```

The launcher passes per-session provider settings to Codex. Requests use your OpenRouter balance. [OpenRouter's Codex guide](https://openrouter.ai/docs/cookbook/coding-agents/codex-cli)

## Presentation totals

Run `./muse --usage` for the local totals, or combine copies of teammates' logs:

```sh
./muse --usage muse-usage-alex.jsonl muse-usage-sam.jsonl
```

During a launched session the tracker reads Codex's native local session events and appends a row to the Git-ignored `muse-usage.jsonl` when a turn ends. Token counts are changes in Codex's cumulative counters across that turn, including multiple model calls. The summary shows coverage and deduplicates copied events. It accepts logs from the earlier chat launcher as well. Sessions with unavailable local event history cannot be measured. The log contains metadata only. [TypeScript application setup](src/services/ai/README.md)
