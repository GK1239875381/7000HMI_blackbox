const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const read = name => readFileSync(path.join(__dirname, "..", name), "utf8");
const page = read("7000HmiBlackBox.html.in");
const reader = page.slice(page.indexOf("// ZIP and HMI CSV readers."), page.indexOf("// Presentation and interaction."));
const context = vm.createContext({ TextDecoder });
vm.runInContext(read("log-info.js") + "\n" + reader, context);

function file(name, csv, folder = "") {
  return { name, webkitRelativePath: folder ? folder + "/" + name : "", arrayBuffer: () => new TextEncoder().encode(csv).buffer };
}

test("log selection includes both rows and hidden neighbors in either direction, even at tied times", () => {
  const logs = [0, 0, 0, 4, 6, 6].map((time, index) => ({ time, index }));
  const expected = logs.slice(1, 5);
  assert.deepEqual(context.selectedLogRange(logs, logs[1], logs[4]), expected);
  assert.deepEqual(context.selectedLogRange(logs, logs[4], logs[1]), expected);
  assert.deepEqual(context.selectedLogRange(logs, logs[2], logs[1]), logs.slice(1, 3));
});

test("relative time retains milliseconds and distinguishes whole days", () => {
  assert.equal(context.logInterval(0), "0 ms");
  assert.equal(context.logInterval(13), "13 ms");
  assert.equal(context.logInterval(1004), "1.004 s");
  assert.equal(context.logInterval(60003), "00:01:00.003");
  assert.equal(context.logInterval(86400004), "1 天 00:00:00.004");
});

test("device clock preserves milliseconds and source order, even at identical times", async () => {
  const csv = "\uFEFF2026-01-14 03:03:21:36,5,3,运行状态: 停机\r\n" +
    "\uFEFF2026-01-14 03:03:20:188,5,0,高压失电\n" +
    "\uFEFF2026-01-14 03:03:20:188,5,4,系统状态: 系统故障\n";
  const record = await context.loadLocalCsv([file("20260114.csv", csv)], "test", false);
  assert.deepEqual(Array.from(record.events, e => [e.name, e.offset, e.severity]), [
    ["高压失电", 0, "normal"], ["系统状态: 系统故障", 0, "fault"], ["运行状态: 停机", 848, "normal"]
  ]);
  assert.equal(record.events[1].source, "20260114.csv · 第 3 行");
  assert.equal(record.diagnostics.length, 0);
});

test("log detail and codes distinguish active events from resets and restarts", () => {
  for (const name of ["用户高压电源欠压(F09)", "输入电压异常(F160)", "C6单元: 过压故障", "总故障有效", "复位失败(F66)"]) {
    assert.equal(context.logSeverity(name), "fault", name);
  }
  for (const name of ["单元旁路成功(A83)", "电源报警", "风机电源报警（A157）"]) {
    assert.equal(context.logSeverity(name), "alarm", name);
  }
  for (const name of ["报警清零", "故障清零", "C6单元: 过压故障-复位", "故障自启动", "运行状态: 停机", "风机电源报警(A157)-恢复"]) {
    assert.equal(context.logSeverity(name), "normal", name);
  }
});

test("only loginfo in a directory contributes logs, dates use the filename, and B/C are optional values", async () => {
  const csv = '00:00:00:5,,,"温度, ""正常"""\n';
  const record = await context.loadLocalCsv([
    file("20260114.csv", csv, "SD/loginfo"),
    file("20260113.CSV", "23:59:59.9,地址,0,信息,含逗号\n", "SD/LOGINFO"),
    file("20260114.csv", csv, "SD/backup"),
    file("20260114.csv", "2026-01-14 00:00:00:5,1,0,0\n", "SD/fiberinfo")
  ], "test", true);
  assert.deepEqual(Array.from(record.events, e => [e.name, e.offset]), [
    ["信息,含逗号", 0], ['温度, "正常"', 105], ["光纤误码A1", 105]
  ]);
  assert.equal(context.identifyMember("SD/other/20260114.csv"), null);
  assert.equal(context.identifyMember("SD/loginfo/20260114.csv").group, "loginfo");
});

test("invalid times, date mismatches and truncated lines are reported without losing valid rows", async () => {
  const record = await context.loadLocalCsv([file("20260114.csv",
    "2026-01-13 22:01:00:1,5,1,日期错误\n24:16:55:6,5,1,时间错误\n00:01:00,5,1,正常\n00:02:00,5,1,截断", "loginfo")], "test", true);
  assert.equal(record.events.length, 1);
  assert.equal(record.events[0].name, "正常");
  assert.match(record.diagnostics[0], /3 行.*第 1 行/);
});
