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

function label(text, x, y, confidence = 98) {
  return { ...word(text, x - 14, y - 8, confidence), scores: Array.from(text, () => confidence / 100) };
}

test("native reads need a unique numeric token aligned with a reliable code on the same row", () => {
  const { nativeParameterValues } = loadReaders();
  const anchors = [label("FF-39", 174, 196), label("FF-40", 174, 234), label("FF-41", 174, 272)];
  anchors[6] = label("FF-45", 454, 200);
  const grid = { anchors, left: { x: 174, dy: 38 }, right: { x: 454, dy: 38 } };
  const lines = [label("−0.083", 246, 197), label("96", 398, 198),
    label("0.047", 243, 234, 89), label("150", 235, 253), label("0", 509, 200)];
  const read = extra => Object.fromEntries(nativeParameterValues([...lines, ...extra], grid, "FF"));
  assert.deepEqual(read([]), { "FF-39": "-0.083", "FF-45": "0" });
  assert.deepEqual(read([label("-", 215, 197)]), { "FF-45": "0" });
  assert.equal(nativeParameterValues(lines, grid, "F1").size, 0);
});

test("a lost point is the only permissible change to the original digit string", () => {
  const { missingDecimal } = loadReaders();
  assert.equal(missingDecimal("6000", "600.0"), true);
  assert.equal(missingDecimal("00200", "002.00"), true);
  for (const [a, b] of [["600.0", "6000"], ["60.00", "600.0"], ["6000", "600.00"],
    ["-6000", "600.0"], ["6000", "-600.0"], ["6000", "600."], ["6F00", "6F0.0"]]) {
    assert.equal(missingDecimal(a, b), false);
  }
});

test("supplemental votes need a strong majority and cannot contradict digits, signs or point position", () => {
  const { supportsDecimal } = loadReaders();
  const read = (text, confidence = 95) => ({ text, confidence });
  const pass = extras => supportsDecimal([read("600.0"), read("600.0"), ...extras], "600.0");
  assert.equal(pass([read("600.0"), read("6000"), read("6000"), null]), true);
  assert.equal(pass([read("600.0", 79)]), false);
  assert.equal(pass([read("600.0"), ...Array(3).fill(read("6000"))]), false);
  for (const text of ["60.00", "-600.0", "600.1", "600.00", "6F"]) {
    assert.equal(pass([read("600.0"), read(text)]), false);
  }
});

test("the raw and gray dot check can use a weak zero only with a unique code and a single value token", () => {
  const { nativeParameterValues } = loadReaders();
  const code = { ...label("F0-15", 580, 430, 72), scores: [.99, .72, .99, .99, .99] };
  const value = label("600.0", 695, 432);
  const read = (anchors, lines, verify = true) => nativeParameterValues(lines, {
    anchors, left: { x: 100, dy: 64 }, right: { x: 580, dy: 64 }
  }, "changed", verify).get("F0-15");
  assert.equal(read([code], [value], false), undefined);
  assert.equal(read([code], [value]), "600.0");
  assert.equal(read([{ ...code, scores: [.99, .99, .99, .99, .72] }], [value]), undefined);
  assert.equal(read([code, label("FO-15", 580, 494)], [value]), undefined);
  assert.equal(read([code], [value, label("-", 660, 432)]), undefined);
  assert.equal(read([code], [label("600.0", 695, 496)]), undefined);
});

test("verify the point on both grayscale masks, rejecting weak speckles and wrong positions", () => {
  const ctx = loadReaders();
  const width = 50, height = 20;
  const plane = { width, height, data: new Uint8ClampedArray(width * height * 4).fill(210) };
  let bitmap;
  const mask = {
    createImageData: () => ({ data: new Uint8ClampedArray(width * height * 4) }),
    putImageData: img => { bitmap = img.data; },
    getImageData(x, y, w, h) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let j = 0; j < h; j++) {
        const start = ((j + y) * width + x) * 4;
        data.set(bitmap.subarray(start, start + w * 4), j * w * 4);
      }
      return { data };
    }
  };
  ctx.document = { createElement: () => ({ getContext: () => mask }) };
  const block = (x, y, w, h, level) => {
    for (let j = y; j < y + h; j++) plane.data.fill(level, (j * width + x) * 4, (j * width + x + w) * 4);
  };
  for (const x of [2, 12, 22, 38]) block(x, 2, 7, 16, 110);
  const check = value => ctx.visibleDecimal(plane, { x: 0, y: 0, width, height }, value);
  assert.equal(check("600.0"), false);
  block(32, 15, 3, 3, 168);
  assert.equal(check("600.0"), false);
  block(32, 15, 3, 3, 110);
  assert.equal(check("600.0"), true);
  assert.equal(check("60.00"), false);
});

