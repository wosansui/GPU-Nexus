"""Run isolated tests using the built-in synthetic node inventory."""

from pathlib import Path
import os, subprocess, sys, tempfile

base = Path(__file__).resolve().parent
with tempfile.TemporaryDirectory() as tmp:
    env = dict(os.environ, NEXUS_STATE=tmp, PYTHONPATH=str(base.parent / "backend"))
    for name in list(env):
        if name.startswith("NEXUS_") and name != "NEXUS_STATE":
            env.pop(name)
    for test in sorted(base.glob("*.py")):
        if test.stem != "run":
            subprocess.run([sys.executable, "-B", str(test)], env=env, check=True)
