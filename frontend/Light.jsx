import React from "react";
import "./base.css";
import "./light.css";

export function Spark({ values }) {
  const usable = values.filter((v) => v != null);
  if (usable.length < 2)
    return <div className="spark waiting">等待趋势数据</div>;
  const min = Math.min(...usable),
    max = Math.max(...usable),
    span = Math.max(max - min, max * 0.04, 1);
  const line = values
    .map((v, i) =>
      v == null
        ? ""
        : (values[i - 1] == null ? "M" : "L") +
          ((i * 300) / (values.length - 1)).toFixed(1) +
          " " +
          (16 - (21 * (v - (max + min) / 2)) / span).toFixed(1),
    )
    .join(" ");
  return (
    <svg
      className="spark"
      viewBox="0 0 300 32"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <path
        d={line}
        stroke="#2876ff"
        strokeWidth="1.7"
        fill="none"
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
export function ModelMark({ name }) {
  const q = name.startsWith("Qwen"),
    g = name.startsWith("GLM");
  return (
    <span className={"mark " + (q ? "q" : g ? "g" : "d")}>
      <svg
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.55"
      >
        {q ? (
          <>
            {[0, 120, 240].map((i) => (
              <path
                key={i}
                transform={"rotate(" + i + " 10 10)"}
                d="m10 1 5 9H5Z"
              />
            ))}
          </>
        ) : g ? (
          <path d="M2 14 8 4H18L12 14ZM3 17H13L18 9" />
        ) : (
          <path d="M2 5h9l7 5-7 5H2l7-5ZM2 5l7 5" />
        )}
      </svg>
    </span>
  );
}
export function compact(values, groups = 28) {
  if (values.length <= groups) return values;
  const size = values.length / groups;
  return Array.from({ length: groups }, (_, i) => {
    const vs = values
      .slice(Math.floor(i * size), Math.floor((i + 1) * size))
      .filter((v) => v != null);
    return vs.length ? vs.reduce((x, y) => x + y, 0) / vs.length : null;
  });
}
export function rolling(rows, seconds) {
  let start = 0,
    sum = 0,
    count = 0;
  return rows.map((row, i) => {
    if (i && row.ts - rows[i - 1].ts > 65) {
      start = i;
      sum = count = 0;
    }
    while (start < i && row.ts - rows[start].ts >= seconds) {
      const old = rows[start++].value;
      if (old != null) {
        sum -= old;
        count--;
      }
    }
    if (row.value != null) {
      sum += row.value;
      count++;
    }
    return {
      ...row,
      mean: row.value != null && count >= 2 ? Math.round(sum / count) : null,
    };
  });
}