test("only a verified decimal on a unique matching code can supersede a missing dot", () => {
  const { selectParameterPage } = loadReaders();
  const first = { code: "F0-15", value: "6000", unit: "", slot: 3 };
  const corrected = { code: "F0-15", value: "600.0", unit: "Hz", slot: 10 };
  const next = { code: "F0-17", value: "8.0", unit: "", slot: 11 };
  const pick = (code, value, prior = first, rest = [next]) =>
    selectParameterPage([prior], [corrected, ...rest], { verifiedDecimals: new Map([[code, value]]) })[0].value;
  assert.equal(pick("F0-15", "600.0"), "600.0");
  assert.equal(pick("F0-17", "600.0"), "");
  assert.equal(pick("F0-15", "60.00"), "");
  assert.equal(pick("F0-15", "600.0", first, [next, corrected]), "");
  assert.equal(pick("F0-15", "600.0", { ...first, unit: "V" }), "");
  for (const value of ["-6000", "60.00", "6001"]) assert.equal(pick("F0-15", "600.0", { ...first, value }), "");
});

test("a missing grayscale pass supplies no decimal evidence and cancellation is propagated", async () => {
  const ctx = loadReaders();
  const job = new AbortController();
  const verify = () => ctx.checkDecimalCrop({}, job.signal, "changed", new Map([["F0-15", "600.0"]]));
  ctx.readPhotoWithOcr = async () => { throw Error("offline worker unavailable"); };
  assert.equal((await verify()).size, 0);
  job.abort();
  await assert.rejects(verify(), { name: "AbortError" });
});

test("a disputed number needs an exact reference and two corroborating supplemental reads", () => {
  const { confirmedParameterValue: decide } = loadReaders();
  assert.equal(decide("0.083", "-0.083", "-0.083", 2), "-0.083");
  assert.equal(decide("52.0", "420", "52.0", 2), "52.0");
  assert.equal(decide("52.0", "420", "52.0", 1), "");
  assert.equal(decide("52.0", "420", undefined, 3), "");
  assert.equal(decide("52.0", "420", "52.00", 3), "");
  assert.equal(decide("3F", "3E", "3F", 2), "");
  assert.equal(decide("", "0", "0"), "0");
});

test("neither a supported reading nor a majority may erase a sign or shift a decimal", () => {
  const { confirmedParameterValue: decide } = loadReaders();
  assert.equal(decide("0.083", "-0.083", "0.083", 3), "");
  assert.equal(decide("0.083", "0.083", "-0.083", 3), "");
  assert.equal(decide("-5", "+5", "-5", 2), "");
  assert.equal(decide("1000", "100.0", "1000", 2), "");
  assert.equal(decide("5.20", "52.0", "5.20", 3), "");
  assert.equal(decide("0.000", "0.000", "0.000"), "0.000");
});

test("cross-checking follows the same code and slot, never a neighboring value", () => {
  const { reconcileParameterRows: merge } = loadReaders();
  const row = (slot, code, value) => ({ slot, code, value, unit: "", candidates: [], support: 2 });
  const primary = [row(2, "FF-17", "52.0")];
  const secondary = [row(2, "FF-17", "420")];
  assert.equal(merge(primary, secondary, "FF", new Map([["FF-17", "52.0"]]))[0].value, "52.0");
  assert.equal(merge(primary, secondary, "FF", new Map([["FF-20", "52.0"]]))[0].value, "");
  assert.equal(merge(primary, [row(2, "FF-20", "52.0")], "FF", new Map([["FF-17", "52.0"]])).length, 0);
});

