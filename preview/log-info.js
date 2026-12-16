"use strict";

// Use the detail text for severity. A reset or restart describes a response to
// an earlier event, even when it repeats the alarm or fault code.
function logSeverity(detail) {
  if (/(?:清零|复位|恢复|解除|消除|故障自启动|无故障|无报警)\s*$/.test(detail)) return "normal";
  if (/[（(]\s*F\d+\s*[）)]/i.test(detail)) return "fault";
  if (/[（(]\s*A\d+\s*[）)]/i.test(detail)) return "alarm";
  if (detail.includes("故障")) return "fault";
  return detail.includes("报警") ? "alarm" : "normal";
}

function parseLogRow(text, date, source) {
  // HMI exports sometimes leave commas in D unquoted. Preserve the rest of
  // the line as one detail field. B and C are not needed for playback.
  const fields = /^("[^"]*"|[^,]*),(?:"[^"]*"|[^,]*),(?:"[^"]*"|[^,]*),(.*)$/.exec(text);
  if (!fields) return null;
  const day = date?.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
  let stamp = fields[1].replace(/^"|"$/g, "").trim();
  if (day && /^\d{2}:/.test(stamp)) stamp = day + " " + stamp;
  if (day && stamp.slice(0, 10) !== day) return null;
  if (/ \d{2}:\d{2}:\d{2}$/.test(stamp)) stamp += ":0";
  stamp = stamp.replace(/\.(\d{1,3})$/, (_, fraction) => ":" + fraction.padEnd(3, "0"));
  const time = parseDeviceClock(stamp);
  let name = fields[2];
  if (/^"(?:[^"]|"")*"$/.test(name)) name = name.slice(1, -1).replaceAll('""', '"');
  if (time === null || !name.trim()) return null;
  return { time, kind: "log", name, source, severity: logSeverity(name) };
}

function logInterval(ms) {
  if (ms < 1000) return ms + " ms";
  if (ms < 60000) return (ms / 1000).toFixed(3) + " s";
  return formatOffset(ms).replace(/^(\d+)\./, "$1 天 ");
}

function selectedLogRange(logs, first, second) {
  // Indices distinguish adjacent records with the same device timestamp.
  const start = Math.min(first.index, second.index);
  const end = Math.max(first.index, second.index);
  return logs.slice(start, end + 1);
}

