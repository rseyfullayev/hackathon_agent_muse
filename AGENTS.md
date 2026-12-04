# Muse token tracking

## Task for each team prompt

Use the project launcher, `./muse`, for tracked sessions. Each submitted prompt or follow-up is one event. The launcher records the model, UTC timestamp, event ID, outcome and Codex-reported input, output and total token counts in `muse-usage.jsonl`. Let the launcher write the event once. Keep prompts, replies, API keys and estimates out of the usage file.

## Presentation task

When asked for token usage, run `./muse --usage` in the project. Report the number of prompts, the number with recorded usage, and the measured input, output and total tokens. Missing counts mean usage is unknown. A chat response or demo screenshot is insufficient evidence for a token count.

For team totals, gather a copy of each teammate's log with a distinct filename and pass all paths to `./muse --usage`. Duplicate event IDs count once. State which team logs and sessions the figures cover. The tracker covers native Codex sessions started through ./muse.