test("a unit needs agreement from two masks and a candidate or an unambiguous confirmed peer", () => {
  const ctx = loadReaders();
  ctx.chooseFactoryGlyph = (_, [s]) => s.text;
  ctx.factoryShapeDistance = (a, b) => a.kind === b.kind ? 0.18 : 0.7;
  const pct = { text: "%", kind: 1 }, deg = { text: "°C", kind: 2 };
  const peer = { unit: "°C", shapes: [deg, deg] };
  const pick = ctx.confirmUnitShape;
  assert.equal(pick([pct, pct], "%", []), "%");
  assert.equal(pick([deg, deg], "", [peer]), "°C");
  assert.equal(pick([pct, pct], "", [peer]), "");
  assert.equal(pick([pct, deg], "%", []), "");
  assert.equal(pick([deg, deg], "%", [peer]), "");
  assert.equal(pick([deg, deg], "", [peer, { ...peer, unit: "Ω" }]), "");
  assert.equal(pick([null, null], "%", [peer]), "");
  assert.equal(pick([], "", []), "");
});

test("a grayscale detection failure retains the old path, and cancellation stops before fallback", async () => {
  const ctx = loadReaders();
  const image = { naturalWidth: 880, naturalHeight: 670 };
  const full = Array.from({ length: 12 }, (_, i) => ({ code: "FF-" + (i + 10), value: "0" }));
  let calls = 0;
  ctx.prepareSoftwareVersionPhoto = () => ({});
  ctx.readPhotoWithOcr = async () => { throw Error("no primary"); };
  ctx.readParameterTable = async () => { calls++; return full; };
  assert.equal((await ctx.readHmiParameterPhoto(image, new AbortController().signal, "FF")).length, 12);
  const cancel = new AbortController();
  cancel.abort();
  await assert.rejects(ctx.readHmiParameterPhoto(image, cancel.signal, "FF"), { name: "AbortError" });
  assert.equal(calls, 1);
});

const headings = [label("功能码", 88, 127.5), label("设定值", 210, 126.5),
  label("功能码", 578.5, 122.5), label("设定值", 700.5, 120)];
const pair = [label("F1-36", 83, 180.5), label("F1-37", 80.5, 246.5)];

test("short last page uses the two visible codes and both headers without assuming six visible rows", () => {
  const ctx = loadReaders();
  const lines = [...headings, ...pair, label("5.0", 192.5, 179.5), label("%", 479, 176)].reverse();
  assert.equal(ctx.locateParameterGrid(lines), null);
  const grid = ctx.locateSparseParameterGrid(lines, "F1");
  assert.equal(grid.left.dy, 66);
  assert.equal(grid.left.dx, -2.5);
  assert.equal(grid.right.x, 573.5);
  assert.equal(grid.right.y, 175.5);
  assert.deepEqual(Array.from(grid.anchors, line => line.text), ["F1-36", "F1-37"]);
  const corrected = ctx.parseDetectedParameterRows([
    label("F1-36", 98, 117), label("5.0", 275, 117), label("%", 680, 117),
    label("F1-37", 98, 216), label("0", 258, 216)
  ], { height: 800 }, "F1", grid);
  const rows = ctx.selectParameterPage([], corrected, grid);
  assert.deepEqual(Array.from(rows, row => [row.code, row.value, row.unit]), [["F1-36", "5.0", "%"], ["F1-37", "0", ""]]);
  assert.equal(ctx.describeParameterPhoto(rows), "功能码 2 · 设定值 2 · 单位 1 · 待核对 0 行");
});

test("single-panel crops keep skipped rows, mixed codes and right-column positions", () => {
  const { locateSparseParameterGrid: locate } = loadReaders();
  const single = locate([...headings.slice(0, 2), label("FF-59", 83, 180.5), label("FF-61", 78, 312.5)], "FF");
  assert.equal(single.left.dy, 66);
  assert.equal(single.anchors[1], undefined);
  assert.equal(single.anchors[2].text, "FF-61");
  const right = locate([...headings, label("A0-05", 573, 175), label("FD-00", 571, 241)], "changed");
  assert.equal(right.anchors[0], undefined);
  assert.equal(right.anchors[6].text, "A0-05");
  assert.equal(right.anchors[7].text, "FD-00");
  assert.equal(right.right.dy, 66);
});

