const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

function loadReaders() {
  const context = vm.createContext({});
  for (const script of ["local-ocr.js", "software-versions.js", "hmi-parameters.js"]) {
    vm.runInContext(readFileSync(path.join(__dirname, "..", script), "utf8"), context);
  }
  return context;
}

function word(text, x, y, confidence = 98) {
  return { text, x, y, width: 28, height: 16, confidence };
}

test("software reads inline and separate versions, preserving groups and leading zeros", () => {
  const { parseSoftwareVersionWords } = loadReaders();
  const result = parseSoftwareVersionWords([
    word("00.001-09.2.01", 200, 50), word("FPGA", 30, 50),
    word("设备版本：00.001", 30, 10), word("00.000", 200, 100)
  ], 1000);
  assert.equal(result.group, "main");
  assert.equal(result.reads.get("device").text, "00.001");
  assert.equal(result.reads.get("fpga").text, "00.001-09.2.01");
  const options = parseSoftwareVersionWords([word("PLC0.00", 30, 10), word("ARM0.50", 30, 50)], 1000);
  assert.equal(options.group, "options");
  assert.equal(options.reads.get("arm407").text, "0.50");
  assert.equal(parseSoftwareVersionWords([word("ARM0.50", 30, 10)], 1000).group, null);
  const unmatched = parseSoftwareVersionWords([word("DSP", 50, 60), word("00.1", 200, 85)], 1000);
  assert.equal(unmatched.reads.size, 0);
});

test("software readers require agreement for borderline versions and preserve a missing field", async () => {
  const ctx = loadReaders();
  ctx.prepareSoftwareVersionPhoto = () => ({});
  ctx.detectPhotoText = async () => ({
    pixels: { width: 1000 },
    lines: [word("设备版本00.001", 30, 10, 72), word("DSP13.0.82", 30, 50, 71), word("HMI51.4.21", 30, 90)]
  });
  ctx.readSupplementalVersions = async () => ({ group: "main", values: new Map([["device", "00.001"], ["dsp", "13.0.92"]]) });
  const result = await ctx.readSoftwareVersionPhoto({}, new AbortController().signal);
  assert.deepEqual(Object.fromEntries(result.values), { hmi: "51.4.21", device: "00.001" });
});

test("table codes, values and units stay in their physical slots; a faint minus cannot disappear", () => {
  const ctx = loadReaders();
  const pixels = { width: 2000, height: 1000 };
  const lines = [word("FF-09", 950, 140), word("100.0", 1210, 140), word("%", 1650, 140),
    word("FF-03", 50, 140), word("−", 280, 140, 27), word("0.156", 311, 140),
    word("FF-04", 50, 263), word("-0.156", 280, 263), word("kΩ", 785, 263)];
  const rows = ctx.parseDetectedParameterRows(lines.reverse(), pixels, "FF");
  assert.deepEqual(Array.from(rows, r => [r.slot, r.code, r.value, r.unit]), [
    [0, "FF-03", "", ""], [1, "FF-04", "-0.156", "kΩ"], [6, "FF-09", "100.0", "%"]
  ]);
  assert.equal(ctx.validParameterSetting("3F", "changed"), true);
  assert.equal(ctx.validParameterSetting("3F", "FF"), false);
});

test("unit corroboration requires both threshold images to agree with the detected symbol", () => {
  const ctx = loadReaders();
  ctx.chooseFactoryGlyph = (_labels, shapes) => shapes.length === 1 ? shapes[0] : "";
  const words = (...shapes) => shapes.map(shape => ({ text: "", confidence: 0, shape }));
  assert.equal(ctx.selectFactoryUnit(words("%", "%"), "FF", "%"), "%");
  assert.equal(ctx.selectFactoryUnit(words("%", "s"), "FF", "%"), "");
  assert.equal(ctx.selectFactoryUnit(words("%", null), "FF", "%"), "");
  assert.equal(ctx.selectFactoryUnit(words("%", "%"), "FF", ""), "");
});

test("perspective fitting uses each column's pitch and keeps gaps for obscured codes", () => {
  const { locateParameterGrid } = loadReaders();
  const lines = [];
  for (let row = 0; row < 6; row++) {
    if (row !== 1) lines.push(word("F1-0" + row, 80 - 3 * row, 300 + 84 * row));
    lines.push(word("F1-" + String(6 + row).padStart(2, "0"), 680 - 2 * row, 315 + 77 * row));
    lines.push(word("100.0", 220, 300 + 84 * row));
  }
  const grid = locateParameterGrid(lines.reverse());
  assert.equal(Math.round(grid.left.dy), 84);
  assert.equal(Math.round(grid.right.dy), 77);
  assert.equal(grid.anchors[1], undefined);
  assert.equal(grid.anchors[2].text, "F1-02");
  assert.equal(grid.anchors[11].text, "F1-11");
  assert.equal(locateParameterGrid(lines.filter(line => line.x < 500)), null);
  assert.equal(locateParameterGrid([...lines, word("F1-22", 80, 305)]), null);
});

