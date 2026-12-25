import React, { useState as useS, useEffect as useE, useRef } from "react";
import { Spark, ModelMark, compact, rolling } from "./Light.jsx";
import Report from "./Report.jsx";
import Alerts, { Banner, issues, guardLabel } from "./Alerts.jsx";
import { createRoot } from "react-dom/client";
import {
  SlidersHorizontal,
  ArrowUpRight as Up,
  LayoutGrid,
  Cpu,
  Boxes,
  Network,
  ChartNoAxesCombined,
  History,
  Bell,
  RefreshCw,
  Expand,
  Share2,
  ChevronDown,
  ChevronRight,
  Server,
  Activity,
  Zap,
  Layers3,
  Search,
  X,
  ArrowUpRight,
  Copy,
  Check,
  Menu,
  LockKeyhole,
  Clock3,
  Radio,
  Info,
  Timer,
  Database,
  MemoryStick,
  TriangleAlert,
  PanelLeft,
  Minimize2,
} from "lucide-react";
import * as ec from "echarts/core";
import { LineChart } from "echarts/charts";
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
} from "echarts/components";
import { CanvasRenderer } from "echarts/renderers";
ec.use([
  GridComponent,
  TooltipComponent,
  LegendComponent,
  LineChart,
  CanvasRenderer,
]);
const portEnabled = (n) => !!n.ranges?.length;
// A single model process can span several GPU workers. Independent instances may share a name.
function processInstances(node) {
  const groups = new Map();
  for (const gpu of node.gpus)
    for (const { pid, name } of gpu.processModels || []) {
      if (!groups.has(pid))
        groups.set(pid, {
          id: node.id,
          name,
          pid,
          processOnly: true,
          online: node.online,
          verified: true,
          ports: [],
          metrics: {},
          gpus: [],
        });
      groups.get(pid).gpus.push(gpu.id);
    }
  return [...groups.values()];
}
const gpuModels = (g, related) =>
  [
    ...new Set([
      ...related.map((s) => s.name),
      ...(g.processModels || []).map((m) => m.name),
    ]),
  ].join("、");
function nodeDetail(node) {
  if (!node.online) return "节点离线";
  const count = processInstances(node).length,
    live = node.services.filter((s) => s.active).length;
  return (
    node.gpus.length +
    " 张 GPU · " +
    (count
      ? (live ? live + " 组在线 · " : "") + count + " 组进程"
      : portEnabled(node)
        ? live + " 组在线"
        : "仅资源监控")
  );
}
function businessPorts(n) {
  const intervals = n.ranges || [];
  const list = intervals.flatMap(([lo, hi]) =>
    Array.from({ length: hi - lo + 1 }, (_, i) => lo + i),
  );
  return [...new Set(list)]
    .sort((a, b) => a - b)
    .map((port) => {
      const s = n.services.find((s) => s.ports.includes(port));
      return {
        id: n.id,
        port,
        s,
        entry: s?.entries.find((e) => e.port === port),
        online: n.online,
        socket: n.ports.find((t) => t[0] === port),
      };
    });
}
const nav = [
  "集群总览",
  "GPU 监控",
  "模型部署",
  "端口管理",
  "推理性能",
  "历史趋势",
  "告警中心",
  "利用率日报",
];
const icons = [
  LayoutGrid,
  Cpu,
  Boxes,
  Network,
  ChartNoAxesCombined,
  History,
  Bell,
  Clock3,
];
const colors = [
  "#246fff",
  "#0ab78d",
  "#f5a623",
  "#9064dc",
  "#39a4cb",
  "#ea607c",
  "#8e651d",
  "#146477",
  "#bd417c",
  "#54642b",
];

const time = (t) =>
    new Date(t * 1000).toLocaleTimeString("zh-CN", { hour12: false }),
  fmt = (n, d = 0) =>
    n == null || !isFinite(n)
      ? "—"
      : Number(n.toFixed(d)).toLocaleString("en-US"),
  pct = (n) => (n == null || !isFinite(n) ? "—" : fmt(n) + "%"),
  sum = (ls, f = (x) => x) => ls.reduce((n, i) => n + (f(i) || 0), 0),
  avg = (ls) => (ls.length ? sum(ls) / ls.length : null);
const engineName = (s) =>
  ({ sglang: "SGLang", vllm: "vLLM", vllm_omni: "vLLM-Omni" })[s.engine] || "—";
const portLabel = (s, p) =>
  s.internalPorts?.includes(p) ? "内部 " + p : String(p);
const servicePorts = (s) =>
  s.ports.map((p) => portLabel(s, p)).join(" / ") || "—";
const nameOf = (s) => s.name,
  gid = (s) => s.id + " / " + portLabel(s, s.ports[0]);
function group(s) {
  const ids = s.gpus;
  if (!ids.length) return "未识别";
  const range =
    ids.length > 1 && ids.every((id, i) => id === ids[0] + i)
      ? ids[0] + "–" + ids.at(-1)
      : ids.join(", ");
  return range + (s.parallel ? " · " + s.parallel : "");
}
const val = (g, k) =>
  k === 0
    ? g.util
    : k === 1
      ? (g.used / g.total) * 100
      : k === 2
        ? g.temp
        : g.power;