test("sparse fitting rejects uncertain codes, missing headings, wrong groups and inconsistent geometry", () => {
  const { locateSparseParameterGrid: locate } = loadReaders();
  assert.equal(locate([...headings, ...pair], "FF"), null);
  assert.equal(locate([...headings, pair[0]], "F1"), null);
  assert.equal(locate([...headings, pair[0], { ...pair[1], confidence: 79 }], "F1"), null);
  assert.equal(locate([...headings, pair[0], { ...pair[1], text: "F1-36" }], "F1"), null);
  assert.equal(locate(pair, "F1"), null);
  assert.equal(locate([headings[0], headings[2], ...pair], "F1"), null);
  assert.equal(locate([...headings, pair[0], label("F1-37", 85, 207)], "F1"), null);
  assert.equal(locate([...headings, pair[0], label("F1-37", 220, 245)], "F1"), null);
  assert.equal(locate([...headings, pair[0], label("F1-37", 570, 175)], "F1"), null);
});

test("a six-plus-two last page can use the longer column while a dense page keeps the original fit", () => {
  const ctx = loadReaders();
  const left = Array.from({ length: 6 }, (_, i) => label("FF-" + (20 + i), 83 - i, 180.5 + 66 * i));
  const right = Array.from({ length: 3 }, (_, i) => label("FF-" + (26 + i), 573.5 - i, 175.5 + 66 * i));
  const page = [...headings, ...left, ...right.slice(0, 2)];
  assert.equal(ctx.locateParameterGrid(page), null);
  assert.equal(ctx.locateSparseParameterGrid(page, "FF").anchors[7].text, "FF-27");
  const dense = [...page, right[2]];
  assert.equal(ctx.locateParameterGrid(dense).right.dy, 66);
  assert.equal(ctx.locateSparseParameterGrid(dense, "FF"), null);
});

test("a projected column cannot introduce extra rows, erase a known code or silently resolve a disagreement", () => {
  const ctx = loadReaders();
  const grid = ctx.locateSparseParameterGrid([...headings, ...pair], "F1");
  const row = (slot, code, value) => ({ slot, code, value, unit: "", candidates: [] });
  const reads = [row(0, "F1-36", "5.0"), row(1, "F1-37", "0"), row(2, "F1-38", "1"), row(6, "F1-42", "8")];
  const select = (first, corrected = reads) => ctx.selectParameterPage(first, corrected, grid);
  assert.equal(select([]).length, 2);
  assert.equal(select([], [row(1, "F1-36", "2")]).length, 0);
  const first = [row(0, "F1-35", "1")];
  assert.equal(select(first), first);
  assert.equal(select([row(3, "F1-36", "50")])[0].value, "");
  assert.equal(select([row(3, "F1-36", "5.0")])[1].value, "0");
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
  assert.equal(describeParameterPhoto(partial), "功能码 1 · 设定值 2 · 单位 1 · 待核对 1 行");
});

test("photo review counts each affected row once, including unclear units and duplicate codes", () => {
  const { describeParameterPhoto } = loadReaders();
  const rows = [
    { code: "FF-03", value: "0", unit: "" },
    { code: "FF-04", value: "", unit: "", unitNeedsReview: true },
    { code: "FF-05", value: "100.0", unit: "", unitNeedsReview: true },
    { code: "FF-06", value: "", unit: "%" }
  ];
  assert.equal(describeParameterPhoto(rows), "功能码 4 · 设定值 2 · 单位 1 · 待核对 3 行");
  assert.equal(describeParameterPhoto([rows[0], rows[0]]), "功能码 2 · 设定值 2 · 单位 0 · 待核对 1 行");
  assert.equal(describeParameterPhoto([]), "未识别到功能码 · 可重试");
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