test("only a matching raw code can confirm a weak letter or separator on the rectified page", () => {
  const { parseDetectedParameterRows } = loadReaders();
  const label = { ...word("FO:02", 80, 108, 45), scores: [0.99, 0.45, 0.51, 0.99, 0.99] };
  const parse = anchor => parseDetectedParameterRows(
    [label, word("3", 240, 108)], { height: 800 }, "changed", { anchors: [anchor] })[0];
  assert.equal(parse(label).code, "F0-02");
  assert.equal(parse({ ...label, text: "FO:03" }).code, null);
  assert.equal(parse({ ...label, scores: [0.99, 0.45, 0.51, 0.99, 0.48] }).code, null);
  assert.equal(parse(undefined).code, null);
});

test("an incomplete crop cannot move a reading to a different code when the grid changes", () => {
  const { selectParameterPage, describeParameterPhoto } = loadReaders();
  const first = [{ code: "F1-03", slot: 4, value: "383.0", unit: "A" }];
  const corrected = [
    { code: "F1-03", slot: 3, value: "383.0", unit: "" },
    { code: "F1-04", slot: 4, value: "42.50", unit: "Hz" }
  ];
  const rows = selectParameterPage(first, corrected);
  assert.equal(rows[0].unit, "A");
  assert.equal(rows[1].value, "42.50");
  assert.equal(selectParameterPage(corrected, first), corrected);
  assert.equal(selectParameterPage([{ ...first[0], value: "3830" }], corrected)[0].value, "");
  const partial = [{ code: null, value: "62", unit: "" }, { code: "F8-96", value: "0.00", unit: "Hz" }];
  assert.equal(describeParameterPhoto(partial), "功能码 1 · 设定值 2 · 单位 1 · 待核对");
});

test("disagreeing parameter codes or values cannot transfer readings between identifiers", () => {
  const { reconcileParameterRows } = loadReaders();
  const row = (slot, code, value, candidates = []) => ({ slot, code, value, candidates, unit: "" });
  const results = reconcileParameterRows(
    [row(0, "F9-30", "110.0"), row(1, null, "3F", ["F9-72", "F9-12"]), row(2, "F9-93", "14.0"),
      row(3, null, "5559", ["F0-00"]), row(4, "A0-05", "30.00")],
    [row(0, "F9-31", "110.0"), row(1, null, "3F", ["F9-72"]), row(2, "F9-93", "140"),
      row(3, "FD-00", "5569"), row(4, null, "31.00", ["A0-06"])], "changed");
  assert.deepEqual(Array.from(results, r => [r.code, r.value]), [
    [null, ""], ["F9-72", "3F"], ["F9-93", ""], ["FD-00", "5569"], ["A0-05", "30.00"]
  ]);
});

test("the common engine supplements missing reads and keeps primary evidence if the retry fails", async () => {
  const ctx = loadReaders();
  const signal = new AbortController().signal;
  ctx.detectPhotoText = async () => ({ lines: ["primary"], pixels: {} });
  const options = { parse: lines => lines[0], needsReview: () => false, supplement: () => assert.fail("unnecessary retry") };
  assert.equal(await ctx.readPhotoWithOcr({}, signal, options), "primary");
  const offline = async () => { throw new Error("engine unavailable"); };
  assert.equal(await ctx.readPhotoWithOcr({}, signal, { ...options, needsReview: () => true, supplement: offline }), "primary");
  ctx.detectPhotoText = offline;
  assert.equal(await ctx.readPhotoWithOcr({}, signal, { ...options, supplement: first => first ?? "fallback" }), "fallback");
  await assert.rejects(ctx.readPhotoWithOcr({}, signal, { ...options, supplement: offline }), /engine unavailable/);
});

test("a cancelled queued photo produces no reads and the next photo runs normally", async () => {
  const ctx = loadReaders();
  const started = [];
  let release, markStarted;
  const ready = new Promise(resolve => { markStarted = resolve; });
  ctx.detectPhotoText = async (source, signal) => {
    signal.throwIfAborted();
    started.push(source);
    if (source === "first") { markStarted(); await new Promise(resolve => { release = resolve; }); }
    return { lines: [source], pixels: {} };
  };
  const live = new AbortController();
  const removed = new AbortController();
  const options = { parse: ([value]) => value };
  const first = ctx.readPhotoWithOcr("first", live.signal, options);
  await ready;
  const obsolete = ctx.readPhotoWithOcr("removed", removed.signal, options);
  const last = ctx.readPhotoWithOcr("last", live.signal, options);
  removed.abort();
  release();
  await assert.rejects(obsolete, { name: "AbortError" });
  assert.equal(await first, "first");
  assert.equal(await last, "last");
  assert.deepEqual(started, ["first", "last"]);
});
