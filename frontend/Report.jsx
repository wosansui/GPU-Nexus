import React, { useEffect, useState } from "react";
import {
  Clock3,
  Cpu,
  ChevronDown,
  Info,
  CalendarRange,
  Printer,
  ArrowRight,
} from "lucide-react";
import "./report.css";

const day = 86400;
const cnTime = (ts, full = true) =>
  new Date(ts * 1000).toLocaleString("sv-SE", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    minute: "2-digit",
    ...(full ? { year: "numeric", month: "2-digit", day: "2-digit" } : {}),
  });
const inputTime = (ts) =>
  new Date((ts + 28800) * 1000).toISOString().slice(0, 13).split("T");
const fromInput = ([date, hour]) =>
  Date.parse(date + "T" + hour + ":00:00+08:00") / 1000;
const hours = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0"));
function HourField({ label, value: [date, hour], onChange }) {
  return (
    <div className="hourField" role="group" aria-label={label + "时间"}>
      <span>{label}时间</span>
      <input
        type="date"
        aria-label={label + "日期"}
        required
        value={date}
        onChange={(e) => onChange([e.target.value, hour])}
      />
      <select
        aria-label={label + "小时"}
        value={hour}
        onChange={(e) => onChange([date, e.target.value])}
      >
        {hours.map((h) => (
          <option value={h} key={h}>
            {h} 时
          </option>
        ))}
      </select>
    </div>
  );
}
const display = (n) => (n == null ? "—" : n.toFixed(1) + "%");
const duration = (s) =>
  [
    s >= 3600 ? Math.floor(s / 3600) + " 小时" : "",
    s % 3600 >= 60 ? Math.floor((s % 3600) / 60) + " 分钟" : "",
    s < 60 ? s + " 秒" : "",
  ]
    .filter(Boolean)
    .join(" ");
