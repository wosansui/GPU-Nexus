# GPU Nexus

[中文](README.md) · [Deployment guide (Chinese)](docs/DEPLOYMENT.md) · [Changelog](CHANGELOG.md) · [MIT](LICENSE)

A read-only dashboard for GPU inference clusters. Trace a GPU to a model, inspect running and queued requests, and compare utilization across a time window. The UI is in Simplified Chinese. The built-in demo generates synthetic history for five nodes and forty GPUs without SSH or a webhook.

![GPU Nexus overview with synthetic data](docs/overview.png)

## Try the demo

Use Python 3.11+ and Node.js 18+ with npm. Run these commands from the repository root. On Windows, activate the environment with `.\.venv\Scripts\Activate.ps1`.

```sh
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
npm ci
npm run build
python backend/server.py
```

Open [the local dashboard](http://127.0.0.1:8765/). Run `python tests/run.py` for isolated offline tests.

## Live operation

Copy [the sample inventory](config/nodes.example.json) outside the checkout. Use numeric display IDs, verified OpenSSH aliases, expected GPU counts and inclusive business port ranges. Set `NEXUS_NODES` to that file and restart. Use a dedicated unprivileged account with read access on Linux workers. A single collector per node serves all viewers.

- SGLang, vLLM and vLLM-Omni metrics. Running requests and TCP connections are separate.
- Model identification from GPU processes and local model APIs. Internal ports are labeled separately.
- Per-GPU memory and temperature alerts, rolling history, and hourly reports with sample coverage.
- Optional HTTPS sharing on a private interface. Keep the unauthenticated loopback port private.
- Optional signed Feishu reports on Linux at 12:05 and 17:05 Beijing time. Disabled in demo mode.

Unavailable fields display a dash. Utilization windows exclude missing samples. Monitor data lives under `~/.gpu-nexus/{demo,live}` by default. Never commit SSH keys, host inventories, viewer URLs, telemetry or webhook credentials.

![Daily report with synthetic data](docs/report.png)

Released under the [MIT License](LICENSE).
