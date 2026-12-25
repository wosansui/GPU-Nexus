"""A missing inventory always selects the isolated demo environment."""

import os, json, re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
INVENTORY = os.getenv("NEXUS_NODES")
DEMO = not INVENTORY
STATE = Path(
    os.getenv("NEXUS_STATE", str(Path.home() / ".gpu-nexus"))
).expanduser().resolve() / ("demo" if DEMO else "live")
STATE.mkdir(mode=0o700, parents=True, exist_ok=True)


def validate(nodes):
    if not isinstance(nodes, dict) or not nodes:
        raise ValueError("Expected a non-empty node inventory")
    for key, spec in nodes.items():
        if not re.fullmatch("[0-9]{1,8}", key) or not isinstance(spec, dict):
            raise ValueError("Expected a numeric display ID")
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.-]{0,127}", spec.get("ssh", "")):
            raise ValueError("Expected an SSH config alias")
        if type(spec.get("gpus")) is not int or not 1 <= spec["gpus"] <= 128:
            raise ValueError("Expected a GPU count between 1 and 128")
        if type(spec.get("fixed_probe", False)) is not bool:
            raise ValueError("fixed_probe must be a boolean")
        cluster = spec.get("cluster", "未分类")
        if not isinstance(cluster, str) or not re.fullmatch(r"[\w -]{1,32}", cluster) or not cluster.strip():
            raise ValueError("Invalid cluster name")
        ranges = spec.get("ports")
        if not isinstance(ranges, list) or len(ranges) > 32:
            raise ValueError("Use a list of explicit port ranges")
        for lo, hi in ranges:
            if type(lo) != int or type(hi) != int or not 1 <= lo <= hi <= 65535:
                raise ValueError("Invalid port range")
        if sum(hi - lo + 1 for lo, hi in ranges) > 32:
            raise ValueError("At most 32 business ports per node")
    return nodes


NODES = validate(
    {
        str(101 + i): dict(
            ssh=f"demo-{i}", cluster="计算集群 A" if i < 3 else "计算集群 B", gpus=8, ports=[[8100 + i * 100, 8105 + i * 100]]
        )
        for i in range(5)
    }
    if DEMO
    else json.loads(Path(INVENTORY).expanduser().read_text("utf-8-sig"))
)
