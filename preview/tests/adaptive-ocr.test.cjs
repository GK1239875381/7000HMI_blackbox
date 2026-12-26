const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

function readers() {
  const context = vm.createContext({});
  for (const name of ["local-ocr.js", "software-versions.js", "hmi-parameters.js"]) {
    vm.runInContext(readFileSync(path.join(__dirname, "..", name), "utf8"), context);
  }
  return context;
}

function token(text, cx, cy, width = 50, height = 15, confidence = 98) {
  return { text, x: cx - width / 2, y: cy - height / 2, width, height, confidence,
    scores: Array.from(text, () => confidence / 100) };
}

test("deskew uses the code axes, retaining original anchors across angles and scales", () => {
  const { parameterGeometry } = readers();
  for (const deg of [-10, -5, -2, 0, 2, 4, 5, 10]) for (const size of [0.5, 1, 1.5]) {
    const a = deg * Math.PI / 180;
    const lines = Array.from({ length: 12 }, (_, i) => {
      const x = 80 + (i >= 6 ? 480 : 0), y = 140 + 66 * (i % 6);
      return token("FF-" + (10 + i), (x * Math.cos(a) - y * Math.sin(a)) * size,
        (x * Math.sin(a) + y * Math.cos(a)) * size, size * 50, size * 15);
    });
    const layout = parameterGeometry(lines.slice().reverse(), "FF");
    assert(Math.abs(layout.angle - a) < 0.00001);
    assert.equal(layout.font, 15 * size);
    for (let i = 0; i < 12; i++) assert.equal(layout.fitted.anchors[i], lines[i]);
  }
});

test("a rotated six-plus-four page cannot push the right-hand units down one row", () => {
  const ctx = readers();
  const lines = Array.from({ length: 10 }, (_, i) => {
    const x = i < 6 ? 100 : 380, y = 100 + 38 * (i % 6), a = 5 * Math.PI / 180;
    return token("FF-" + (39 + i), x * Math.cos(a) - y * Math.sin(a),
      x * Math.sin(a) + y * Math.cos(a), 31, 10);
  });
  const { fitted } = ctx.parameterGeometry(lines, "FF");
  assert.equal(fitted.anchors[6], lines[6]);
  assert.equal(fitted.anchors[9], lines[9]);
  assert.equal(fitted.anchors[10], undefined);
});

test("short pages use a long pair of reliable headings for the horizontal direction", () => {
  const { parameterGeometry } = readers();
  const codes = [token("F1-36", 98, 241, 64, 29), token("F1-37", 102, 307, 64, 29)];
  const left = token("功能码", 98, 190, 68, 31);
  const right = token("功能码", 588, 140, 69, 33);
  const read = label => parameterGeometry([...codes, left, label], "F1").angle;
  assert.equal(read(right), Math.atan2(-50, 490));
  assert.equal(read({ ...right, confidence: 50 }), Math.atan2(-4, 66));
  assert.equal(read({ ...right, y: 280 }), Math.atan2(-4, 66));
});

test("cropped, single and nonconsecutive rows need no headings or inferred identifiers", () => {
  const ctx = readers();
  const lines = [token("FO-10", 48, 24), token("60.00", 165, 24), token("Hz", 440, 25, 23),
    token("F0-15", 48, 154), token("600.0", 165, 154)];
  const { strips } = ctx.parameterGeometry(lines, "changed");
  assert.deepEqual(Array.from(strips, r => r.code), ["F0-10", "F0-15"]);
  assert.equal(strips[0].unit.text, "Hz");
  assert.equal(strips[1].setting.text, "600.0");
  assert.equal(ctx.parameterGeometry(lines.slice(3), "changed").strips.length, 1);
  assert.equal(ctx.parameterGeometry(lines, "FF"), null);
  assert.equal(ctx.parameterGeometry([lines[1], lines[2]], "changed"), null);
  assert.equal(ctx.parameterGeometry([], "changed"), null);
});

test("a detached mark, border cut or second token prevents a confident-looking partial value", () => {
  const ctx = readers();
  const id = token("F9-93", 48, 24), val = token("14.0", 165, 24, 34);
  const layout = ctx.parameterGeometry([id, val, token("-", 141, 24, 6)], "changed");
  assert.equal(layout.strips[0].fragmented, true);
  assert.equal(ctx.parameterGeometry([id, val], "changed", { width: 182, height: 52 }).strips[0].fragmented, true);
  assert.equal(ctx.parameterGeometry([token("F9-93", 25, 24), val], "changed", { width: 260, height: 50 }), null);
});

