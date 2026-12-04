"""Launch the native Codex terminal and collect its turn-level token usage."""
import argparse
from collections import Counter
from datetime import datetime, timezone, timedelta
import fcntl
import getpass
import json
import os
from pathlib import Path
import subprocess
import sys
import time
import shutil
from uuid import uuid4

LOG = Path("muse-usage.jsonl")
FIELDS = ("prompt_tokens", "completion_tokens", "total_tokens")


def configuration():
    values = dict(os.environ)
    path = Path(".env")
    if path.exists():
        for line in path.read_text().splitlines():
            key, sep, value = line.partition("=")
            key = key.strip()
            if sep and key in ("OPENROUTER_API_KEY", "OPENROUTER_MODEL", "OPENROUTER_BASE_URL"):
                value = value.strip()
                if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                    value = value[1:-1]
                if value:
                    values[key] = value
    if not values.get("OPENROUTER_API_KEY", "").strip():
        if not sys.stdin.isatty():
            raise ValueError("Set OPENROUTER_API_KEY in .env to use Muse.")
        values["OPENROUTER_API_KEY"] = getpass.getpass("OpenRouter key for this session: ").strip()
    if not values["OPENROUTER_API_KEY"]:
        raise ValueError("An OpenRouter key is required.")
    return values


def record(row):
    # Parallel terminals can share the same append-only file.
    with LOG.open("a", encoding="utf-8") as output:
        fcntl.flock(output, fcntl.LOCK_EX)
        output.write(json.dumps(row) + "\n")
        output.flush()


def summary(paths):
    counts = Counter()
    totals = Counter()
    seen = set()
    for path in paths:
        with path.open(encoding="utf-8") as source:
            fcntl.flock(source, fcntl.LOCK_SH)
            for number, line in enumerate(source, 1):
                try:
                    row = json.loads(line)
                    event = row["id"]
                    if not isinstance(event, str) or not event:
                        raise ValueError
                    if event in seen:
                        continue
                    status = row["status"]
                    if status not in ("completed", "failed", "interrupted"):
                        raise ValueError
                    usage = row["usage"]
                    if usage is not None:
                        if not all(type(usage[k]) is int and usage[k] >= 0 for k in FIELDS):
                            raise ValueError
                        totals.update({k: usage[k] for k in FIELDS})
                        counts["measured"] += 1
                    counts[status] += 1
                    seen.add(event)
                except (ValueError, KeyError, TypeError):
                    raise ValueError(f"Invalid usage record in {path} at line {number}.") from None
    print(f"Prompts: {len(seen)} ({counts['completed']} completed, {counts['failed']} failed, "
          f"{counts['interrupted']} interrupted)")
    print(f"Recorded usage available: {counts['measured']}/{len(seen)} prompts")
    for label, field in zip(("Input tokens", "Output tokens", "Total tokens"), FIELDS):
        value = format(totals[field], ",") if counts["measured"] else "unavailable"
        print(f"{label}: {value}")


class Rollout:
    """Read only new complete lines and difference cumulative counters across turns."""

    def __init__(self, path, model):
        self.path = path
        self.offset = 0
        self.model = model
        self.total = (0, 0, 0)
        self.turn = None

    def finish(self, status):
        if self.turn:
            self.turn["status"] = status
            record(self.turn)
            self.turn = None

    def read(self):
        with self.path.open("rb") as source:
            source.seek(self.offset)
            for line in source:
                if not line.endswith(b"\n"):
                    break
                self.offset += len(line)
                item = json.loads(line)
                event = item.get("payload", {})
                if item["type"] == "turn_context" and self.turn:
                    self.turn["model"] = event.get("model", self.model)
                if item["type"] != "event_msg":
                    continue
                kind = event.get("type")
                if kind in ("task_started", "turn_started"):
                    self.finish("interrupted")
                    self.start = self.total
                    self.turn = {"id": event["turn_id"], "time_utc": item["timestamp"],
                                 "model": self.model, "usage": None}
                elif kind == "token_count":
                    usage = (event.get("info") or {}).get("total_token_usage") or {}
                    counts = tuple(usage.get(k) for k in ("input_tokens", "output_tokens", "total_tokens"))
                    if all(type(n) is int and n >= 0 for n in counts):
                        self.total = counts
                        if self.turn and counts != self.start:
                            delta = [n - prev for n, prev in zip(counts, self.start)]
                            self.turn["usage"] = dict(zip(FIELDS, delta)) if min(delta) >= 0 else None
                elif self.turn and event.get("turn_id") == self.turn["id"]:
                    if kind in ("task_complete", "turn_complete"):
                        self.finish("failed" if event.get("error") else "completed")
                    elif kind == "turn_aborted":
                        self.finish("interrupted")