function noon(now) {
  const end = Math.floor((now + 28800) / day) * day + 14400;
  return [end - day, end];
}
function initial() {
  const params = new URLSearchParams(location.search);
  const pair = ["start", "end"].map((k) => Number(params.get(k)));
  return pair.every((v) => Number.isSafeInteger(v) && v > 0 && v < 4102444800)
    ? pair
    : null;
}
function validation([start, end], now) {
  if (!start || !end) return "请填写开始和结束时间。";
  if (start >= end) return "结束时间须晚于开始时间。";
  if (start >= now) return "开始时间须早于当前时间。";
  if (start < Math.floor(now / 60) * 60 - 7 * day || end - start > 7 * day)
    return "最多可查询最近 7 天的利用率。";
  if (end > now + day) return "结束时间最多可选到未来 24 小时。";
  return "";
}
export default function Report({ groups, latest, get, now, onNode }) {
  const [list, setList] = useState([]),
    [sel, pick] = useState(0);
  const [range, setRange] = useState(initial);
  const [draft, edit] = useState(() => (range || noon(now)).map(inputTime));
  const [result, setResult] = useState(null),
    [error, fail] = useState(""),
    [hint, warn] = useState("");
  useEffect(() => {
    let ok = true;
    get("reports")
      .then((rows) => {
        if (ok) setList(rows);
      })
      .catch(() => {});
    return () => {
      ok = false;
    };
  }, [latest?.ts]);
  useEffect(() => {
    if (!range) return;
    let ok = true,
      timer;
    async function load() {
      try {
        const data = await get(
          "reports/interval?start=" + range[0] + "&end=" + range[1],
        );
        if (!ok) return;
        setResult(data);
        fail("");
        if (data.through < data.end)
          timer = setTimeout(
            load,
            Math.min(30000, (data.end - data.through) * 1000 + 1000),
          );
      } catch (e) {
        if (!ok) return;
        fail(
          e === 400
            ? "时间范围无效或已超出 7 天保留期，请重新选择。"
            : "暂时无法读取区间数据，请重新查询。",
        );
      }
    }
    load();
    return () => {
      ok = false;
      clearTimeout(timer);
    };
  }, [range]);
  function apply(pair) {
    const issue = pair && validation(pair, now);
    warn(issue || "");
    if (issue) return;
    if (pair) edit(pair.map(inputTime));
    setResult(null);
    setRange(pair);
    fail("");
    pick(0);
    history.replaceState(
      null,
      "",
      "/?view=report" + (pair ? "&start=" + pair[0] + "&end=" + pair[1] : ""),
    );
  }
  const past = list.filter((r) => r.ts < (latest?.ts || 0));
  const item = range ? result : past.find((r) => r.ts === sel) || latest;
  const { items: raw = [], ts, next } = item || {};
  const value = (r) => (range ? r.avg : r.avg24);
  const sections = groups.map((g) => ({
    ...g,
    rows: raw
      .filter((r) => g.members.some((n) => n.id === r.id))
      .sort((a, b) => (value(b) ?? -1) - (value(a) ?? -1)),
  }));
  const items = sections.flatMap((g) => g.rows);
  const summary = (parts) => {
    let total = 0,
      seconds = 0,
      cards = 0,
      hosts = 0;
    for (const part of parts)
      for (const n of part.members) {
        const r = part.rows.find((v) => v.id === n.id),
          count = n.expected ?? 8;
        cards += count;
        hosts++;
        if (!r || value(r) == null) continue;
        const weight = count * (range ? r.coverage : r.coverage24);
        total += weight * value(r);
        seconds += weight;
      }
    return (
      hosts +
      " 台 · " +
      cards +
      " 卡 · 均值 " +
      display(seconds ? total / seconds : null) +
      " · 覆盖 " +
      display(windowSec && cards ? (100 * seconds) / (cards * windowSec) : null)
    );
  };
  const pending = range && result && result.through < result.end;
  const windowSec = range && result ? result.through - result.start : day;
  const partial = items.some((row) =>
    range ? row.coverage < windowSec : row.coverage24 < day - 60,
  );
  const title = range
    ? cnTime(range[0]) + " 至 " + cnTime(range[1])
    : !latest
      ? "正在同步日报…"
      : "生成时间 " +
        cnTime(ts) +
        (item === latest ? " · 每小时整点更新" : " · 历史快照");
  const change = (i, value) => {
    edit(draft.map((v, j) => (i === j ? value : v)));
    warn("");
  };
  const midnight = Math.floor((now + 28800) / day) * day - 28800;
  const hour = Math.floor(now / 3600) * 3600;
  const presets = [
    ["昨天中午至今天中午", noon(now)],
    ["昨天全天", [midnight - day, midnight]],
    ["近 24 小时", [hour - day, hour]],
  ];
  return (
    <div className="daily">
      <div className="banner">
        <div>
          <h1>GPU 利用率日报</h1>
          <p>{title} · 北京时间</p>
        </div>
        <div className="reportActions">
          <label>
            <Clock3 size={15} />
            <select
              aria-label="查看历史日报"
              value={range ? "range" : item === latest ? 0 : sel}
              onChange={(e) => {
                apply(null);
                pick(Number(e.target.value));
              }}
            >
              {range && (
                <option value="range" disabled>
                  自选区间
                </option>
              )}
              <option value="0">最新日报</option>
              {past.map((r) => (
                <option key={r.ts} value={r.ts}>
                  {cnTime(r.ts).slice(5)}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </label>
          <button onClick={() => window.print()} disabled={!item}>
            <Printer size={15} />
            打印
          </button>
        </div>
      </div>
      <form
        className="panel intervalForm"
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft.map(fromInput));
        }}
      >
        <div className="intervalTop">
          <h2>
            <CalendarRange size={17} />
            统计区间
          </h2>
          <div className="shortcuts">
            {presets.map(([label, pair]) => (
              <button
                key={label}
                type="button"
                aria-pressed={!!range && pair.every((v, i) => v === range[i])}
                onClick={() => apply(pair)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="intervalInputs">
          <HourField
            label="开始"
            value={draft[0]}
            onChange={(v) => change(0, v)}
          />
          <ArrowRight size={16} />
          <HourField
            label="结束"
            value={draft[1]}
            onChange={(v) => change(1, v)}
          />
          <button className="primary" type="submit">
            查询利用率
          </button>
          {(range || sel !== 0) && (
            <button
              className="outline"
              type="button"
              onClick={() => apply(null)}
            >
              返回最新日报
            </button>
          )}
        </div>
        <div className="intervalHelp">
          {hint ? (
            <span role="alert">{hint}</span>
          ) : (
            <>
              北京时间 · 按整点选择 · 保留最近 7 天的采样
              {result?.earliest
                ? " · 当前最早记录 " + cnTime(result.earliest)
                : ""}
            </>
          )}
        </div>
      </form>
      {error && (
        <div className="notice" role="alert">
          {error}
        </div>
      )}
      {range?.some((t) => t % 3600 !== 0) && (
        <div className="notice">
          此旧链接保留原查询时间。重新查询时按上方所选整点统计。
        </div>
      )}
      {!item ? (
        !error && (
          <section className="panel empty">
            {range ? "正在计算区间利用率…" : "正在等待首份利用率日报…"}
          </section>
        )
      ) : (
        <>
          {pending && (
            <div className="intervalLive" role="status">
              <Clock3 size={16} />
              区间尚未结束，已统计至 {cnTime(result.through)}，每 30
              秒更新。未来时段不计入均值。
            </div>
          )}
          <div className="reportIntro">
            <div>
              <span className="cpubox">
                <Cpu size={18} />
              </span>
              <h2>{groups.length > 1 ? "全部集群" : groups[0]?.name}</h2>
              <span>
                {summary(sections)} · {range ? "区间平均" : "近 24 小时"}
              </span>
            </div>
            <span>
              {range
                ? pending
                  ? "统计中"
                  : "区间已结束"
                : item !== latest
                  ? "已选历史时段"
                  : now >= next
                    ? "待更新"
                    : "下次更新 " + cnTime(next, false)}
            </span>
          </div>
          <section className="panel reportBody">
            <div className="reportGrid headings">
              <span>节点</span>
              <span>{range ? "区间平均利用率" : "近 24 小时平均利用率"}</span>
              <span>{range ? "采样覆盖率" : "近 8 小时"}</span>
              <span>{range ? "有效时长" : "单卡平均显存"}</span>
            </div>
            {sections.map((part) => (
              <React.Fragment key={part.name}>
                <div
                  className="clusterTitle reportGroup"
                  style={{ "--accent": part.color }}
                >
                  <strong>{part.name}</strong>
                  <span>{summary([part])}</span>
                </div>
                {!part.rows.length && (
                  <div className="empty">该时段暂无采样</div>
                )}
                {part.rows.map((r, i) => {
                  const avg = range ? r.avg : r.avg24,
                    coverage = range ? r.coverage : r.coverage24;
                  const ratio = windowSec
                    ? Math.min(100, (coverage / windowSec) * 100)
                    : 0;
                  return (
                    <button
                      className="reportGrid reportRow"
                      key={r.id}
                      onClick={() => onNode(r.id)}
                      title={
                        "查看 " +
                        r.id +
                        " 实时 GPU · 有效采样 " +
                        coverage +
                        " 秒"
                      }
                    >
                      <div className="serverName">
                        <span className="pos">{i + 1}</span>
                        <div>
                          <b>节点 {r.id}</b>
                          <p>
                            {range
                              ? !coverage
                                ? "暂无样本"
                                : coverage < windowSec
                                  ? "部分时段缺少采样"
                                  : "采样完整"
                              : (r.cards ? r.cards + " 张 GPU" : "采样时离线") +
                                " · " +
                                (coverage
                                  ? "有效采样 " + duration(coverage)
                                  : "暂无样本")}
                          </p>
                        </div>
                      </div>
                      <div className="barValue">
                        <div className="track">
                          <div
                            className={avg >= 85 ? "fill high" : "fill"}
                            style={{ width: (avg || 0) + "%" }}
                          />
                        </div>
                        <strong>{display(avg)}</strong>
                      </div>
                      <div className="period">
                        <small>{range ? "覆盖率" : "近 8 小时"}</small>
                        {range ? display(ratio) : display(r.avg8)}
                      </div>
                      <div className="period">
                        <small>{range ? "有效时长" : "单卡显存"}</small>
                        {range
                          ? duration(coverage)
                          : r.memory != null
                            ? r.memory.toFixed(1) + " GiB"
                            : "—"}
                      </div>
                    </button>
                  );
                })}
              </React.Fragment>
            ))}
            <div className="reportKey">
              <span>
                <i />
                低于 85%
              </span>
              <span>
                <i />
                85% 及以上
              </span>
              <span>组内按{range ? "区间" : "近 24 小时"}均值降序排列</span>
            </div>
          </section>
          <div className="reportNotes">
            <Info size={16} />
            <div>
              {partial && (
                <b>
                  采样未满{range ? "所选时段" : " 24 小时"}
                  ，均值按已有数据计算。
                </b>
              )}{" "}
              只统计有效采样，离线期间不计为 0%。
              {range
                ? "覆盖率按有效采样时长占已过去时段的比例计算。"
                : "显存取生成时的单卡平均占用。"}
              点击节点查看实时 GPU。
            </div>
          </div>
        </>
      )}
    </div>
  );
}
