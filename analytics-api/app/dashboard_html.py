"""Render a dashboard specification as a standalone offline HTML document.

No external scripts, fonts, or network requests are used. All dashboard data is
embedded as escaped JSON and inserted into the page with DOM ``textContent``
APIs, so project names, themes, excerpts, and other untrusted strings are never
interpreted as HTML.
"""

from __future__ import annotations

import html
import json
from typing import Any, Dict


def _safe_json(payload: Dict[str, Any]) -> str:
    serialized = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    return (
        serialized.replace("&", "\\u0026")
        .replace("<", "\\u003c")
        .replace(">", "\\u003e")
        .replace("\u2028", "\\u2028")
        .replace("\u2029", "\\u2029")
    )


def render_dashboard_html(dashboard: Dict[str, Any], *, language: str = "en") -> str:
    title = html.escape(str(dashboard.get("title") or "Project analysis dashboard"))
    safe_language = html.escape(str(language or "en")[:16], quote=True)
    document = (
        _HTML_TEMPLATE.replace("__LANG__", safe_language)
        .replace("__TITLE__", title)
        .replace("__DASHBOARD_JSON__", _safe_json(dashboard))
    )
    return document


_HTML_TEMPLATE = r"""<!doctype html>
<html lang="__LANG__">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>__TITLE__</title>
<style>
  :root {
    --bg: #f3f6fb;
    --card: #ffffff;
    --ink: #0f172a;
    --muted: #64748b;
    --line: #e2e8f0;
    --navy: #0f2a43;
    --blue: #2563eb;
    --teal: #0d9488;
    --amber: #d97706;
    --red: #dc2626;
    --violet: #7c3aed;
    --shadow: 0 1px 2px rgba(15, 23, 42, 0.06), 0 8px 24px rgba(15, 23, 42, 0.05);
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--ink);
    font-family: "Segoe UI", "Helvetica Neue", Arial, sans-serif;
    line-height: 1.45;
  }
  .topbar {
    display: flex;
    justify-content: space-between;
    gap: 24px;
    align-items: flex-start;
    padding: 26px 32px 20px;
    background: linear-gradient(120deg, #0f2a43 0%, #123f5d 55%, #0d5b66 100%);
    color: #f8fafc;
  }
  .eyebrow { margin: 0 0 6px; font-size: 11px; letter-spacing: 0.16em; color: #93c5fd; font-weight: 700; }
  h1 { margin: 0; font-size: 25px; line-height: 1.25; font-weight: 650; }
  .subtitle { margin: 6px 0 0; color: #cbd5e1; font-size: 13px; }
  .meta { text-align: right; font-size: 12px; color: #cbd5e1; display: flex; flex-direction: column; gap: 10px; align-items: flex-end; }
  .meta button {
    border: 1px solid rgba(255,255,255,0.35);
    background: rgba(255,255,255,0.12);
    color: #fff;
    border-radius: 8px;
    padding: 7px 12px;
    font-size: 12px;
    cursor: pointer;
  }
  .meta button:hover { background: rgba(255,255,255,0.22); }
  .tabs {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    padding: 0 32px;
    background: #fff;
    border-bottom: 1px solid var(--line);
    position: sticky;
    top: 0;
    z-index: 5;
  }
  .tabs button {
    border: 0;
    background: transparent;
    padding: 13px 16px 10px;
    font-size: 13px;
    font-weight: 600;
    color: var(--muted);
    cursor: pointer;
    border-bottom: 3px solid transparent;
  }
  .tabs button[aria-selected="true"] { color: var(--navy); border-bottom-color: var(--blue); }
  .tabs button:focus-visible, .meta button:focus-visible { outline: 2px solid #7dd3fc; outline-offset: 2px; }
  main { padding: 22px 32px 12px; }
  .page { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 16px; align-items: start; }
  .page[hidden] { display: none; }
  .widget { min-width: 0; }
  .card {
    background: var(--card);
    border: 1px solid var(--line);
    border-radius: 12px;
    box-shadow: var(--shadow);
    padding: 16px 18px 14px;
    min-width: 0;
  }
  .card-head { margin-bottom: 8px; }
  .card-title { margin: 0; font-size: 14px; font-weight: 650; color: #1e293b; }
  .card-subtitle { margin: 4px 0 0; font-size: 11.5px; color: var(--muted); }
  .chart-body svg { width: 100%; height: auto; display: block; overflow: visible; }
  .empty { padding: 22px 8px; color: var(--muted); font-size: 12.5px; text-align: center; }
  .kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 12px; }
  .kpi {
    border: 1px solid var(--line);
    border-left: 4px solid var(--blue);
    border-radius: 10px;
    padding: 12px 14px;
    background: #fff;
    min-width: 0;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.04);
  }
  .kpi.tone-positive { border-left-color: var(--teal); }
  .kpi.tone-warning { border-left-color: var(--amber); }
  .kpi.tone-critical { border-left-color: var(--red); }
  .kpi-label { margin: 0; font-size: 11px; color: var(--muted); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
  .kpi-value { margin: 7px 0 4px; font-size: 25px; font-weight: 700; line-height: 1.15; overflow-wrap: anywhere; }
  .kpi-value.is-text { font-size: 17px; }
  .kpi-unit { font-size: 13px; color: var(--muted); font-weight: 500; margin-left: 2px; }
  .kpi-helper { margin: 0; font-size: 11.5px; color: var(--muted); }
  .notes ul { margin: 4px 0 0; padding-left: 18px; }
  .notes li { margin: 0 0 7px; font-size: 12.5px; color: #334155; overflow-wrap: anywhere; white-space: pre-wrap; }
  .notes.kind-ai { border-top: 3px solid var(--violet); }
  .notes.kind-warnings { border-top: 3px solid var(--amber); }
  .notes.kind-learning { border-top: 3px solid var(--teal); }
  .table-wrap { overflow-x: auto; max-width: 100%; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th {
    text-align: left;
    padding: 8px 9px;
    font-size: 10.5px;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: #475569;
    background: #f8fafc;
    border-bottom: 1px solid var(--line);
    white-space: nowrap;
  }
  td {
    padding: 8px 9px;
    border-bottom: 1px solid #eef2f7;
    vertical-align: top;
    color: #334155;
    overflow-wrap: anywhere;
  }
  td.num, th.num { text-align: right; white-space: nowrap; }
  tr:last-child td { border-bottom: 0; }
  .legend { display: flex; flex-wrap: wrap; gap: 8px 14px; margin-top: 4px; padding: 0 4px; }
  .legend-item { display: inline-flex; align-items: center; gap: 5px; font-size: 11.5px; color: #475569; }
  .legend-dot { width: 10px; height: 10px; border-radius: 3px; display: inline-block; }
  footer { padding: 10px 32px 28px; color: var(--muted); font-size: 11px; }
  @media (max-width: 900px) {
    .topbar { flex-direction: column; padding: 20px; }
    .meta { align-items: flex-start; text-align: left; }
    .tabs { padding: 0 12px; }
    main { padding: 16px 12px 8px; }
    .widget { grid-column: 1 / -1 !important; }
    footer { padding: 8px 14px 22px; }
  }
  @media print {
    body { background: #fff; }
    .tabs, .meta button { display: none !important; }
    .page[hidden] { display: grid !important; page-break-before: always; }
    .card { box-shadow: none; break-inside: avoid; }
  }
</style>
</head>
<body>
<header class="topbar">
  <div>
    <p class="eyebrow">MEAL PROJECT ANALYTICS</p>
    <h1 id="dash-title"></h1>
    <p class="subtitle" id="dash-subtitle"></p>
  </div>
  <div class="meta">
    <span id="dash-generated"></span>
    <button id="print-btn" type="button">Print / Save PDF</button>
  </div>
</header>
<nav class="tabs" id="tabs" role="tablist" aria-label="Dashboard pages"></nav>
<main id="pages"></main>
<footer>Generated by the MEAL Analytics API. AI-assisted outputs are drafts requiring human review.</footer>
<script type="application/json" id="dashboard-data">__DASHBOARD_JSON__</script>
<script>
(function () {
  "use strict";
  var dash = JSON.parse(document.getElementById("dashboard-data").textContent);
  var SVG_NS = "http://www.w3.org/2000/svg";
  var PALETTE = ["#2563eb", "#0d9488", "#d97706", "#7c3aed", "#dc2626", "#0891b2", "#65a30d", "#db2777", "#475569", "#ea580c"];
  var STATUS_COLORS = {
    achieved: "#0d9488", on_track: "#2563eb", at_risk: "#d97706", off_track: "#dc2626",
    not_measured: "#94a3b8", not_assessable: "#64748b", ollama: "#7c3aed", deterministic: "#0d9488"
  };

  function el(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function svg(tag, attrs) {
    var node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        if (attrs[key] !== null && attrs[key] !== undefined) node.setAttribute(key, String(attrs[key]));
      });
    }
    return node;
  }
  function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  function truncate(value, max) {
    var text = value === null || value === undefined ? "" : String(value);
    return text.length > max ? text.slice(0, max - 1) + "\u2026" : text;
  }
  function toNumber(value) {
    if (value === null || value === undefined || value === "") return null;
    var number = Number(value);
    return Number.isFinite(number) ? number : null;
  }
  function formatValue(value, format) {
    if (value === null || value === undefined || value === "") return "\u2014";
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return "\u2014";
      if (format === "integer") return Math.round(value).toLocaleString();
      if (format === "percent") return (Math.round(value * 10) / 10).toLocaleString() + "%";
      return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
    }
    return String(value);
  }
  function cellText(value, type) {
    if (value === null || value === undefined || value === "") return "\u2014";
    if (Array.isArray(value)) return value.length ? value.join(", ") : "\u2014";
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (type === "percent") return formatValue(Number(value), "percent");
    if (type === "integer") return formatValue(Number(value), "integer");
    if (type === "number") return formatValue(Number(value), "number");
    return String(value);
  }
  function displayDate(value) {
    if (!value) return "";
    var parsed = new Date(value);
    return isNaN(parsed.getTime()) ? String(value) : parsed.toLocaleString();
  }
  function colorFor(item, index) {
    if (item && item.series && STATUS_COLORS[item.series]) return STATUS_COLORS[item.series];
    return PALETTE[index % PALETTE.length];
  }
  function hexToRgb(hex) {
    var value = hex.replace("#", "");
    return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
  }
  function mixColor(a, b, ratio) {
    var ca = hexToRgb(a), cb = hexToRgb(b);
    var t = Math.max(0, Math.min(1, ratio));
    return "rgb(" + Math.round(ca[0] + (cb[0] - ca[0]) * t) + "," + Math.round(ca[1] + (cb[1] - ca[1]) * t) + "," + Math.round(ca[2] + (cb[2] - ca[2]) * t) + ")";
  }
  function heatColor(value) {
    if (value === null || value === undefined) return "#f1f5f9";
    var v = Math.max(-1, Math.min(1, Number(value)));
    return v >= 0 ? mixColor("#f8fafc", "#2563eb", v) : mixColor("#f8fafc", "#dc2626", -v);
  }
  function addTitle(node, text) {
    var title = svg("title");
    title.textContent = text;
    node.appendChild(title);
  }
  function showEmpty(container, message) {
    container.appendChild(el("div", "empty", message || "No data available for this chart."));
  }
  function addLegend(container, entries) {
    if (!entries || entries.length <= 1) return;
    var legend = el("div", "legend");
    entries.forEach(function (entry, index) {
      var item = el("span", "legend-item");
      var dot = el("span", "legend-dot");
      dot.style.background = entry.color || PALETTE[index % PALETTE.length];
      item.appendChild(dot);
      item.appendChild(document.createTextNode(String(entry.label)));
      legend.appendChild(item);
    });
    container.appendChild(legend);
  }

  function renderKpis(container, widget) {
    var index = {};
    var kpiList = Array.isArray(dash.kpis) ? dash.kpis : [];
    kpiList.forEach(function (kpi) { index[kpi.id] = kpi; });
    var ids = Array.isArray(widget.kpi_ids) ? widget.kpi_ids : kpiList.map(function (kpi) { return kpi.id; });
    var grid = el("div", "kpi-grid");
    ids.forEach(function (id) {
      var kpi = index[id];
      if (!kpi) return;
      var tone = ["positive", "warning", "critical", "neutral"].indexOf(kpi.tone) >= 0 ? kpi.tone : "neutral";
      var card = el("article", "kpi tone-" + tone);
      card.appendChild(el("p", "kpi-label", kpi.label));
      var valueLine = el("p", "kpi-value");
      var isNumber = typeof kpi.value === "number";
      if (!isNumber) valueLine.classList.add("is-text");
      var valueText = isNumber ? formatValue(kpi.value, kpi.unit === "%" ? "percent" : "number") : String(kpi.value === null || kpi.value === undefined ? "\u2014" : kpi.value);
      valueLine.appendChild(document.createTextNode(valueText));
      if (isNumber && kpi.unit && kpi.unit !== "%") valueLine.appendChild(el("span", "kpi-unit", kpi.unit));
      card.appendChild(valueLine);
      if (kpi.helper) card.appendChild(el("p", "kpi-helper", kpi.helper));
      grid.appendChild(card);
    });
    container.appendChild(grid);
  }

  function renderNotes(container, widget) {
    var items = Array.isArray(widget.items) ? widget.items : [];
    if (!items.length) { showEmpty(container, widget.empty_message || "No items to display."); return; }
    var list = el("ul");
    items.forEach(function (text) { list.appendChild(el("li", null, text)); });
    container.appendChild(list);
  }

  function renderTable(container, widget) {
    var rows = Array.isArray(widget.rows) ? widget.rows : [];
    var columns = Array.isArray(widget.columns) ? widget.columns : [];
    if (!rows.length || !columns.length) { showEmpty(container, widget.empty_message || "No rows to display."); return; }
    var wrap = el("div", "table-wrap");
    var table = el("table");
    var thead = el("thead");
    var headRow = el("tr");
    columns.forEach(function (col) {
      var th = el("th", col.type === "number" || col.type === "integer" || col.type === "percent" ? "num" : null, col.label || col.key);
      th.scope = "col";
      headRow.appendChild(th);
    });
    thead.appendChild(headRow);
    table.appendChild(thead);
    var tbody = el("tbody");
    rows.forEach(function (row) {
      var tr = el("tr");
      columns.forEach(function (col) {
        var numeric = col.type === "number" || col.type === "integer" || col.type === "percent";
        tr.appendChild(el("td", numeric ? "num" : null, cellText(row ? row[col.key] : null, col.type)));
      });
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    container.appendChild(wrap);
  }

  function renderHorizontalBar(container, chart, data) {
    var width = 680, left = 172, right = 64, top = 20, bottom = 30, rowHeight = 31;
    var height = Math.max(130, top + data.length * rowHeight + bottom);
    var plotWidth = width - left - right;
    var values = data.map(function (d) { return d.number; });
    var minValue = Math.min.apply(null, [0].concat(values));
    var maxValue = Math.max.apply(null, [0].concat(values));
    if (minValue === maxValue) maxValue = minValue + 1;
    function xScale(value) { return left + ((value - minValue) / (maxValue - minValue)) * plotWidth; }
    var root = svg("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": chart.title });
    for (var tick = 0; tick <= 4; tick++) {
      var tickValue = minValue + ((maxValue - minValue) * tick) / 4;
      var tickX = xScale(tickValue);
      root.appendChild(svg("line", { x1: tickX, y1: top - 4, x2: tickX, y2: top + data.length * rowHeight, stroke: "#e2e8f0", "stroke-width": 1 }));
      var tickText = svg("text", { x: tickX, y: height - 9, "text-anchor": "middle", "font-size": 10, fill: "#64748b" });
      tickText.textContent = formatValue(tickValue, chart.value_format);
      root.appendChild(tickText);
    }
    data.forEach(function (d, index) {
      var y = top + index * rowHeight;
      var label = svg("text", { x: left - 10, y: y + rowHeight / 2 + 4, "text-anchor": "end", "font-size": 11.5, fill: "#334155" });
      label.textContent = truncate(d.label, 26);
      root.appendChild(label);
      addTitle(label, String(d.label));
      var x1 = xScale(0), x2 = xScale(d.number);
      var barX = Math.min(x1, x2);
      var barWidth = Math.max(2, Math.abs(x2 - x1));
      var bar = svg("rect", { x: barX, y: y + 5, width: barWidth, height: rowHeight - 10, rx: 4, fill: colorFor(d.raw, index), opacity: 0.9 });
      addTitle(bar, d.label + ": " + formatValue(d.number, chart.value_format) + (d.raw && d.raw.detail ? " \u2022 " + d.raw.detail : ""));
      root.appendChild(bar);
      var valueText = svg("text", {
        x: d.number >= 0 ? barX + barWidth + 6 : barX - 6,
        y: y + rowHeight / 2 + 4,
        "text-anchor": d.number >= 0 ? "start" : "end",
        "font-size": 11,
        "font-weight": 600,
        fill: "#0f172a"
      });
      valueText.textContent = formatValue(d.number, chart.value_format);
      root.appendChild(valueText);
    });
    container.appendChild(root);
  }

  function renderVerticalBar(container, chart, data) {
    var width = 680, height = 320, left = 54, right = 20, top = 24, bottom = 58;
    var plotWidth = width - left - right, plotHeight = height - top - bottom;
    var values = data.map(function (d) { return d.number; });
    var minValue = Math.min.apply(null, [0].concat(values));
    var maxValue = Math.max.apply(null, [0].concat(values));
    if (minValue === maxValue) maxValue = minValue + 1;
    function yScale(value) { return top + plotHeight - ((value - minValue) / (maxValue - minValue)) * plotHeight; }
    var root = svg("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": chart.title });
    for (var tick = 0; tick <= 4; tick++) {
      var tickValue = minValue + ((maxValue - minValue) * tick) / 4;
      var tickY = yScale(tickValue);
      root.appendChild(svg("line", { x1: left, y1: tickY, x2: width - right, y2: tickY, stroke: "#e2e8f0", "stroke-width": 1 }));
      var tickText = svg("text", { x: left - 8, y: tickY + 3.5, "text-anchor": "end", "font-size": 10, fill: "#64748b" });
      tickText.textContent = formatValue(tickValue, chart.value_format);
      root.appendChild(tickText);
    }
    var band = plotWidth / data.length;
    var barWidth = Math.min(58, Math.max(10, band * 0.62));
    data.forEach(function (d, index) {
      var centerX = left + band * index + band / 2;
      var zeroY = yScale(0), valueY = yScale(d.number);
      var barY = Math.min(zeroY, valueY);
      var barHeight = Math.max(2, Math.abs(valueY - zeroY));
      var bar = svg("rect", { x: centerX - barWidth / 2, y: barY, width: barWidth, height: barHeight, rx: 4, fill: colorFor(d.raw, index), opacity: 0.9 });
      addTitle(bar, d.label + ": " + formatValue(d.number, chart.value_format));
      root.appendChild(bar);
      var valueText = svg("text", { x: centerX, y: d.number >= 0 ? barY - 6 : barY + barHeight + 13, "text-anchor": "middle", "font-size": 11, "font-weight": 600, fill: "#0f172a" });
      valueText.textContent = formatValue(d.number, chart.value_format);
      root.appendChild(valueText);
      var label = svg("text", { x: centerX, y: height - 26, "text-anchor": "middle", "font-size": 11, fill: "#334155" });
      label.textContent = truncate(d.label, 14);
      addTitle(label, String(d.label));
      root.appendChild(label);
    });
    container.appendChild(root);
  }

  function renderBar(container, chart, data) {
    if (!data.length) { showEmpty(container, chart.empty_message); return; }
    if (chart.orientation === "horizontal") renderHorizontalBar(container, chart, data);
    else renderVerticalBar(container, chart, data);
  }

  function renderLine(container, chart, data) {
    if (!data.length) { showEmpty(container, chart.empty_message); return; }
    var groups = new Map();
    data.forEach(function (d) {
      var x = d.x === null || d.x === undefined ? null : String(d.x);
      var y = toNumber(d.y);
      if (x === null || y === null) return;
      var series = d.series ? String(d.series) : (chart.y_label || "Series");
      if (!groups.has(series)) groups.set(series, []);
      groups.get(series).push({ x: x, y: y });
    });
    var seriesList = Array.from(groups.entries()).filter(function (entry) { return entry[1].length > 0; }).slice(0, 8);
    if (!seriesList.length) { showEmpty(container, chart.empty_message); return; }
    var xValues = Array.from(new Set(data.map(function (d) { return d.x === null || d.x === undefined ? null : String(d.x); }).filter(function (x) { return x !== null; }))).sort();
    if (!xValues.length) { showEmpty(container, chart.empty_message); return; }
    var allY = [];
    seriesList.forEach(function (entry) { entry[1].forEach(function (point) { allY.push(point.y); }); });
    var minY = Math.min.apply(null, allY), maxY = Math.max.apply(null, allY);
    var span = maxY - minY;
    var pad = span === 0 ? Math.max(Math.abs(minY) * 0.1, 1) : span * 0.08;
    minY -= pad; maxY += pad;
    var width = 680, height = 320, left = 58, right = 22, top = 22, bottom = 58;
    var plotWidth = width - left - right, plotHeight = height - top - bottom;
    function xScale(index) { return xValues.length === 1 ? left + plotWidth / 2 : left + (index / (xValues.length - 1)) * plotWidth; }
    function yScale(value) { return top + plotHeight - ((value - minY) / (maxY - minY)) * plotHeight; }
    var root = svg("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": chart.title });
    for (var tick = 0; tick <= 4; tick++) {
      var tickValue = minY + ((maxY - minY) * tick) / 4;
      var tickY = yScale(tickValue);
      root.appendChild(svg("line", { x1: left, y1: tickY, x2: width - right, y2: tickY, stroke: "#e2e8f0", "stroke-width": 1 }));
      var tickText = svg("text", { x: left - 8, y: tickY + 3.5, "text-anchor": "end", "font-size": 10, fill: "#64748b" });
      tickText.textContent = formatValue(tickValue, chart.value_format);
      root.appendChild(tickText);
    }
    var maxLabels = Math.min(5, xValues.length);
    var labelIndexes = [];
    for (var index = 0; index < maxLabels; index++) {
      labelIndexes.push(maxLabels === 1 ? 0 : Math.round((index * (xValues.length - 1)) / (maxLabels - 1)));
    }
    Array.from(new Set(labelIndexes)).forEach(function (xIndex) {
      var xPos = xScale(xIndex);
      var label = svg("text", { x: xPos, y: height - 26, "text-anchor": "middle", "font-size": 10, fill: "#64748b" });
      label.textContent = truncate(xValues[xIndex], 12);
      addTitle(label, xValues[xIndex]);
      root.appendChild(label);
    });
    var xIndexMap = {};
    xValues.forEach(function (value, idx) { xIndexMap[value] = idx; });
    var legendEntries = [];
    seriesList.forEach(function (entry, seriesIndex) {
      var name = entry[0], points = entry[1];
      var color = PALETTE[seriesIndex % PALETTE.length];
      legendEntries.push({ label: name, color: color });
      var pathParts = [];
      points.forEach(function (point) {
        pathParts.push((pathParts.length ? "L" : "M") + xScale(xIndexMap[point.x]).toFixed(1) + " " + yScale(point.y).toFixed(1));
      });
      root.appendChild(svg("path", { d: pathParts.join(" "), fill: "none", stroke: color, "stroke-width": 2.2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
      if (points.length <= 80) {
        points.forEach(function (point) {
          var circle = svg("circle", { cx: xScale(xIndexMap[point.x]), cy: yScale(point.y), r: points.length <= 30 ? 3.2 : 2.1, fill: color, stroke: "#ffffff", "stroke-width": 1 });
          addTitle(circle, name + " \u2022 " + point.x + ": " + formatValue(point.y, chart.value_format));
          root.appendChild(circle);
        });
      }
    });
    container.appendChild(root);
    addLegend(container, legendEntries);
  }

  function renderScatter(container, chart, data) {
    var points = [];
    data.forEach(function (d) {
      var x = toNumber(d.x), y = toNumber(d.y);
      if (x !== null && y !== null) points.push({ x: x, y: y });
    });
    if (!points.length) { showEmpty(container, chart.empty_message); return; }
    var xs = points.map(function (p) { return p.x; }), ys = points.map(function (p) { return p.y; });
    var minX = Math.min.apply(null, xs), maxX = Math.max.apply(null, xs);
    var minY = Math.min.apply(null, ys), maxY = Math.max.apply(null, ys);
    var padX = maxX === minX ? Math.max(Math.abs(minX) * 0.1, 1) : (maxX - minX) * 0.08;
    var padY = maxY === minY ? Math.max(Math.abs(minY) * 0.1, 1) : (maxY - minY) * 0.08;
    minX -= padX; maxX += padX; minY -= padY; maxY += padY;
    var width = 680, height = 340, left = 64, right = 22, top = 20, bottom = 62;
    var plotWidth = width - left - right, plotHeight = height - top - bottom;
    function xScale(value) { return left + ((value - minX) / (maxX - minX)) * plotWidth; }
    function yScale(value) { return top + plotHeight - ((value - minY) / (maxY - minY)) * plotHeight; }
    var root = svg("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": chart.title });
    for (var tick = 0; tick <= 4; tick++) {
      var tv = minY + ((maxY - minY) * tick) / 4;
      var ty = yScale(tv);
      root.appendChild(svg("line", { x1: left, y1: ty, x2: width - right, y2: ty, stroke: "#e2e8f0", "stroke-width": 1 }));
      var textY = svg("text", { x: left - 8, y: ty + 3.5, "text-anchor": "end", "font-size": 10, fill: "#64748b" });
      textY.textContent = formatValue(tv, "number");
      root.appendChild(textY);
      var xv = minX + ((maxX - minX) * tick) / 4;
      var tx = xScale(xv);
      var textX = svg("text", { x: tx, y: height - 30, "text-anchor": "middle", "font-size": 10, fill: "#64748b" });
      textX.textContent = formatValue(xv, "number");
      root.appendChild(textX);
    }
    var xLabel = svg("text", { x: left + plotWidth / 2, y: height - 8, "text-anchor": "middle", "font-size": 11, fill: "#334155" });
    xLabel.textContent = truncate(chart.x_label || "x", 48);
    root.appendChild(xLabel);
    var yLabel = svg("text", { x: 16, y: top + plotHeight / 2, "text-anchor": "middle", "font-size": 11, fill: "#334155", transform: "rotate(-90 16 " + (top + plotHeight / 2) + ")" });
    yLabel.textContent = truncate(chart.y_label || "y", 42);
    root.appendChild(yLabel);
    points.forEach(function (point) {
      var cx = xScale(point.x), cy = yScale(point.y);
      var circle = svg("circle", { cx: cx, cy: cy, r: 4, fill: "#2563eb", opacity: 0.72, stroke: "#ffffff", "stroke-width": 0.8 });
      addTitle(circle, (chart.x_label || "x") + ": " + formatValue(point.x, "number") + " \u2022 " + (chart.y_label || "y") + ": " + formatValue(point.y, "number"));
      root.appendChild(circle);
    });
    container.appendChild(root);
  }

  function renderHeatmap(container, chart, data) {
    var xLabels = Array.isArray(chart.x_labels) && chart.x_labels.length ? chart.x_labels.map(String) : Array.from(new Set(data.map(function (d) { return String(d.x); })));
    var yLabels = Array.isArray(chart.y_labels) && chart.y_labels.length ? chart.y_labels.map(String) : Array.from(new Set(data.map(function (d) { return String(d.y); })));
    if (!xLabels.length || !yLabels.length) { showEmpty(container, chart.empty_message); return; }
    var lookup = {};
    data.forEach(function (d) {
      if (d && d.x !== undefined && d.y !== undefined) lookup[String(d.y) + "\u0000" + String(d.x)] = toNumber(d.value);
    });
    var width = 680, left = 132, right = 16, top = 86, bottom = 16;
    var cellWidth = (width - left - right) / xLabels.length;
    var cellHeight = Math.max(26, Math.min(44, cellWidth * 0.72));
    var height = top + yLabels.length * cellHeight + bottom;
    var root = svg("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": chart.title });
    xLabels.forEach(function (label, colIndex) {
      var cx = left + colIndex * cellWidth + cellWidth / 2;
      var textNode = svg("text", { x: cx, y: top - 10, "text-anchor": "end", "font-size": 10, fill: "#475569", transform: "rotate(-32 " + cx + " " + (top - 10) + ")" });
      textNode.textContent = truncate(label, 18);
      addTitle(textNode, label);
      root.appendChild(textNode);
    });
    yLabels.forEach(function (label, rowIndex) {
      var cy = top + rowIndex * cellHeight + cellHeight / 2 + 3.5;
      var textNode = svg("text", { x: left - 8, y: cy, "text-anchor": "end", "font-size": 10.5, fill: "#334155" });
      textNode.textContent = truncate(label, 20);
      addTitle(textNode, label);
      root.appendChild(textNode);
      xLabels.forEach(function (xLabel, colIndex) {
        var value = lookup[String(label) + "\u0000" + String(xLabel)];
        var cell = svg("rect", { x: left + colIndex * cellWidth + 1, y: top + rowIndex * cellHeight + 1, width: Math.max(1, cellWidth - 2), height: Math.max(1, cellHeight - 2), rx: 3, fill: heatColor(value) });
        addTitle(cell, label + " \u00d7 " + xLabel + ": " + (value === null || value === undefined ? "not available" : formatValue(value, "number")));
        root.appendChild(cell);
        if (value !== null && value !== undefined && cellWidth >= 34) {
          var valueText = svg("text", { x: left + colIndex * cellWidth + cellWidth / 2, y: top + rowIndex * cellHeight + cellHeight / 2 + 3.5, "text-anchor": "middle", "font-size": 10, "font-weight": 600, fill: Math.abs(value) > 0.55 ? "#ffffff" : "#0f172a" });
          valueText.textContent = value.toFixed(1);
          root.appendChild(valueText);
        }
      });
    });
    container.appendChild(root);
  }

  function renderDonut(container, chart, data) {
    var items = data.filter(function (d) { return d.number > 0 && Number.isFinite(d.number); });
    if (!items.length) { showEmpty(container, chart.empty_message); return; }
    var total = items.reduce(function (sum, item) { return sum + item.number; }, 0);
    if (total <= 0) { showEmpty(container, chart.empty_message); return; }
    var cx = 150, cy = 142, outer = 88, inner = 54;
    var width = 680, height = Math.max(284, 60 + items.length * 23);
    var root = svg("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": chart.title });
    var startAngle = -Math.PI / 2;
    items.forEach(function (item, index) {
      var fraction = item.number / total;
      var slice = fraction * Math.PI * 2;
      var color = PALETTE[index % PALETTE.length];
      if (slice >= Math.PI * 2 - 0.00001) {
        var ring = svg("circle", { cx: cx, cy: cy, r: (outer + inner) / 2, fill: "none", stroke: color, "stroke-width": outer - inner });
        addTitle(ring, item.label + ": " + formatValue(item.number, chart.value_format) + " (100%)");
        root.appendChild(ring);
      } else {
        var endAngle = startAngle + slice;
        var sx = cx + outer * Math.cos(startAngle), sy = cy + outer * Math.sin(startAngle);
        var ex = cx + outer * Math.cos(endAngle), ey = cy + outer * Math.sin(endAngle);
        var isx = cx + inner * Math.cos(endAngle), isy = cy + inner * Math.sin(endAngle);
        var iex = cx + inner * Math.cos(startAngle), iey = cy + inner * Math.sin(startAngle);
        var largeArc = slice > Math.PI ? 1 : 0;
        var pathData = "M " + sx.toFixed(2) + " " + sy.toFixed(2) +
          " A " + outer + " " + outer + " 0 " + largeArc + " 1 " + ex.toFixed(2) + " " + ey.toFixed(2) +
          " L " + isx.toFixed(2) + " " + isy.toFixed(2) +
          " A " + inner + " " + inner + " 0 " + largeArc + " 0 " + iex.toFixed(2) + " " + iey.toFixed(2) + " Z";
        var sliceNode = svg("path", { d: pathData, fill: color, stroke: "#ffffff", "stroke-width": 1.5 });
        addTitle(sliceNode, item.label + ": " + formatValue(item.number, chart.value_format) + " (" + (fraction * 100).toFixed(1) + "%)");
        root.appendChild(sliceNode);
      }
      startAngle += slice;
      var legendY = 44 + index * 23;
      root.appendChild(svg("rect", { x: 300, y: legendY - 10, width: 11, height: 11, rx: 3, fill: color }));
      var legendLabel = svg("text", { x: 318, y: legendY, "font-size": 11.5, fill: "#334155" });
      legendLabel.textContent = truncate(item.label, 36);
      addTitle(legendLabel, item.label);
      root.appendChild(legendLabel);
      var legendValue = svg("text", { x: 650, y: legendY, "font-size": 11, "font-weight": 600, "text-anchor": "end", fill: "#0f172a" });
      legendValue.textContent = formatValue(item.number, chart.value_format) + " \u2022 " + (fraction * 100).toFixed(1) + "%";
      root.appendChild(legendValue);
    });
    var totalText = svg("text", { x: cx, y: cy + 2, "text-anchor": "middle", "font-size": 24, "font-weight": 700, fill: "#0f172a" });
    totalText.textContent = formatValue(total, chart.value_format);
    root.appendChild(totalText);
    var totalLabel = svg("text", { x: cx, y: cy + 21, "text-anchor": "middle", "font-size": 10.5, fill: "#64748b" });
    totalLabel.textContent = "Total";
    root.appendChild(totalLabel);
    container.appendChild(root);
  }

  function renderChart(container, chart) {
    var data = Array.isArray(chart.data) ? chart.data : [];
    function normalized(key) {
      var list = [];
      data.forEach(function (raw) {
        if (!raw || typeof raw !== "object") return;
        var number = toNumber(key === "value" ? raw.value : raw.y);
        if (number === null) return;
        list.push({
          raw: raw,
          number: number,
          label: raw.label !== undefined ? String(raw.label) : (raw.x !== undefined ? String(raw.x) : ""),
          x: raw.x,
          y: raw.y,
          series: raw.series
        });
      });
      return list;
    }
    var type = String(chart.type || "bar");
    if (type === "bar") renderBar(container, chart, normalized("value"));
    else if (type === "donut") renderDonut(container, chart, normalized("value"));
    else if (type === "line") {
      var lineData = [];
      data.forEach(function (raw) {
        if (!raw || typeof raw !== "object") return;
        var y = toNumber(raw.y);
        if (y === null || raw.x === null || raw.x === undefined) return;
        lineData.push({ x: raw.x, y: y, series: raw.series });
      });
      renderLine(container, chart, lineData);
    } else if (type === "scatter") {
      renderScatter(container, chart, data);
    } else if (type === "heatmap") {
      renderHeatmap(container, chart, data);
    } else {
      showEmpty(container, "Unsupported chart type: " + type);
    }
  }

  function widgetCard(title, subtitle, span, extraClass) {
    var article = el("article", "widget card" + (extraClass ? " " + extraClass : ""));
    var safeSpan = Math.max(1, Math.min(12, Number(span) || 12));
    article.style.gridColumn = "span " + safeSpan;
    var head = el("div", "card-head");
    head.appendChild(el("h2", "card-title", title || ""));
    if (subtitle) head.appendChild(el("p", "card-subtitle", subtitle));
    article.appendChild(head);
    var body = el("div", "chart-body");
    article.appendChild(body);
    return { article: article, body: body };
  }

  function init() {
    document.getElementById("dash-title").textContent = dash.title || "Project analysis dashboard";
    document.getElementById("dash-subtitle").textContent = dash.subtitle || "";
    document.getElementById("dash-generated").textContent = dash.generated_at ? "Generated " + displayDate(dash.generated_at) : "";
    document.getElementById("print-btn").addEventListener("click", function () { window.print(); });

    var chartIndex = {};
    (dash.charts || []).forEach(function (chart) { chartIndex[chart.id] = chart; });
    var tableIndex = {};
    (dash.tables || []).forEach(function (table) { tableIndex[table.id] = table; });
    var noteIndex = {};
    (dash.notes || []).forEach(function (note) { noteIndex[note.id] = note; });

    var tabsRoot = document.getElementById("tabs");
    var pagesRoot = document.getElementById("pages");
    var layoutPages = (dash.layout && Array.isArray(dash.layout.pages)) ? dash.layout.pages : [];
    var sections = [];
    var buttons = [];

    function activate(pageId) {
      sections.forEach(function (section) { section.hidden = section.getAttribute("data-page") !== pageId; });
      buttons.forEach(function (button) {
        var selected = button.getAttribute("data-page") === pageId;
        button.setAttribute("aria-selected", selected ? "true" : "false");
        button.tabIndex = selected ? 0 : -1;
      });
    }

    layoutPages.forEach(function (pageLayout, pageIndex) {
      var section = el("section", "page");
      section.setAttribute("data-page", pageLayout.id);
      section.setAttribute("aria-label", pageLayout.title || pageLayout.id);
      (pageLayout.widgets || []).forEach(function (widget) {
        if (!widget) return;
        if (widget.kind === "kpis") {
          var kpiCard = el("article", "widget");
          kpiCard.style.gridColumn = "span " + Math.max(1, Math.min(12, Number(widget.span) || 12));
          renderKpis(kpiCard, widget);
          section.appendChild(kpiCard);
        } else if (widget.kind === "chart") {
          var chart = chartIndex[widget.id];
          if (!chart) return;
          var built = widgetCard(chart.title, chart.subtitle, widget.span);
          renderChart(built.body, chart);
          section.appendChild(built.article);
        } else if (widget.kind === "table") {
          var table = tableIndex[widget.id];
          if (!table) return;
          var tableCard = widgetCard(table.title, table.subtitle, widget.span);
          renderTable(tableCard.body, table);
          section.appendChild(tableCard.article);
        } else if (widget.kind === "notes") {
          var note = noteIndex[widget.id];
          if (!note) return;
          var noteCard = widgetCard(note.title, null, widget.span, "notes kind-" + (note.kind || "info"));
          renderNotes(noteCard.body, note);
          section.appendChild(noteCard.article);
        }
      });
      if (!section.childNodes.length) {
        var emptyCard = widgetCard(pageLayout.title || "Analysis", null, 12);
        showEmpty(emptyCard.body, "No widgets are available for this page.");
        section.appendChild(emptyCard.article);
      }
      if (pageIndex > 0) section.hidden = true;
      pagesRoot.appendChild(section);
      sections.push(section);

      var button = el("button", null, pageLayout.title || pageLayout.id);
      button.type = "button";
      button.setAttribute("role", "tab");
      button.setAttribute("data-page", pageLayout.id);
      button.setAttribute("aria-controls", pageLayout.id);
      button.setAttribute("aria-selected", pageIndex === 0 ? "true" : "false");
      button.tabIndex = pageIndex === 0 ? 0 : -1;
      button.addEventListener("click", function () { activate(pageLayout.id); });
      button.addEventListener("keydown", function (event) {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        var nextIndex = (pageIndex + (event.key === "ArrowRight" ? 1 : -1) + layoutPages.length) % layoutPages.length;
        var nextButton = buttons[nextIndex];
        if (nextButton) { nextButton.focus(); activate(nextButton.getAttribute("data-page")); }
      });
      tabsRoot.appendChild(button);
      buttons.push(button);
    });

    if (layoutPages[0]) activate(layoutPages[0].id);
  }

  init();
})();
</script>
</body>
</html>
"""
