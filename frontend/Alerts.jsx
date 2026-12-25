import React from "react";
import {
  ShieldCheck,
  MemoryStick,
  Thermometer,
  Bell,
  ChevronRight,
  Server,
  TriangleAlert,
} from "lucide-react";
import "./alerts.css";

const gib = (v) => (v == null ? "—" : (v / 1024).toFixed(2));
const names = {
  ok: "正常",
  checking: "确认中",
  warning: "预警",
  critical: "紧急",
  missing: "数据缺失",
};
export function state(g) {
  const { memory: m, thermal: t } = g?.guard || {};
  const level = Math.max(m?.level || 0, t?.level || 0);
  return level === 2
    ? "critical"
    : level === 1
      ? "warning"
      : !m || !t
        ? "missing"
        : [m, t].some((x) => x.phase === "checking")
          ? "checking"
          : "ok";
}
export const guardLabel = (g) => names[state(g)];
const details = (g) => {
  const { memory: m, thermal: t, thermalMargin } = g.guard;
  return [
    m?.level &&
      "可用显存 " +
        gib(g.free) +
        " GiB" +
        (m.phase === "recovering" ? "（恢复观察中）" : ""),
    t?.level &&
      "温度 " +
        (g.temp == null ? "未知" : g.temp + "°C") +
        " · 温度余量 " +
        thermalMargin +
        "°C" +
        (t.phase === "recovering" ? "（恢复观察中）" : ""),
  ]
    .filter(Boolean)
    .join("，");
};
export function issues(nodes) {
  const rows = [];
  for (const n of nodes) {
    const add = (msg, advice, g = null) =>
      rows.push({
        id: n.id,
        g,
        msg,
        advice,
        tone: g ? state(g) : "critical",
        models: g
          ? [
              ...n.services
                .filter((s) => s.gpus.includes(g.id))
                .map((s) => s.name + " · " + s.ports.join("/")),
              ...(g.processModels || []).map((m) => m.name + " · 进程识别"),
            ].join("、")
          : "",
      });
    if (!n.online) {
      add("节点不可达", "正在重连，当前无法判断单卡状态");
      continue;
    }
    if (n.gpus.length !== n.expected)
      add(
        "检测到 " + n.gpus.length + " / " + n.expected + " 张卡",
        "请检查节点的 GPU 和驱动状态",
      );
    for (const g of n.gpus) {
      if (!["critical", "warning"].includes(state(g))) continue;
      const { memory: m, thermal: t } = g.guard;
      const advice = [];
      if (m?.level)
        advice.push(
          m.level === 2
            ? "建议暂停新增任务，检查并发和显存占用"
            : "建议检查并发、长请求和其他占卡进程",
        );
      if (t?.level) advice.push("检查散热、风扇和持续负载");
      add(details(g), advice.join("。"), g);
    }
  }
  return rows.sort(
    (a, b) => Number(b.tone === "critical") - Number(a.tone === "critical"),
  );
}