function checkRow({ raw = "8.0", direct = raw, extra = raw, detail = "", overrides = {},
  primaryUnit = "", extraUnit = "", otherCode, duplicate = false } = {}) {
  const ctx = readers();
  const line = token("FO-17", 48, 24);
  const strip = { line, code: "F0-17", setting: token(raw, 165, 24), detail, ...overrides };
  const row = { code: strip.code, slot: 0, candidates: [] };
  const grid = { anchors: [line], direct: [{ ...row, value: direct, unit: primaryUnit }],
    extra: [{ ...row, code: otherCode || row.code, value: extra, unit: extraUnit }] };
  return ctx.auditVisibleParameters({ strips: duplicate ? [strip, strip] : [strip] }, grid, [row], "changed")[0];
}

test("displayed dot and sign survive lost marks, while mismatched digits or shifted points stay empty", () => {
  assert.equal(checkRow({ raw: "8.0", extra: "80", detail: "8.0" }).value, "8.0");
  assert.equal(checkRow({ raw: "-0.083", extra: "0083", detail: "-0.083" }).value, "-0.083");
  for (const extra of ["80", "-8.0", "8.1", "0.80", "8.00"]) assert.equal(checkRow({ extra }).value, "");
  assert.equal(checkRow({ raw: "8.0", direct: "80", extra: "80", detail: "80" }).value, "");
  assert.equal(checkRow({ raw: "-0.083", direct: "0.083", extra: "0.083" }).value, "");
  assert.equal(checkRow({ overrides: { fragmented: true } }).value, "");
});

test("weak units require independent corroboration and conflicting labels are not voted away", () => {
  const unit = token("Hz", 440, 24);
  const valid = checkRow({ primaryUnit: "Hz", overrides: { unit } });
  assert.equal(valid.unit, "Hz");
  const conflict = checkRow({ primaryUnit: "Hz", extraUnit: "s", overrides: { unit } });
  assert.equal(conflict.unit, "");
  assert.equal(conflict.unitNeedsReview, true);
  assert.equal(checkRow({ overrides: { unitShape: "%" } }).unit, "");
  assert.equal(checkRow({ primaryUnit: "Hz", overrides: { unit, clippedUnit: true } }).unit, "");
});

test("ambiguous or duplicate identifiers cannot receive a neighboring reading", () => {
  assert.equal(checkRow({ otherCode: "F0-12" }), undefined);
  assert.equal(checkRow({ duplicate: true }), undefined);
});

test("a missing identifier never receives a number or unit in the final table", async () => {
  const ctx = readers();
  ctx.prepareSoftwareVersionPhoto = () => ({});
  ctx.hmiPhotoCanvas = () => { throw new Error("unavailable"); };
  ctx.readParameterTable = async () => [{ code: "F0-12", value: "60.00", unit: "Hz" },
    { code: null, value: "6000", unit: "Hz" }];
  const result = await ctx.readHmiParameterPhoto({ naturalWidth: 1200, naturalHeight: 750 },
    new AbortController().signal, "changed");
  assert.equal(result[0].value, "60.00");
  assert.equal(result[1].value, "");
  assert.equal(result[1].unit, "");
});

test("full-page checking rejects conflicting units and preserves a manual decision on sign disagreement", async () => {
  const ctx = readers();
  ctx.readParameterDetails = async (_, layout) => { for (const s of layout.strips) s.detail = "0.083"; };
  const line = token("FF-39", 50, 50);
  const strip = { line, code: line.text, setting: token("0.083", 165, 50), unit: token("%", 440, 50) };
  const row = { code: line.text, slot: 0, value: "-0.083", unit: "V" };
  await ctx.checkFullParameterReadings({ layout: { strips: [strip] } },
    { anchors: [line], direct: [{ ...row, value: "0.083" }] }, [row], new AbortController().signal, "FF");
  assert.equal(row.value, "");
  assert.equal(row.unit, "");
  assert.equal(row.unitNeedsReview, true);
});
