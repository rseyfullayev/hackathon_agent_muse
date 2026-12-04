"""Offline integration test for native Codex invocation and rollout accounting."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]

FAKE_CODEX = """#!/usr/bin/env python3
import json, os, sys
from datetime import datetime, timezone
from pathlib import Path
args = sys.argv[1:]
assert args[args.index('-m') + 1] == 'test/model'
assert args[-2:] == ['--', 'example task']
assert os.environ['OPENROUTER_API_KEY'] == 'fixture'
assert 'fixture' not in str(args)
provider = json.loads(next(a.split('=', 1)[1] for a in args if a.startswith('model_provider=')))
assert 'model_providers.' + provider + '.wire_api="responses"' in args
folder = Path(os.environ['CODEX_HOME'])/'sessions'/datetime.now(timezone.utc).strftime('%Y/%m/%d')
folder.mkdir(parents=True)
with (folder/'rollout-test.jsonl').open('w') as out:
 def row(kind, **payload):
  print(json.dumps(dict(type=kind,timestamp='2026-12-04T10:00:00Z',payload=payload)),file=out)
 def event(kind, **data):
  row('event_msg',type=kind,**data)
 def usage(i,o):
  event('token_count', info={'total_token_usage':{'input_tokens':i,'output_tokens':o,'total_tokens':i+o}})
 row('session_meta',model_provider=provider,source='cli')
 event('task_started',turn_id='one')
 row('turn_context',model='test/model')
 usage(10,2)
 usage(15,3)
 event('task_complete',turn_id='one')
 event('task_started',turn_id='two')
 usage(19,4)
 event('task_complete',turn_id='two')
 event('task_started',turn_id='three')
 event('turn_aborted',turn_id='three')
"""


class UsageTest(unittest.TestCase):
    def test_launcher_and_totals(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shutil.copy(ROOT / "muse", root)
            (root / "scripts").mkdir()
            shutil.copy(ROOT / "scripts/muse.py", root / "scripts")
            fake = root / "codex"
            fake.write_text(FAKE_CODEX)
            fake.chmod(0o700)
            (root / ".env").write_text("OPENROUTER_API_KEY=fixture\nOPENROUTER_MODEL=test/model\n")
            env = dict(os.environ, PATH=directory + ":" + os.environ["PATH"],
                       CODEX_HOME=str(root / "home"), OPENROUTER_API_KEY="wrong")

            def run(*args):
                return subprocess.check_output(["./muse", *args], cwd=root, env=env, text=True)

            self.assertIn("No prompts", run("--usage"))
            run("example task")
            log = root / "muse-usage.jsonl"
            rows = [json.loads(line) for line in log.read_text().splitlines()]
            self.assertEqual([r["usage"] and r["usage"]["total_tokens"] for r in rows], [18, 5, None])
            self.assertNotIn("example task", log.read_text())
            self.assertNotIn("fixture", log.read_text())
            report = run("--usage", str(log), str(log))
            self.assertIn("3 (2 completed, 0 failed, 1 interrupted)", report)
            self.assertIn("2/3 prompts", report)
            self.assertIn("Total tokens: 23", report)
