"""One in-memory monitor per SSH session. Values in MiB, degrees C and seconds."""

import time

RULES = {
    "memory": dict(warn=4096, critical=2048, instant=1024, clear=5120, downgrade=3072),
    "thermal": dict(warn=5, critical=0, instant=0, clear=7, downgrade=2),
    "tempCap": 85,
    "warnSec": 30,
    "criticalSec": 10,
    "recoverSec": 30,
    "maxGap": 20,
}


class Margin:
    """Lower headroom means higher risk. Confirm changes on fresh samples only."""

    def __init__(self):
        self.level = 0
        self.started = {}

    def held(self, name, condition, now, seconds):
        if not condition:
            self.started.pop(name, None)
            return False
        return now - self.started.setdefault(name, now) >= seconds

    def sample(self, value, limits, now):
        if value is None:
            self.started.clear()
            self.level = 0
            return None

        warning = self.held("low", value <= limits["warn"], now, RULES["warnSec"])
        urgent = self.held(
            "veryLow", value <= limits["critical"], now, RULES["criticalSec"]
        )
        clear = self.held("safe", value > limits["clear"], now, RULES["recoverSec"])
        lower = self.held(
            "better", value > limits["downgrade"], now, RULES["recoverSec"]
        )
        if value <= limits["instant"] or urgent:
            self.level = 2
        elif clear:
            self.level = 0
        elif self.level == 2 and lower:
            self.level = 1
        elif self.level == 0 and warning:
            self.level = 1

        phase = "steady"
        if self.level and value > limits["warn"]:
            phase = "recovering"
        elif not self.level and value <= limits["warn"]:
            phase = "checking"
        return dict(level=self.level, phase=phase)


class Guard:
    def __init__(self):
        self.last = None
        self.cards = {}

    def update(self, gpus, now=None):
        now = time.monotonic() if now is None else now
        if self.last is None or not 0 <= now - self.last < RULES["maxGap"]:
            self.cards.clear()
        self.last = now
        self.cards = {
            uid: self.cards[uid] if uid in self.cards else (Margin(), Margin())
            for uid in gpus
        }
        for uid, g in gpus.items():
            memory, thermal = self.cards[uid]
            free, temp, margin = g.get("free"), g.get("temp"), g.get("tlimit")
            if free is not None and (
                free < 0 or (g.get("total") is not None and free > g["total"])
            ):
                free = g["free"] = None
            # Preserve the pre-existing absolute 85 C alarm even without T.Limit.
            if temp is not None:
                absolute = RULES["tempCap"] - temp
                margin = min(absolute, margin) if margin is not None else absolute
            g["guard"] = dict(
                memory=memory.sample(free, RULES["memory"], now),
                thermal=thermal.sample(margin, RULES["thermal"], now),
                thermalMargin=margin,
            )