function setupLogInfo() {
  const labels = { fault: "故障", alarm: "报警", normal: "普通" };
  const day = byId("log-day");
  const query = byId("log-query");
  const scroll = byId("log-scroll");
  const body = byId("log-rows");
  const clear = byId("log-clear");
  const pageSize = 100;
  let logs = [];
  let matches = [];
  let page = 0;
  let anchor = null;
  let range = null;
  let listPosition = null;

  function appendRow(entry) {
    const row = body.insertRow();
    row.dataset.level = entry.severity;
    row.title = entry.source;
    const stamp = addCell(row, "");
    const date = document.createElement("span");
    date.textContent = entry.clock.slice(0, 10);
    stamp.append(date, " ", entry.clock.slice(11));
    const label = addCell(row, labels[entry.severity]);
    label.className = "log-level";
    const cell = addCell(row, "");
    if (range) {
      cell.textContent = entry.name;
      const delta = entry.time - range[0].time;
      addCell(row, (delta ? "+" : "") + logInterval(delta)).className = "log-relative";
      if (entry === range[0] || entry === range[range.length - 1]) row.className = "log-endpoint";
    } else {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "event-link";
      button.textContent = entry.name;
      button.setAttribute("aria-pressed", String(entry === anchor));
      if (entry === anchor) row.className = "log-endpoint";
      cell.append(button);
      row.addEventListener("click", () => select(entry, row));
    }
  }

  function updateSelection() {
    show("log-filters", !range);
    show("log-selection", !!anchor);
    show("log-relative", !!range);
    if (!anchor) return;
    clear.textContent = range ? "返回列表" : "取消选择";
    if (range) {
      const start = range[0], end = range[range.length - 1];
      const sameDate = start.clock.slice(0, 10) === end.clock.slice(0, 10);
      text("log-selection-text", start.clock + " 至 " + (sameDate ? end.clock.slice(11) : end.clock));
      text("log-duration", "历时 " + logInterval(end.time - start.time));
    } else {
      text("log-selection-text", "已选 " + anchor.clock + "，请再选一条");
      text("log-duration", "");
    }
  }

  function select(entry, row) {
    if (entry === anchor) return clearSelection();
    if (!anchor) {
      anchor = entry;
      row.className = "log-endpoint";
      row.querySelector("button").setAttribute("aria-pressed", "true");
      updateSelection();
      return;
    }
    listPosition = { page, top: scroll.scrollTop, row: row.sectionRowIndex };
    range = selectedLogRange(logs, anchor, entry);
    page = 0;
    updateSelection();
    renderPage();
    clear.focus({ preventScroll: true });
  }

  function clearSelection() {
    const previous = listPosition;
    anchor = range = listPosition = null;
    updateSelection();
    if (previous) {
      page = previous.page;
      renderPage();
      scroll.scrollTop = previous.top;
      body.rows[previous.row].querySelector("button").focus({ preventScroll: true });
    } else {
      const selected = body.querySelector(".log-endpoint");
      if (selected) {
        selected.classList.remove("log-endpoint");
        selected.querySelector("button").setAttribute("aria-pressed", "false");
      }
    }
  }

  function renderPage() {
    const entries = range ?? matches;
    const start = page * pageSize;
    body.replaceChildren();
    for (const entry of entries.slice(start, start + pageSize)) appendRow(entry);
    scroll.scrollTop = 0;
    show("log-scroll", entries.length > 0);
    show("log-no-match", !entries.length);
    show("log-pages", entries.length > 0);
    text("log-count", "第 " + (start + 1) + "–" + (start + body.rows.length) + " 条，共 " + numberFormat.format(entries.length) + " 条");
    byId("log-prev").disabled = !page;
    byId("log-next").disabled = start + pageSize >= entries.length;
  }

  function filter() {
    page = 0;
    const term = query.value.trim().toLowerCase();
    const timeTerm = term.replace(/(\d{2}:\d{2}:\d{2}):(\d{1,3})$/, (_, time, ms) => time + "." + pad(ms, 3));
    matches = logs.filter(entry => {
      if (day.value && !entry.clock.startsWith(day.value)) return false;
      return !term || entry.clock.includes(timeTerm) || entry.name.toLowerCase().includes(term);
    });
    renderPage();
  }

  function reset() {
    day.selectedIndex = 0;
    query.value = "";
    filter();
  }

  day.addEventListener("change", filter);
  query.addEventListener("input", filter);
  clear.addEventListener("click", clearSelection);
  byId("log-reset").addEventListener("click", reset);
  byId("log-prev").addEventListener("click", () => { page--; renderPage(); });
  byId("log-next").addEventListener("click", () => { page++; renderPage(); });

  return function load(record) {
    anchor = range = listPosition = null;
    updateSelection();
    logs = record.events.filter(item => item.kind === "log")
      .map((item, index) => ({ ...item, index, clock: clockText(item.time) }));
    text("log-title", record.simulated && logs.length ? "设备日志模拟记录" : record.title);
    text("log-badge", record.simulated ? "模拟样例" : "现场记录");
    show("log-empty", !logs.length);
    show("log-list", logs.length > 0);
    const dates = new Set(logs.map(entry => entry.clock.slice(0, 10)));
    day.replaceChildren();
    if (dates.size > 1) day.add(new Option("全部日期", ""));
    for (const date of dates) day.add(new Option(date, date));
    day.disabled = dates.size <= 1;
    if (logs.length) {
      const last = logs[logs.length - 1].clock;
      text("log-range", logs[0].clock + " 至 " + (dates.size === 1 ? last.slice(11) : last));
      day.value = last.slice(0, 10);
    } else {
      text("log-range", "");
    }
    query.value = "";
    filter();
  };
}