let key = location.hash.slice(1) || sessionStorage.getItem("viewer") || "";
if (location.hash) {
  sessionStorage.setItem("viewer", key);
  history.replaceState(null, "", location.pathname + location.search);
}
async function get(path) {
  let r = await fetch("/api/" + path, {
    headers: { Authorization: "Bearer " + key, "X-Nexus": "share" },
    signal: AbortSignal.timeout(9000),
  });
  if (!r.ok) throw r.status;
  return r.json();
}
function Status({ ok = true, children, warn = false }) {
  return (
    <span className={"status " + (warn ? "warn" : ok ? "" : "bad")}>
      <i />
      {children}
    </span>
  );
}
function Range({ sel, set, items }) {
  return (
    <div className="range">
      {items.map((a, i) => (
        <button
          aria-pressed={sel === i}
          key={a}
          className={sel === i ? "selected" : ""}
          onClick={() => set(i)}
        >
          {a}
        </button>
      ))}
    </div>
  );
}
function Chart({
  rows,
  series,
  unit = "",
  h = 220,
  legend = false,
  primary = false,
}) {
  const ref = useRef(),
    chart = useRef();
  useE(() => {
    let o = (chart.current = ec.init(ref.current, null, {
        renderer: "canvas",
      })),
      ro = new ResizeObserver(() => o.resize());
    ro.observe(ref.current);
    return () => {
      ro.disconnect();
      o.dispose();
    };
  }, []);
  useE(() => {
    let many = series.length > 1,
      first = rows[0]?.ts,
      end = rows.at(-1)?.ts;
    let data = rows.flatMap((r, i) =>
      i && r.ts - rows[i - 1].ts > 65 ? [{ ts: r.ts - 5, gap: 1 }, r] : [r],
    );
    chart.current.setOption(
      {
        backgroundColor: "transparent",
        animation: false,
        color: colors,
        textStyle: { fontFamily: "Segoe UI, Microsoft YaHei UI, sans-serif" },
        grid: {
          top: legend ? 50 : 16,
          left: 4,
          right: primary ? 46 : 18,
          bottom: 6,
          containLabel: true,
        },
        legend: {
          show: legend,
          type: "scroll",
          top: 4,
          left: 0,
          icon: "circle",
          itemHeight: 8,
          itemWidth: 8,
          textStyle: { color: "#475970" },
        },
        tooltip: {
          trigger: "axis",
          axisPointer: { lineStyle: { color: "#93aacc", type: "dashed" } },
          renderMode: "richText",
          backgroundColor: "#172641",
          borderColor: "#172641",
          textStyle: { color: "#fff", fontSize: 12 },
          confine: true,
        },
        xAxis: {
          type: "time",
          min: first ? first * 1000 : undefined,
          max: end ? end * 1000 : undefined,
          splitNumber: primary ? 7 : 5,
          splitLine: { show: false },
          axisTick: { show: false },
          axisLine: { show: false },
          axisLabel: {
            hideOverlap: true,
            color: "#73839d",
            fontSize: 11,
            formatter: (t) =>
              time(t / 1000).slice(0, end - first < 240 ? 8 : 5),
          },
        },
        yAxis: {
          type: "value",
          min: 0,
          max: unit === "%" ? 100 : undefined,
          splitNumber: 4,
          axisLabel: {
            color: "#73839d",
            fontSize: 11,
            formatter: (v) => fmt(v, 1) + unit,
          },
          splitLine: { lineStyle: { color: "#e6edf5", type: "solid" } },
        },
        series: series.map(([name, fn, tint], i) => ({
          ...(tint ? { color: tint } : {}),
          name,
          type: "line",
          data: data.map((r) => [r.ts * 1000, r.gap ? null : (fn(r) ?? null)]),
          showSymbol: false,
          smooth: primary ? 0.16 : false,
          smoothMonotone: "x",
          lineStyle: {
            width: primary ? 2.2 : 1.9,
            type: name === "综合均值" || (primary && i) ? "dashed" : "solid",
          },
          endLabel: {
            show:
              primary &&
              rows.length > 1 &&
              (!i ||
                Math.abs(series[0][1](rows.at(-1)) - fn(rows.at(-1))) >
                  Math.max(1, series[0][1](rows.at(-1)) * 0.14)) &&
              fn(rows.at(-1)) != null,
            formatter: (p) => "● " + fmt(p.value[1]),
            distance: -6,
            fontSize: 11,
            fontWeight: 600,
            color: colors[i % colors.length],
          },
          labelLayout: { moveOverlap: "shiftY" },
          areaStyle:
            (primary && !i) || !many
              ? {
                  color: new ec.graphic.LinearGradient(0, 0, 0, 1, [
                    { offset: 0, color: "#408bff45" },
                    { offset: 1, color: "#408bff03" },
                  ]),
                }
              : undefined,
        })),
      },
      true,
    );
  }, [rows, series, unit, legend]);
  return (
    <div className="graph" style={{ height: h }}>
      <div ref={ref} style={{ height: "100%" }} />
      {(rows.length < 2 ||
        !series.length ||
        !rows.some((r) => series.some(([, f]) => f(r) != null))) && (
        <span>等待有效采样…</span>
      )}
    </div>
  );
}
function Panel({ title, tools, children, extra = "" }) {
  return (
    <section className={"panel " + extra}>
      <div className="panelhead">
        <h2>{title}</h2>
        {tools}
      </div>
      {children}
    </section>
  );
}
function Kpi({ label, n, unit, tag, tone = "good", detail, values }) {
  return (
    <section className="panel kpi">
      <div className="kpikey">{label}</div>
      <strong>
        {n}
        <small>{unit}</small>
      </strong>
      <div className="detail">
        <span className={"badge " + tone}>{tag}</span>
        <span>{detail}</span>
      </div>
      <Spark values={compact(values)} />
    </section>
  );
}
function Table({ cols, rows, click }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr
              key={i}
              onClick={() => click?.(i)}
              className={click ? "hot" : ""}
              tabIndex={click ? 0 : undefined}
              onKeyDown={(e) => {
                if (click && e.key === "Enter") click(i);
              }}
            >
              {r.map((v, j) => (
                <td key={j} data-label={cols[j]}>
                  {v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <div className="empty">没有符合条件的数据</div>}
    </div>
  );
}
function KV({ data }) {
  return (
    <div className="kv">
      {Object.entries(data).map(([k, v]) => (
        <div key={k}>
          <span>{k}</span>
          <b>{v}</b>
        </div>
      ))}
    </div>
  );
}
function Heat({ nodes, metric, change, open }) {
  const count = Math.max(
    1,
    ...nodes.map((n) => n.expected),
    ...nodes.flatMap((n) => n.gpus.map((g) => g.id + 1)),
  );
  const labels = ["利用率", "显存", "温度", "功耗"];
  return (
    <Panel
      extra="heatpanel"
      title="GPU 热力图"
      tools={<Range items={labels} sel={metric} set={change} />}
    >
      <div className="heat" style={{ "--slots": count }}>
        <div className="axis">节点</div>
        {Array.from({ length: count }, (_, i) => (
          <div className="axis" key={i}>
            GPU {i}
          </div>
        ))}
        {nodes.map((n) => (
          <React.Fragment key={n.id}>
            <b>
              <i className={n.online ? "" : "off"} />
              {n.id}
            </b>
            {Array.from({ length: count }, (_, i) => {
              let g = n.online && n.gpus.find((a) => a.id === i),
                v = g ? val(g, metric) : null,
                scale = v / [100, 100, 90, 600][metric];
              return (
                <button
                  disabled={!g}
                  key={i}
                  className={
                    "tile " + (v == null ? "missing" : scale <= 0 ? "idle" : "")
                  }
                  aria-label={
                    n.id +
                    " GPU " +
                    i +
                    " " +
                    labels[metric] +
                    " " +
                    (v == null
                      ? "暂无数据"
                      : fmt(v) + ["%", "%", "°C", "W"][metric])
                  }
                  onClick={() => open({ gpu: i, id: n.id })}
                  title={
                    g
                      ? n.id +
                        " · GPU " +
                        i +
                        " · " +
                        (gpuModels(
                          g,
                          n.services.filter(
                            (a) => a.verified && a.gpus.includes(i),
                          ),
                        ) || "未关联模型") +
                        " · " +
                        fmt(g.used / 1024, 1) +
                        " GiB"
                      : ""
                  }
                  style={{
                    "--heat": Math.min(1, Math.max(0, scale || 0)),
                    "--depth": Math.round(100 * Math.min(1, scale || 0)) + "%",
                    color: scale > 0.67 ? "#fff" : "#12284a",
                  }}
                >
                  {v == null ? "—" : fmt(v) + ["%", "%", "°", "W"][metric]}
                </button>
              );
            })}
          </React.Fragment>
        ))}
      </div>
      <div className="heatfoot">
        <span>点击 GPU 查看进程</span>
        <div>
          {["0%", "0%", "0°C", "0 W"][metric]}{" "}
          {[0, 0.2, 0.4, 0.6, 0.8, 1].map((x) => (
            <b
              key={x}
              style={{
                background:
                  "color-mix(in srgb, #2669de " + x * 100 + "%, #eff5ff)",
              }}
            />
          ))}{" "}
          {["100%", "100%", "90°C+", "600 W+"][metric]}
        </div>
      </div>
    </Panel>
  );
}
const capacity = (n) => n.expected ?? 8;
const countCards = (ns) => ns.reduce((a, n) => a + capacity(n), 0);
const clusterColors = [
  "#2563eb",
  "#7c3aed",
  "#098477",
  "#ad5a15",
  "#b03f7f",
  "#416887",
];
function groupNodes(ns) {
  const groups = [];
  for (const n of ns) {
    let item = groups.find((x) => x.name === n.cluster);
    if (!item) {
      item = { name: n.cluster, color: n.tint, members: [] };
      groups.push(item);
    }
    item.members.push(n);
  }
  return groups;
}
function ClusterTitle({ item, children }) {
  return (
    <div className="clusterTitle" style={{ "--accent": item.color }}>
      <strong>{item.name}</strong>
      <span>
        {item.members.length} 台 · {countCards(item.members)} 卡
      </span>
      {children}
    </div>
  );
}
function CopyValue({ value, label }) {
  const [state, set] = useS("");
  const timer = useRef();
  useE(() => () => clearTimeout(timer.current), []);
  async function copy(e) {
    e.stopPropagation();
    const el = e.currentTarget.querySelector("span");
    try {
      await navigator.clipboard.writeText(value);
      set("已复制");
    } catch {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      set("请手动复制");
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => set(""), 1800);
  }
  return (
    <button
      type="button"
      className="copyValue"
      title={"复制 " + label + " · " + value}
      aria-label={"复制 " + label + " " + value}
      onClick={copy}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <span>{value}</span>
      {state ? <small role="status">{state}</small> : <Copy size={13} />}
    </button>
  );
}
function PublicIPs({ nodes }) {
  const ips = [...new Set(nodes.map((n) => n.endpoint?.ip).filter(Boolean))];
  const pending = nodes.filter((n) => n.endpoint && !n.endpoint.ip).length;
  if (!ips.length && !pending) return null;
  return (
    <div className="publicIPs">
      公网 IP{" "}
      {ips.map((ip) => (
        <CopyValue key={ip} value={ip} label="公网 IP" />
      ))}
      {pending > 0 && (
        <small>{nodes.length === 1 ? "待确认" : pending + " 台待确认"}</small>
      )}
    </div>
  );
}
function address(node, { internal, models, ident, port }) {
  return node?.online && !internal && models === 200 && ident
    ? node.endpoint?.urls[port]
    : null;
}
function searchAddress(n, s, port) {
  return [
    n?.endpoint?.ip,
    ...(s?.entries || [])
      .filter((e) => port == null || e.port === port)
      .flatMap((e) => [address(n, e), e.modelId]),
  ].join(" ");
}
function Endpoints({ node, service, port, detail = false }) {
  if (!service?.entries?.length || (!detail && !node?.endpoint)) return null;
  return (
    <div className={detail ? "endpointDetail" : "endpointList"}>
      {service.entries
        .filter((e) => port == null || port === e.port)
        .map((e) => {
          const { internal, models, ident } = e;
          const url = address(node, e);
          const auth = url && node.endpoint.auth?.includes(String(e.port));
          const checked = url && node.endpoint.checked;
          const reason = !node?.online
            ? "节点离线"
            : internal
              ? "仅内部入口"
              : models !== 200 || !ident
                ? "模型接口未核实"
                : "公网映射待确认";
          if (!detail && !url) return null;
          return (
            <div key={e.port}>
              {detail && (
                <small>
                  {portLabel(service, e.port)} ·{" "}
                  {url ? "Base URL · 在线状态来自节点内探测" : reason}
                </small>
              )}
              {url && <CopyValue label="Base URL" value={url} />}
              {auth && (
                <small style={{ display: "block", color: "#ad5b09" }}>
                  需鉴权 · 公网模型待核实
                </small>
              )}
              {detail && checked && (
                <small>
                  公网核验 {checked} · {auth ? "未授权" : "当时模型 ID 一致"}
                </small>
              )}
              {detail && node.online && e.models === 200 && e.modelId && (
                <div className="modelId">
                  Model ID <CopyValue label="Model ID" value={e.modelId} />
                </div>
              )}
            </div>
          );
        })}
    </div>
  );
}
function ClusterCards({ groups, select }) {
  return (
    <div className="clusterCards">
      {groups.map((item) => {
        const ns = item.members,
          live = ns.filter((n) => n.online),
          gpu = live.flatMap((n) => n.gpus);
        const services = live
          .flatMap((n) => n.services)
          .filter((s) => s.active);
        const measured = gpu.filter((g) => g.util != null);
        const util = measured.length
          ? sum(measured, (g) => g.util) / measured.length
          : null;
        const mem = gpu.filter((g) => g.total > 0 && g.used != null);
        const used = mem.length
          ? (100 * sum(mem, (g) => g.used)) / sum(mem, (g) => g.total)
          : null;
        const idle = live
          .filter((n) => n.queries?.apps?.state === "ok")
          .flatMap((n) => n.gpus)
          .filter(
            (g) =>
              g.util === 0 && !g.pids.length && g.used != null && g.used < 1024,
          ).length;
        const total = (k) => {
          const v = services.filter((s) => s.source && s.metrics[k] != null);
          return v.length ? sum(v, (s) => s.metrics[k]) : null;
        };
        return (
          <section
            key={item.name}
            className="panel clusterCard"
            style={{ "--accent": item.color }}
          >
            <button
              type="button"
              className="chooseGroup"
              onClick={() => select(item.name)}
            >
              <ClusterTitle item={item}>
                <b>
                  {live.length}/{ns.length} 在线 ↗
                </b>
              </ClusterTitle>
              {[
                ["GPU 利用率", util],
                ["显存占用", used],
              ].map(([title, value]) => (
                <div key={title} className="clusterBar">
                  <span>{title}</span>
                  <i>
                    <em style={{ width: Math.min(100, value || 0) + "%" }} />
                  </i>
                  <strong>{value == null ? "—" : fmt(value, 1) + "%"}</strong>
                </div>
              ))}
              <div className="clusterNumbers">
                {[
                  ["在线模型", services.length],
                  ["运行中", fmt(total("num_running_reqs"))],
                  ["排队", fmt(total("num_queue_reqs"))],
                  ["输出 tok/s", fmt(total("gen_throughput"))],
                  ["空闲卡", idle],
                  ["告警", issues(ns).length],
                ].map(([a, b]) => (
                  <span
                    key={a}
                    title={
                      a === "空闲卡"
                        ? "进程采样正常、无计算进程、利用率为零且显存占用低于 1 GiB"
                        : a
                    }
                  >
                    {a}
                    <strong>{b}</strong>
                  </span>
                ))}
              </div>
            </button>
            <PublicIPs nodes={ns} />
          </section>
        );
      })}
    </div>
  );
}
function Compare({ groups, nodes, hist, timerange, mode, setMode }) {
  const grouped =
    mode === 0 ? groups : nodes.map((n) => ({ name: n.id, members: [n] }));
  const list =
    mode === 2
      ? Array.from(
          new Set(
            hist.flatMap((r) =>
              nodes.flatMap((n) => Object.values(r.names?.[n.id] || {})),
            ),
          ),
        ).map((name) => ({ name, members: nodes }))
      : grouped;
  const metric = (row, g, k) => {
    let total = 0,
      weight = 0;
    for (const n of g.members) {
      if (k === -1) {
        const v = row.nodes[n.id];
        if (v != null) {
          total += v * capacity(n);
          weight += capacity(n);
        }
      } else {
        const values = Object.entries(row.services?.[n.id] || {}).filter(
          ([p, m]) =>
            m[k] != null && (mode !== 2 || row.names?.[n.id]?.[p] === g.name),
        );
        if (values.length) {
          total += sum(values, ([, m]) => m[k]);
          weight += capacity(n);
        }
      }
    }
    return weight ? (k === -1 ? total / weight : total) : null;
  };
  const graph = (label, k, perCard = false) => {
    const lines =
      k === -1 && mode === 0 && groups.length > 1
        ? [...list, { name: "综合均值", members: nodes, color: "#8492a6" }]
        : list;
    return (
      <Panel title={label}>
        <Chart
          rows={hist}
          legend
          unit={k === -1 ? "%" : ""}
          series={lines.map((g) => [
            g.name,
            (r) => {
              const v = metric(r, g, k);
              if (!perCard || v == null) return v;
              const count = countCards(
                g.members.filter((n) => r.nodes[n.id] != null),
              );
              return count ? v / count : null;
            },
            g.color,
          ])}
        />
      </Panel>
    );
  };
  return (
    <>
      <div className="clusterModes">
        <Range
          items={["集群对比", "节点对比", "模型对比"]}
          sel={mode}
          set={setMode}
        />
        {timerange}
      </div>
      <div className="pair">
        {mode !== 2 && graph("GPU 利用率", -1)}
        {graph("输出吞吐 · tok/s", 0)}
        {mode !== 2 && graph("单卡输出 · tok/s", 0, true)}
        {graph("运行中请求", 1)}
        {graph("排队请求", 2)}
      </div>
      <p className="clusterHint">
        {mode === 2
          ? "同名模型按所选节点汇总。"
          : "单卡输出按有 GPU 采样的节点卡数折算。"}{" "}
        请求和吞吐仅统计已接入指标的服务，缺失数据留空。
      </p>
    </>
  );
}

function App() {
  const [cluster, setCluster] = useS(""),
    [compare, setCompare] = useS(0);
  const [page, go] = useS(
      () =>
        ({ report: 7, ports: 3, alerts: 6, models: 2, gpu: 1 })[
          new URLSearchParams(location.search).get("view")
        ] || 0,
    ),
    [data, setData] = useS(),
    [failure, fail] = useS(),
    [hist, historySet] = useS([]),
    [range, rangeSet] = useS(0),
    [filter, choose] = useS(() => {
      const id = new URLSearchParams(location.search).get("node");
      return /^\d+$/.test(id) ? id : "all";
    }),
    [q, search] = useS(""),
    [metric, change] = useS(0),
    [modal, open] = useS(null),
    [view, setView] = useS(0),
    [onlyIssues, setIssues] = useS(false),
    [mini] = useS(false),
    [mobile, show] = useS(false),
    [copied, copy] = useS(""),
    [busy, spin] = useS(false),
    [pt, portType] = useS(0),
    [full, fullSet] = useS(false);
  useE(() => {
    function hash() {
      if (location.hash.length > 1) location.reload();
    }
    window.addEventListener("hashchange", hash);
    return () => window.removeEventListener("hashchange", hash);
  }, []);
  useE(() => {
    if (
      data?.admin &&
      new URLSearchParams(location.search).get("share") === "1"
    ) {
      history.replaceState(null, "", location.pathname);
      get("share")
        .then(open)
        .catch(() => open({ error: true }));
    }
  }, [data?.admin]);
  const seconds = [900, 3600, 21600, 86400][range];
  async function update() {
    try {
      let d = await get("live");
      setData(d);
      fail(null);
      if (d.point)
        historySet((ls) =>
          ls.at(-1)?.ts >= d.point.ts
            ? ls
            : [...ls.filter((r) => r.ts > d.now - seconds), d.point],
        );
    } catch (e) {
      fail(e === 401 ? "login" : "connection");
    }
  }
  useE(() => {
    let stop = false;
    const load = () =>
      get("history?span=" + seconds)
        .then((rows) => {
          if (!stop) historySet(rows);
        })
        .catch(() => {});
    update();
    load();
    let timer = setInterval(update, 5000),
      h = setInterval(load, 60000);
    return () => {
      stop = true;
      clearInterval(timer);
      clearInterval(h);
    };
  }, [seconds]);
  useE(() => {
    function keyup(e) {
      if (e.key === "Escape" && mobile) show(false);
      if (
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === "k" &&
        document.querySelector(".quick input")
      ) {
        e.preventDefault();
        document.querySelector(".quick input").focus();
      }
      if (e.key === "Escape") {
        open(null);
        show(false);
      }
    }
    function f() {
      fullSet(!!document.fullscreenElement);
    }
    document.addEventListener("fullscreenchange", f);
    window.addEventListener("keydown", keyup);
    return () => {
      window.removeEventListener("keydown", keyup);
      document.removeEventListener("fullscreenchange", f);
    };
  }, []);
  const route = (i) => {
    go(i);
    history.replaceState(
      null,
      "",
      i === 7
        ? "/?view=report"
        : i === 6
          ? "/?view=alerts"
          : i === 3
            ? "/?view=ports"
            : i === 2
              ? "/?view=models"
              : i === 1
                ? "/?view=gpu"
                : "/",
    );
    if (i === 3) portType(0);
    show(false);
    search("");
    open(null);
    window.scrollTo(0, 0);
  };
  if (failure === "login")
    return (
      <main className="login">
        <div className="panel">
          <img src="/icon.svg" width="48" />
          <h1>GPU Nexus</h1>
          <p>仅限团队访问。请打开完整分享链接，或粘贴访问码。</p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              key = e.target.code.value.trim().split("#").at(-1);
              sessionStorage.setItem("viewer", key);
              update();
              get("history?span=900")
                .then(historySet)
                .catch(() => {
                  e.target.code.setCustomValidity("访问码无效");
                  e.target.code.reportValidity();
                });
            }}
          >
            <input
              name="code"
              type="password"
              onChange={(e) => e.target.setCustomValidity("")}
              placeholder="访问码或分享链接"
              required
            />
            <button className="primary">
              <LockKeyhole size={16} />
              进入看板
            </button>
          </form>
        </div>
      </main>
    );
  if (!data)
    return (
      <main className="login">
        {failure ? "当前无法连接采集端，正在重试…" : "正在同步集群状态…"}
      </main>
    );
  const labels = [...new Set(data.nodes.map((n) => n.cluster || "未分类"))];
  const inventory = data.nodes.map((n) => ({
    ...n,
    cluster: n.cluster || "未分类",
    tint: clusterColors[
      labels.indexOf(n.cluster || "未分类") % clusterColors.length
    ],
  }));
  const selected = labels.includes(cluster) ? cluster : "";
  const all = inventory.filter((n) => !selected || n.cluster === selected);
  const current = all.some((n) => n.id === filter) ? filter : "all";
  const nodes = all.filter((n) => current === "all" || n.id === current);
  const groups = groupNodes(nodes);
  const selectCluster = (value) => {
    setCluster(value);
    choose("all");
    search("");
    open(null);
    setIssues(false);
  };
  const findNode = (id) => inventory.find((n) => n.id === id);
  const badge = (id) => {
    const n = inventory.find((v) => v.id === id);
    return (
      <span className="clusterNode">
        <small style={{ color: n?.tint }}>{n?.cluster}</small>
        {id}
      </span>
    );
  };
  const controls = (
    <div className="clusterControls">
      <label className="select">
        <Layers3 size={15} />
        <select
          aria-label="选择集群"
          value={selected}
          onChange={(e) => selectCluster(e.target.value)}
        >
          <option value="">全部集群</option>
          {groupNodes(inventory).map((g) => (
            <option key={g.name} value={g.name}>
              {g.name} · {g.members.length} 台 / {countCards(g.members)} 卡
            </option>
          ))}
        </select>
        <ChevronDown size={14} />
      </label>
      <label className="select">
        <Server size={15} />
        <select
          aria-label="选择节点"
          value={current}
          onChange={(e) => {
            choose(e.target.value);
            search("");
            open(null);
          }}
        >
          <option value="all">全部节点</option>
          {all.map((n) => (
            <option key={n.id} value={n.id}>
              {n.id}
            </option>
          ))}
        </select>
        <ChevronDown size={14} />
      </label>
    </div>
  );
  const online = nodes.filter((n) => n.online),
    cards = online.flatMap((n) => n.gpus.map((g) => ({ ...g, node: n.id }))),
    services = nodes.flatMap((n) =>
      n.services.map((s) => ({
        ...s,
        id: n.id,
        online: n.online,
        metrics: n.online ? s.metrics : {},
      })),
    ),
    tracked = services.filter((s) => s.online && s.source),
    msum = (k) =>
      tracked.some((s) => s.metrics[k] != null)
        ? sum(tracked, (s) => s.metrics[k])
        : null;
  const matches = (x) => x.toLowerCase().includes(q.toLowerCase().trim()),
    models = [...services, ...online.flatMap(processInstances)].filter(
      (s) =>
        (!onlyIssues || !s.active || !s.source || !s.online || !s.verified) &&
        matches(
          [
            s.name,
            s.id,
            engineName(s),
            ...s.ports,
            searchAddress(findNode(s.id), s),
          ].join(" "),
        ),
    );
  const alerts = issues(nodes);
  const filterPort = (p) =>
    matches(
      [
        p.port,
        p.id,
        p.s?.name,
        searchAddress(findNode(p.id), p.s, p.port),
      ].join(" "),
    );
  const monitored = nodes.filter(portEnabled),
    gpuOnly = nodes.filter((n) => !portEnabled(n));
  const portNote = gpuOnly.length > 0 && (
    <div className="notice">
      <Info size={16} />
      {gpuOnly.map((n) => n.id).join("、")} 仅监测 GPU
      和计算进程，未采集端口、模型接口和吞吐数据。
    </div>
  );
  const listed = page === 3 ? monitored.flatMap(businessPorts) : [];
  const modelPorts = listed.filter((p) => (pt === 0 || p.s) && filterPort(p));

  const timerange = (
    <Range items={["15m", "1h", "6h", "24h"]} sel={range} set={rangeSet} />
  );
  const find = (r, s) =>
    r.names?.[s.id]?.[s.ports[0]] === s.name
      ? r.services[s.id]?.[s.ports[0]]
      : null;
  const aggregate = (r, k) => {
    const ls = nodes
      .flatMap((n) => Object.values(r.services[n.id] || {}).map((v) => v[k]))
      .filter((x) => x != null);
    return ls.length ? sum(ls) : null;
  };
  const graph = (k, title) => [[title, (r) => aggregate(r, k)]];
  const input = (
    <label className="search">
      <Search size={16} />
      <input
        value={q}
        onChange={(e) => search(e.target.value)}
        placeholder={
          page === 3 ? "端口、节点、IP 或 URL" : "模型、节点、端口、IP 或 URL"
        }
      />
    </label>
  );
  const modelTable = (
    <Panel
      extra="models"
      title={
        <>
          模型部署 <span className="count">{models.length}</span>
        </>
      }
      tools={
        page === 0 ? (
          <div className="actions">
            <button
              className={"outline " + (onlyIssues ? "on" : "")}
              aria-pressed={onlyIssues}
              onClick={() => setIssues(!onlyIssues)}
            >
              <SlidersHorizontal size={14} />
              {onlyIssues ? "取消筛选" : "仅看数据缺失"}
            </button>
            <button className="outline" onClick={() => route(2)}>
              查看全部
              <ArrowUpRight size={14} />
            </button>
          </div>
        ) : (
          input
        )
      }
    >
      <Table
        cols={[
          "模型名称",
          "节点",
          "GPU 组",
          "服务端口",
          "输出 tok/s",
          "运行中",
          "排队",
          "状态",
          "",
        ]}
        rows={models.map((s) => [
          <div>
            <span className="modelname">
              <ModelMark name={nameOf(s)} />
              <b>{nameOf(s)}</b>
              {s.engine && <span className="tag">{engineName(s)}</span>}
            </span>
            <Endpoints node={findNode(s.id)} service={s} />
          </div>,
          badge(s.id),
          s.online && s.verified ? (
            <span className="tag">{group(s)}</span>
          ) : (
            "未识别"
          ),
          <span className="ports">{servicePorts(s)}</span>,
          <strong className="mint">{fmt(s.metrics.gen_throughput)}</strong>,
          fmt(s.metrics.num_running_reqs),
          fmt(s.metrics.num_queue_reqs),
          s.processOnly ? (
            <span className="tag" title={"仅根据 GPU 进程识别 · PID " + s.pid}>
              进程识别
            </span>
          ) : (
            <Status
              ok={s.online && s.active}
              warn={s.online && s.active && !s.source}
            >
              {!s.online
                ? "已离线"
                : !s.active
                  ? "不可用"
                  : s.source
                    ? "运行中"
                    : "在线 · 无指标"}
            </Status>
          ),
          <ChevronRight size={15} />,
        ])}
        click={(i) => {
          const s = models[i];
          open(
            s.processOnly
              ? { id: s.id, gpu: s.gpus[0] }
              : { id: s.id, port: s.ports[0] },
          );
        }}
      />
    </Panel>
  );
  const util = avg(cards.map((g) => g.util).filter((x) => x != null));
  const nodeStats = nodes
    .map((node, index) => ({
      node,
      index,
      util: node.online
        ? avg(node.gpus.map((g) => g.util).filter((v) => v != null))
        : null,
    }))
    .sort((a, b) => (b.util ?? -1) - (a.util ?? -1));
  const historyRows = hist.map((r) => ({
    ...r,
    value: aggregate(r, 0),
    requests: aggregate(r, 1),
    inUse: nodes.filter((n) => r.nodes[n.id] != null).length,
    gpu: avg(nodes.map((n) => r.nodes[n.id]).filter((v) => v != null)),
  }));
  const mins = [1, 3, 15, 60][range],
    traces = rolling(historyRows, mins * 60);
  const queue = msum("num_queue_reqs"),
    coverage = services.filter((s) => s.online && s.active).length;
  const chartLabels = ["15 分钟", "1 小时", "6 小时", "24 小时"];
  const searchBox = (
    <label className="search quick">
      <Search size={16} />
      <input
        aria-label="模型、节点、端口、IP 或 URL"
        placeholder="模型、节点、端口、IP 或 URL"
        value={q}
        onChange={(e) => search(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") search("");
          if (e.key === "Enter")
            document
              .querySelector(".models")
              ?.scrollIntoView({ behavior: "smooth" });
        }}
      />
      {q ? (
        <button aria-label="清空搜索" onClick={() => search("")}>
          <X size={15} />
        </button>
      ) : (
        <kbd>Ctrl K</kbd>
      )}
    </label>
  );
  const overview = (
    <div className="stats">
      <Kpi
        label="在线节点"
        n={online.length}
        unit={"/ " + nodes.length}
        tag={cards.length + " 张 GPU"}
        tone={online.length === nodes.length ? "good" : "alert"}
        detail={monitored.length ? coverage + " 组部署在线" : "仅监测 GPU"}
        values={historyRows.map((r) => r.inUse)}
      />
      <Kpi
        label="GPU 平均利用率"
        n={fmt(util, 1)}
        unit="%"
        tag={
          "显存 " +
          pct((sum(cards, (g) => g.used) / sum(cards, (g) => g.total)) * 100)
        }
        detail={fmt(sum(cards, (g) => g.power) / 1000, 1) + " kW"}
        values={historyRows.map((r) => r.gpu)}
      />
      <Kpi
        label="实时输出吞吐"
        n={fmt(msum("gen_throughput"))}
        unit="tok/s"
        tag={
          tracked.filter((s) => s.metrics.gen_throughput != null).length +
          " / " +
          services.length
        }
        tone={tracked.length ? "good" : "muted"}
        detail="已接入部署"
        values={historyRows.map((r) => r.value)}
      />
      <Kpi
        label="并发请求"
        n={fmt(msum("num_running_reqs"))}
        unit="运行中"
        tag={"排队 " + fmt(queue)}
        tone={queue > 0 ? "amber" : "good"}
        detail="已接入服务"
        values={historyRows.map((r) => r.requests)}
      />
    </div>
  );
  const heat = <Heat {...{ nodes, metric, change, open }} />;
  const trend = (
    <section className="panel trend">
      <div className="panelhead">
        <div>
          <h2>{view === 2 ? "GPU 热力图" : "输出吞吐趋势"}</h2>
          <p>
            {view === 2
              ? "点击 GPU 查看计算进程"
              : "近 " + chartLabels[range] + " · 已接入服务合计"}
          </p>
        </div>
        <Range items={["图表", "数据", "热力图"]} sel={view} set={setView} />
      </div>
      {view === 0 ? (
        <>
          <div className="chartsub">
            <span>输出吞吐 (tok/s)</span>
            <span>{mins} 分钟移动平均</span>
          </div>
          <Chart
            primary
            h={240}
            rows={traces}
            series={[
              ["输出 tok/s", (r) => r.value],
              ["移动平均", (r) => r.mean],
            ]}
          />
        </>
      ) : view === 1 ? (
        <Table
          cols={["采样时间", "输出 tok/s", "移动平均", "运行中请求"]}
          rows={traces
            .slice()
            .reverse()
            .map((r) => [
              time(r.ts),
              fmt(r.value),
              fmt(r.mean),
              fmt(r.requests),
            ])}
        />
      ) : (
        heat
      )}
    </section>
  );
  const board = (
    <section className="panel board">
      <div className="panelhead">
        <div>
          <h2>节点排行</h2>
          <p>按 GPU 平均利用率</p>
        </div>
        <div className="actions">
          <button className="outline" onClick={() => route(7)}>
            日报
          </button>
          <button
            className="outline"
            onClick={() => {
              choose("all");
              route(1);
            }}
          >
            全部 GPU
          </button>
        </div>
      </div>
      <div className="nodeList">
        {nodeStats.map(({ node, index, util }) => (
          <button
            key={node.id}
            className={"rank " + (node.id === filter ? "focus" : "")}
            onClick={() => {
              choose(node.id);
              route(1);
            }}
          >
            <span className={"avatar c" + index}>
              <Server size={16} />
            </span>
            <div>
              <b>GPU-{node.id}</b>
              <p>{nodeDetail(node)}</p>
              {node.endpoint?.ip && <small>{node.endpoint.ip}</small>}
            </div>
            <strong>{pct(util)}</strong>
          </button>
        ))}
      </div>
    </section>
  );
  const n = all.find((a) => a.id === modal?.id),
    g = n?.gpus.find((x) => x.id === modal.gpu),
    related =
      n?.services.filter((x) =>
        modal.gpu != null
          ? x.gpus.includes(modal.gpu)
          : x.ports.includes(modal.port),
      ) || [],
    s = related[0],
    m = n?.online ? s?.metrics || {} : {};
  async function clip(x) {
    try {
      await navigator.clipboard.writeText(x);
      copy(x);
      setTimeout(() => copy(""), 2200);
    } catch {
      copy("manual");
    }
  }
  const perf = (label, k) => (
    <Panel title={label} tools={timerange}>
      <Chart
        rows={hist}
        legend
        series={services
          .filter((s) => tracked.includes(s) || hist.some((r) => find(r, s)))
          .map((s) => [gid(s), (r) => find(r, s)?.[k]])}
      />
    </Panel>
  );
  return (
    <div
      className={"shell " + (mini ? "mini " : "") + (mobile ? "mobile" : "")}
    >
      {mobile && <div className="shade" onClick={() => show(false)} />}
      <aside>
        <div className="brand">
          <img src="/icon.svg" />
          <b>GPU Nexus</b>
        </div>
        <div className="navtitle">资源监控</div>
        {nav.map((a, i) => {
          let I = icons[i];
          return (
            <React.Fragment key={a}>
              {i === 4 && <div className="navtitle">分析与运维</div>}
              <button
                aria-current={page === i ? "page" : undefined}
                title={a}
                onClick={() => {
                  route(i);
                }}
                className={page === i ? "active" : ""}
              >
                <I size={18} />
                <span>{a}</span>
                {i === 6 && alerts.length > 0 && <b>{alerts.length}</b>}
              </button>
            </React.Fragment>
          );
        })}
        <div className="asidebottom">
          <Status ok={!failure && online.length === nodes.length}>
            {failure
              ? "正在重连"
              : online.length === nodes.length
                ? "采集端在线"
                : "部分节点离线"}
          </Status>
        </div>
      </aside>
      <main>
        <header>
          <div className="row toggle">
            <button
              className="plain"
              aria-label="切换菜单"
              onClick={() => show(true)}
            >
              <Menu size={20} />
            </button>
            <img src="/icon.svg" width="27" />
            <b>GPU Nexus</b>
          </div>
          <div className="row right">
            <span className="stamp">
              <i className={failure ? "off" : ""} />
              {failure ? "重连中" : data.demo ? "模拟数据" : "实时更新"}
            </span>
            <button
              className="plain"
              title="立即刷新"
              onClick={() => {
                spin(true);
                update().finally(() => setTimeout(() => spin(false), 480));
              }}
            >
              <RefreshCw size={17} className={busy ? "spin" : ""} />
            </button>
            <button
              className="plain"
              title="全屏"
              onClick={() =>
                full
                  ? document.exitFullscreen()
                  : document.documentElement.requestFullscreen()
              }
            >
              {full ? <Minimize2 size={17} /> : <Expand size={17} />}
            </button>
            {data.admin && (
              <button
                className="primary"
                onClick={async () => {
                  try {
                    const share = await get("share");
                    if (page === 6)
                      share.url = share.url.replace("/#", "/?view=alerts#");
                    if (page === 7) {
                      const params = new URLSearchParams(location.search);
                      const pair = ["start", "end"].map((k) => params.get(k));
                      share.interval = pair.every(
                        (v) => v && /^\d{1,10}$/.test(v),
                      );
                      share.url = share.url.replace(
                        "/#",
                        "/?view=report" +
                          (share.interval
                            ? "&start=" + pair[0] + "&end=" + pair[1]
                            : "") +
                          "#",
                      );
                    }
                    open(share);
                  } catch {
                    open({ error: true });
                  }
                }}
              >
                <Share2 size={15} />
                {page === 7 ? "分享日报" : "分享看板"}
              </button>
            )}
          </div>
        </header>
        <div className="page">
          {page === 7 && <div className="reportScope">{controls}</div>}
          {failure && (
            <div className="notice">
              连接中断 · 以下是 {time(data.now)} 的缓存，正在重新连接
            </div>
          )}
          {!failure && page !== 6 && (
            <Banner
              alerts={alerts}
              go={() => {
                route(6);
              }}
            />
          )}
          {page === 7 ? (
            <Report
              groups={groups}
              latest={data.report}
              now={data.now}
              get={get}
              onNode={(id) => {
                choose(id);
                route(1);
              }}
            />
          ) : (
            <div className="headline">
              <div>
                <h1>{nav[page]}</h1>
                <p>
                  {
                    [
                      "最近更新 " +
                        time(data.now) +
                        " · 页面每 5 秒刷新 · GPU 每 15 秒采集",
                      "GPU 每 15 秒采集 · 进程映射每 60 秒更新",
                      "业务与内部模型每 5 秒采集 · GPU 映射每 60 秒更新",
                      "指定端口每 5 秒采集 · GPU 映射每 60 秒更新",
                      "按部署实例统计，重复入口只计一次",
                      "最近 24 小时 · 时间范围内仅展示已采集到的样本",
                      "逐卡监测显存余量与温度 · 每 15 秒采集",
                    ][page]
                  }
                </p>
              </div>
              <div className="actions headingTools">
                {page === 0 && searchBox}
                {controls}
                {page === 0 && timerange}
              </div>
            </div>
          )}
          {[0, 1, 2, 3, 6].includes(page) &&
            online.map((n) => {
              const gpu = n.queries?.gpu,
                apps = n.queries?.apps;
              const q = gpu?.state === "ok" ? apps : gpu;
              if (!q || q.state === "ok" || q.state === "waiting") return null;
              const message = {
                paused: "连续查询失败，已暂停采集",
                blocked: "上次查询尚未释放，已阻止重复请求",
                failed: "查询失败",
                unavailable: "采集保护不可用，已停止查询",
              }[q.state];
              return (
                <div key={n.id} className="notice">
                  <Info size={16} />
                  {n.id} · {q === gpu ? "GPU 指标" : "GPU 进程映射"}
                  {message}
                  {q.retry > 0 && q.state !== "blocked"
                    ? "，约 " + q.retry + " 秒后重试"
                    : ""}
                  。端口监测继续运行。
                </div>
              );
            })}
          {[2, 3, 4].includes(page) && portNote}
          {page === 0 && (
            <>
              {overview}
              <ClusterCards groups={groups} select={selectCluster} />
              <div className="pair wide">
                {monitored.length ? trend : heat}
                {board}
              </div>
              {monitored.length ? modelTable : portNote}
            </>
          )}
          {page === 1 && (
            <>
              {" "}
              {groups.map((item) => (
                <React.Fragment key={item.name}>
                  <ClusterTitle item={item} />
                  <Heat nodes={item.members} {...{ metric, change, open }} />
                </React.Fragment>
              ))}{" "}
              <Panel title={"GPU 资源 · " + cards.length} tools={input}>
                <Table
                  cols={[
                    "节点",
                    "编号",
                    "GPU 利用率",
                    "显存 GiB",
                    "功耗",
                    "温度",
                    "进程用户",
                    "模型",
                  ]}
                  rows={cards
                    .filter((g) =>
                      matches(
                        [
                          g.node,
                          "GPU " + g.id,
                          ...g.pids.map((p) => p.user),
                          gpuModels(
                            g,
                            services.filter(
                              (s) => s.id === g.node && s.gpus.includes(g.id),
                            ),
                          ),
                        ].join(" "),
                      ),
                    )
                    .map((g) => [
                      badge(g.node),
                      <button
                        className="link"
                        onClick={() => open({ id: g.node, gpu: g.id })}
                      >
                        GPU {g.id}
                        <ArrowUpRight size={13} />
                      </button>,
                      pct(g.util),
                      fmt(g.used / 1024, 1) + " / " + fmt(g.total / 1024, 1),
                      fmt(g.power) + " W",
                      fmt(g.temp) + " °C",
                      [...new Set(g.pids.map((p) => p.user))].join(", ") || "—",
                      <span>
                        {gpuModels(
                          g,
                          services.filter(
                            (s) =>
                              s.id === g.node &&
                              s.verified &&
                              s.gpus.includes(g.id),
                          ),
                        ) || (g.pids.length ? "未识别" : "—")}
                        {!!g.processModels?.length && (
                          <>
                            {" "}
                            <span className="tag">进程识别</span>
                          </>
                        )}
                      </span>,
                    ])}
                />
              </Panel>
            </>
          )}
          {page === 2 && monitored.length > 0 && (
            <>
              {modelTable}
              <div className="notice">
                <Info size={16} />{" "}
                “内部”表示通过占卡进程和模型接口核实的服务，仅在节点本机读取指标。“进程识别”表示接口尚未核实，不计入在线服务及请求统计。
              </div>
            </>
          )}
          {page === 3 && monitored.length > 0 && (
            <>
              <div className="spread wrap">
                <Range
                  items={["业务端口", "模型服务"]}
                  sel={pt}
                  set={portType}
                />
                {input}
              </div>
              {pt === 0 &&
                groups.map((item) => {
                  const targets = item.members.filter(portEnabled),
                    ports = targets.flatMap(businessPorts);
                  if (!targets.length) return null;
                  const busy = ports.filter((p) => p.online && p.socket).length,
                    free = ports.filter((p) => p.online && !p.socket).length;
                  return (
                    <React.Fragment key={item.name}>
                      <ClusterTitle item={item}>
                        <b>
                          {ports.length} 个端口 · {busy} 监听 · {free} 空闲
                          {ports.length > busy + free
                            ? " · " + (ports.length - busy - free) + " 未知"
                            : ""}
                        </b>
                      </ClusterTitle>
                      <div className="stats clusterPorts">
                        {targets.map((n) => {
                          const set = listed.filter((p) => p.id === n.id),
                            busy = set.filter((p) => p.socket).length;
                          return (
                            <section
                              className="panel kpi portsummary"
                              key={n.id}
                            >
                              <div className="spread">
                                <b>{n.id}</b>
                                <Status ok={n.online}>
                                  {n.online
                                    ? busy + " / " + set.length + " 监听中"
                                    : "离线"}
                                </Status>
                              </div>
                              <h3 style={{ margin: "8px 0 3px" }}>
                                {n.ranges
                                  ?.map(([lo, hi]) =>
                                    lo === hi ? lo : lo + "–" + hi,
                                  )
                                  .join("、") ||
                                  set.map((p) => p.port).join("、") ||
                                  "暂无入口"}
                              </h3>
                              <PublicIPs nodes={[n]} />
                              <p>
                                {!n.ranges
                                  ? "仅列已知入口，范围待确认"
                                  : n.online
                                    ? set.length - busy + " 个空闲"
                                    : "监听状态未知"}
                              </p>
                              <div className="rail">
                                {set.map((p) => (
                                  <button
                                    key={p.port}
                                    type="button"
                                    onClick={() =>
                                      search(
                                        q === String(p.port)
                                          ? ""
                                          : String(p.port),
                                      )
                                    }
                                    aria-pressed={q === String(p.port)}
                                    className={
                                      p.online && p.socket ? "lit" : ""
                                    }
                                    title={
                                      p.port +
                                      " · " +
                                      (!p.online
                                        ? "节点离线"
                                        : p.socket
                                          ? "监听中"
                                          : "空闲")
                                    }
                                    aria-label={"筛选端口 " + p.port}
                                  />
                                ))}
                              </div>
                            </section>
                          );
                        })}
                      </div>
                    </React.Fragment>
                  );
                })}
              <Panel
                extra="business"
                title={
                  (pt === 0 ? "业务端口 · " : "模型服务端口 · ") +
                  modelPorts.length
                }
                tools={pt === 0 ? <p>空闲端口不告警</p> : null}
              >
                <Table
                  cols={[
                    "节点",
                    "端口",
                    "关联模型",
                    "GPU 组",
                    "监听状态",
                    "已建立连接",
                    "监控指标",
                  ]}
                  rows={modelPorts.map((p) => [
                    badge(p.id),
                    <b className="mint">{p.port}</b>,
                    p.s ? (
                      <div>
                        <button
                          className="link"
                          onClick={() => open({ id: p.id, port: p.port })}
                        >
                          {nameOf(p.s)} <ArrowUpRight size={13} />
                        </button>
                        <Endpoints
                          node={findNode(p.id)}
                          service={p.s}
                          port={p.port}
                        />
                      </div>
                    ) : p.online && p.socket ? (
                      "未识别模型"
                    ) : (
                      "—"
                    ),
                    !p.s ? (
                      "—"
                    ) : p.online && p.s.verified ? (
                      <span className="tag">{group(p.s)}</span>
                    ) : (
                      "未识别"
                    ),
                    !p.online ? (
                      <Status warn>节点离线</Status>
                    ) : p.s ? (
                      <Status>运行中</Status>
                    ) : (
                      <span style={{ color: "var(--dim)" }}>
                        {p.socket ? "已占用" : "空闲"}
                      </span>
                    ),
                    p.online ? fmt(p.socket?.[2]) : "—",
                    !p.online || !p.s || !p.socket
                      ? "—"
                      : p.s.source === p.port
                        ? "已接入"
                        : p.entry?.http === 200
                          ? "共享入口"
                          : "未接入",
                  ])}
                />
              </Panel>
            </>
          )}

          {page === 4 && monitored.length > 0 && (
            <>
              {overview}
              <div className="pair">
                {perf("输出吞吐 · tok/s", 0)}
                {perf("排队请求", 2)}
              </div>
              <Panel title="推理指标">
                <Table
                  cols={[
                    "模型",
                    "引擎",
                    "节点",
                    "输出 tok/s",
                    "运行中",
                    "排队",
                    "KV 使用率",
                    "缓存命中率",
                    "累计请求",
                  ]}
                  rows={services.map((s) => {
                    let m = s.metrics;
                    return [
                      nameOf(s),
                      engineName(s),
                      badge(s.id),
                      fmt(m.gen_throughput, 1),
                      fmt(m.num_running_reqs),
                      fmt(m.num_queue_reqs),
                      pct(m.token_usage * 100),
                      pct(m.cache_hit_rate * 100),
                      fmt(m.num_requests_total),
                    ];
                  })}
                  click={(i) =>
                    open({ id: services[i].id, port: services[i].ports[0] })
                  }
                />
              </Panel>
            </>
          )}
          {page === 5 && (
            <Compare
              groups={groups}
              hist={hist}
              nodes={nodes}
              mode={compare}
              setMode={setCompare}
              timerange={timerange}
            />
          )}
          {page === 6 && (
            <>
              <div className="clusterTabs">
                {groupNodes(inventory).map((item) => (
                  <button
                    key={item.name}
                    style={{ "--accent": item.color }}
                    aria-pressed={selected === item.name}
                    onClick={() =>
                      selectCluster(selected === item.name ? "" : item.name)
                    }
                  >
                    {item.name} · {issues(item.members).length}
                  </button>
                ))}
              </div>
              <Alerts
                {...{ nodes, alerts, open, badge }}
                rules={data.guardRules}
              />
            </>
          )}
          <footer>
            GPU NEXUS　·
            {data.demo ? "模拟数据" : data.admin ? "本机看板" : "团队只读"}　·
            {online.length
              ? "最近采样 " + time(Math.max(...online.map((n) => n.ts)))
              : "等待节点"}
          </footer>
        </div>
      </main>
      {modal && (
        <div className="shade overlay" onClick={() => open(null)}>
          <article onClick={(e) => e.stopPropagation()}>
            <div className="spread">
              <h2>
                {modal.url
                  ? page === 7
                    ? modal.interval
                      ? "分享区间日报"
                      : "分享最新日报"
                    : "分享只读看板"
                  : modal.error
                    ? "获取分享链接失败"
                    : g
                      ? "GPU " + g.id
                      : s
                        ? nameOf(s)
                        : n?.online &&
                            modal?.port &&
                            !n.ports.some((t) => t[0] === modal.port)
                          ? "端口空闲"
                          : "暂无数据"}
              </h2>
              <button
                aria-label="关闭"
                className="plain"
                onClick={() => open(null)}
              >
                <X size={18} />
              </button>
            </div>
            {modal.url ? (
              <>
                <p>
                  {page === 7
                    ? modal.interval
                      ? "链接打开所选区间，数据按最近 7 天滚动保留。"
                      : "链接打开最新日报，访问者也能查看其他看板页面。"
                    : ""}
                  链接包含访问码，请只发给授权同事。
                </p>
                <input
                  readOnly
                  onFocus={(e) => e.target.select()}
                  value={modal.url}
                />
                <button className="primary" onClick={() => clip(modal.url)}>
                  {copied === modal.url ? (
                    <Check size={16} />
                  ) : (
                    <Copy size={16} />
                  )}
                  {copied === modal.url ? "链接已复制" : "复制团队链接"}
                </button>
                {copied === "manual" && <p>请选中上方链接手动复制</p>}
                <p>请核对 HTTPS 证书和服务器地址。</p>
              </>
            ) : (
              n && (
                <>
                  <p>
                    GPU 节点 {n.id}　·
                    {n.online ? time(n.ts) : "离线 · 最后采样 " + time(n.ts)}
                  </p>
                  {g && (
                    <>
                      <KV
                        data={{
                          "GPU 利用率": pct(g.util),
                          "显存 (GiB)":
                            fmt(g.used / 1024, 2) +
                            " / " +
                            fmt(g.total / 1024, 2),
                          可用显存:
                            g.free == null
                              ? "—"
                              : (g.free / 1024).toFixed(2) + " GiB",
                          预警状态: guardLabel(g),
                          温度余量:
                            g.guard?.thermalMargin == null
                              ? "—"
                              : g.guard.thermalMargin + " °C",
                          温度: fmt(g.temp) + " °C",
                          功耗: fmt(g.power) + " W",
                          模型: gpuModels(g, related) || "未关联模型",
                          ...(g.processModels?.length
                            ? {
                                进程识别: g.processModels
                                  .map((p) => p.name + " · PID " + p.pid)
                                  .join("、"),
                              }
                            : {}),
                        }}
                      />
                      <h3>计算进程</h3>
                      <Table
                        cols={["PID", "用户", "运行时长", "进程"]}
                        rows={g.pids.map((p) => [p.pid, p.user, p.age, p.proc])}
                      />
                    </>
                  )}
                  {s && (
                    <>
                      <h3>服务详情</h3>
                      <PublicIPs nodes={[n]} />
                      <Endpoints node={n} service={s} detail />
                      <KV
                        data={{
                          服务端口: servicePorts(s),
                          服务状态: !n.online
                            ? "节点离线"
                            : s.active
                              ? "接口在线"
                              : "不可用",
                          "实际 GPU": s.verified ? "GPU " + group(s) : "未识别",
                          关联依据: s.verified
                            ? "服务进程与 GPU 进程"
                            : "暂无可核实的进程关联",
                          推理引擎: engineName(s),
                          指标来源:
                            s.source && n.online
                              ? portLabel(s, s.source) +
                                " " +
                                (s.metricPath || "/metrics")
                              : "未接入",
                          输出吞吐: fmt(m.gen_throughput, 1) + " tok/s",
                          "并发 / 排队":
                            fmt(m.num_running_reqs) +
                            " / " +
                            fmt(m.num_queue_reqs),
                          累计请求: fmt(m.num_requests_total),
                          "累计输入 Token": fmt(m.prompt_tokens_total),
                          "累计输出 Token": fmt(m.generation_tokens_total),
                          "平均首 Token 延迟":
                            m.time_to_first_token_seconds_count
                              ? fmt(
                                  m.time_to_first_token_seconds_sum /
                                    m.time_to_first_token_seconds_count,
                                  3,
                                ) + " s"
                              : "—",
                          平均请求延迟: m.e2e_request_latency_seconds_count
                            ? fmt(
                                m.e2e_request_latency_seconds_sum /
                                  m.e2e_request_latency_seconds_count,
                                2,
                              ) + " s"
                            : "—",
                        }}
                      />
                      <p>
                        {s.engine === "vllm_omni" &&
                          "使用全局请求数，逐阶段计数不重复相加。"}
                        {s.rateSeconds &&
                          "输出吞吐按最近 " +
                            s.rateSeconds +
                            " 秒的" +
                            (s.metricPath === "/v1/loads" ? "解码" : "生成") +
                            " Token 增量计算。"}
                        {s.metricPath === "/v1/loads"
                          ? "运行中与排队来自调度器，未提供的累计请求等指标显示为 —。"
                          : "累计值和平均延迟按服务计数器统计。"}
                        多入口服务只选一个指标源。
                        {s.entries.some((e) => e.inferred) &&
                          " 部分入口根据模型名与多项计数器匹配推断。"}
                      </p>
                      <Table
                        cols={["入口", "/v1/models", "/metrics", "/v1/loads"]}
                        rows={s.entries.map((e) => [
                          portLabel(s, e.port),
                          e.models || "—",
                          e.http || "—",
                          e.loads || "—",
                        ])}
                      />
                    </>
                  )}
                </>
              )
            )}
          </article>
        </div>
      )}
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