def launch(prompt):
    executable = shutil.which("codex")
    if not executable:
        raise ValueError("Install Codex CLI and make codex available on PATH.")
    config = configuration()
    model = config.get("OPENROUTER_MODEL") or "meta/muse-glimmer-30b"
    base = config.get("OPENROUTER_BASE_URL") or "https://openrouter.ai/api/v1"
    if not base.startswith("https://"):
        raise ValueError("OPENROUTER_BASE_URL must use HTTPS.")
    # A per-launch provider id distinguishes simultaneous Codex sessions in the same folder.
    provider = "muse_" + uuid4().hex
    args = [executable, "--no-daemon", "-m", model, "-c", "model_provider=" + json.dumps(provider)]
    for key, value in {"name": "OpenRouter", "base_url": base, "wire_api": "responses",
                       "env_key": "OPENROUTER_API_KEY"}.items():
        args.extend(["-c", f"model_providers.{provider}.{key}={json.dumps(value)}"])
    if prompt:
        args.extend(["--", prompt])

    sessions = Path(config.get("CODEX_HOME", Path.home() / ".codex")) / "sessions"
    started = time.time()
    seen = set()
    tracked = []
    def collect():
        # Codex partitions new rollouts by date. Include UTC neighbors for local time zones.
        today = datetime.now(timezone.utc)
        for offset in (-1, 0, 1):
            folder = sessions / (today + timedelta(days=offset)).strftime("%Y/%m/%d")
            for path in folder.glob("rollout-*.jsonl"):
                if path in seen:
                    continue
                if path.stat().st_mtime < started - 2:
                    seen.add(path)
                    continue
                with path.open("rb") as source:
                    first = source.readline()
                if not first.endswith(b"\n"):
                    continue
                seen.add(path)
                meta = json.loads(first).get("payload", {})
                if meta.get("model_provider") == provider and meta.get("source") == "cli":
                    tracked.append(Rollout(path, model))
        for rollout in tracked:
            rollout.read()

    with subprocess.Popen(args, env=config) as child:
        while child.poll() is None:
            collect()
            try:
                child.wait(timeout=1)
            except subprocess.TimeoutExpired:
                pass
        collect()
        for rollout in tracked:
            rollout.finish("interrupted")
        if not tracked:
            print("No native Codex CLI rollout found for this launch; usage unavailable.", file=sys.stderr)
        return child.returncode


def main():
    parser = argparse.ArgumentParser(description="Open the Codex CLI with Muse, or summarize recorded tokens offline.")
    parser.add_argument("--usage", action="store_true", help="summarize local usage or the given JSONL files")
    parser.add_argument("arguments", nargs="*", metavar="PROMPT_OR_FILE")
    args = parser.parse_args()
    if args.usage:
        if not args.arguments and not LOG.exists():
            print("No prompts recorded yet.")
            return
        summary([Path(p) for p in args.arguments] or [LOG])
        return

    return launch(" ".join(args.arguments))


if __name__ == "__main__":
    try:
        sys.exit(main())
    except EOFError:
        pass
    except KeyboardInterrupt:
        sys.exit(130)
    except (ValueError, OSError) as error:
        sys.exit(str(error))