export function Banner({ alerts, go }) {
  const a = alerts.find((a) => a.g);
  if (!a) return null;
  return (
    <button className={"alertbar risk-" + a.tone} onClick={go}>
      <TriangleAlert size={17} />
      <span role="alert">
        {names[a.tone]} · {a.id} / GPU {a.g.id}　{a.msg}
      </span>
      <b>查看告警 ({alerts.length})</b>
      <ChevronRight size={15} />
    </button>
  );
}
function Metric({ icon: Icon, title, value, unit, sub, tone }) {
  return (
    <section className={"panel kpi guardstat " + tone}>
      <div className="spread kpikey">
        {title}
        <Icon size={17} />
      </div>
      <strong>
        {value}
        <small>{unit}</small>
      </strong>
      <div className="detail">{sub}</div>
    </section>
  );
}
function Rules({ rules: r }) {
  if (!r) return null;
  const m = r.memory,
    t = r.thermal;
  return (
    <section className="panel guardrules">
      <div className="panelhead">
        <h2>预警规则</h2>
        <p>按单卡独立判断 · 仅网页提醒，不自动停止模型</p>
      </div>
      <div className="ruleitems">
        <div>
          <b className="risk-warning">预警</b>
          <p>
            可用显存 ≤ {m.warn / 1024} GiB，或温度余量 ≤ {t.warn}°C，持续{" "}
            {r.warnSec} 秒。
          </p>
        </div>
        <div>
          <b className="risk-critical">紧急</b>
          <p>
            可用显存 ≤ {m.critical / 1024} GiB 持续 {r.criticalSec} 秒。显存余量
            ≤ {m.instant / 1024} GiB、温度余量 ≤ {t.instant}°C 或温度 ≥{" "}
            {r.tempCap}°C，当次采样即提醒。
          </p>
        </div>
        <div>
          <b className="risk-ok">解除</b>
          <p>
            可用显存 &gt; {m.clear / 1024} GiB、温度余量 &gt; {t.clear}
            °C，各持续 {r.recoverSec} 秒后分别解除。
          </p>
        </div>
      </div>
      <p>
        显存取自驱动报告的可用量，无法精确预测显存溢出。温度余量取驱动 T.Limit
        与距 {r.tempCap}°C 温差中的较小值。
      </p>
    </section>
  );
}
export default function Alerts({badge, nodes, alerts, rules, open }) {
  const expected = nodes.reduce((a, n) => a + n.expected, 0);
  const slots = Array.from(
    {
      length: Math.max(
        1,
        ...nodes.map((n) => n.expected),
        ...nodes.flatMap((n) => n.gpus.map((g) => g.id + 1)),
      ),
    },
    (_, i) => i,
  );
  const cards = nodes.flatMap((n) => n.gpus.map((g) => ({ ...g, node: n.id })));
  const low = cards
    .filter((g) => g.free != null)
    .sort((a, b) => a.free - b.free)[0];
  const hot = cards
    .filter((g) => g.temp != null)
    .sort((a, b) => b.temp - a.temp)[0];
  const where = (g) => (g ? g.node + " / GPU " + g.id : "等待采样");
  const valid = cards.filter(
    (g) => g.guard?.memory && g.guard?.thermal && g.temp != null,
  ).length;
  const urgent = alerts.filter((a) => a.tone === "critical").length;
  return (
    <>
      <div className="stats">
        <Metric
          icon={ShieldCheck}
          title="数据完整的 GPU"
          value={valid}
          unit={"/ " + expected + " 张卡"}
          sub={
            valid === expected
              ? "全部显存与温度数据可用"
              : expected - valid + " 张卡缺少数据"
          }
          tone={valid === expected ? "risk-ok" : "risk-missing"}
        />
        <Metric
          icon={MemoryStick}
          title="最低可用显存"
          value={gib(low?.free)}
          unit="GiB"
          sub={where(low)}
          tone="risk-checking"
        />
        <Metric
          icon={Thermometer}
          title="最高温度"
          value={hot?.temp ?? "—"}
          unit="°C"
          sub={where(hot)}
          tone="risk-checking"
        />
        <Metric
          icon={Bell}
          title="当前告警"
          value={alerts.length}
          unit="项"
          sub={urgent + " 紧急 · " + (alerts.length - urgent) + " 预警"}
          tone={
            urgent
              ? "risk-critical"
              : alerts.length
                ? "risk-warning"
                : "risk-ok"
          }
        />
      </div>
      {alerts.length > 0 && (
        <section className="panel guardlist" aria-live="polite">
          {alerts.map(({ id, g, tone, msg, advice, models }) => (
            <div className="guardrow" key={id + "-" + g?.id}>
              <b className={"risk-" + tone}>{names[tone]}</b>
              <strong>
                {badge(id)}
                {g && " / GPU " + g.id}
              </strong>
              <div>
                <strong>{msg}</strong>
                {models && <p>{models}</p>}
              </div>
              <p>{advice}</p>
              {g && (
                <button
                  className="link"
                  onClick={() => open({ id, gpu: g.id })}
                >
                  查看进程
                  <ChevronRight size={14} />
                </button>
              )}
            </div>
          ))}
        </section>
      )}
      <section className="panel guardpanel">
        <div className="panelhead">
          <div>
            <h2>单卡状态</h2>
            <p>可用显存 (GiB) / 核心温度 · 点击查看模型与进程</p>
          </div>
          <div className="guardkey">
            {Object.entries(names).map(([k, label]) => (
              <span key={k} className={"risk-" + k}>
                <i />
                {label}
              </span>
            ))}
          </div>
        </div>
        <div className="guardgrid">
          <div className="guardaxis" style={{ "--slots": slots.length }}>
            <span>节点</span>
            {slots.map((i) => (
              <span key={i}>GPU {i}</span>
            ))}
          </div>
          {nodes.map((n) => (
            <div
              key={n.id}
              className="guardline"
              style={{ "--slots": slots.length }}
            >
              <strong>
                <Server size={15} />
                {n.id}
              </strong>
              {slots.map((i) => {
                const g = n.gpus.find((g) => g.id === i),
                  tone = state(g);
                const label =
                  n.id +
                  " / GPU " +
                  i +
                  " · " +
                  names[tone] +
                  (g
                    ? " · 可用 " +
                      gib(g.free) +
                      " GiB · " +
                      (g.temp ?? "—") +
                      "°C"
                    : "");
                return (
                  <button
                    key={i}
                    title={label}
                    aria-label={label}
                    disabled={!g}
                    onClick={() => open({ id: n.id, gpu: i })}
                    className={"guardcell risk-" + tone}
                  >
                    <small>GPU {i}</small>
                    <span>
                      <i />
                      {gib(g?.free)}
                    </span>
                    <em>{g?.temp ?? "—"}°C</em>
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </section>
      <Rules rules={rules} />
    </>
  );
}
