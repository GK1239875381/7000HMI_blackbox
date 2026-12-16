const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const context = vm.createContext({});
for (const script of ["nameplate-ocr.js", "local-ocr.js"]) {
  vm.runInContext(readFileSync(path.join(__dirname, "..", script), "utf8"), context);
}

function detection(text, x, y) {
  const width = text.length * 10;
  return { text, scores: Array(text.length).fill(0.98), box: [
    [x, y], [x + width, y], [x + width, y + 20], [x, y + 20]
  ] };
}

test("detached labels and values are paired in reading order, including reversed columns", () => {
  const fields = context.parsePlateDetections([
    detection("3PH 6.6kV", 480, 74), detection("HD93S-J063/1600-DN", 130, 40),
    detection("输出电压：", 10, 71), detection("INOVANCEHD9X系列高压变频器", 10, 10),
    detection("输入电压：", 380, 70), detection("产品型号：", 10, 41),
    detection("3PH 0～6.6kV", 105, 71), detection("适配电机：1200kW", 380, 145),
    detection("出厂编号：", 10, 110), detection("0012ABCD3456", 140, 108)
  ]);
  assert.equal(fields.model, "HD93S-J063/1600-DN");
  assert.equal(fields.brand, "INOVANCE");
  assert.equal(fields.name, "HD9X系列高压变频器");
  assert.equal(fields.inputVoltage, "3PH 6.6 kV");
  assert.equal(fields.outputVoltage, "3PH 0～6.6 kV");
  assert.equal(fields.serial, "0012ABCD3456");
  assert.equal(fields.power, "1200 kW");
  assert.equal(fields.motorPower, true);
});

test("one uncertain identifier character prevents a confident block from filling that ID", () => {
  const sn = detection("出厂编号：0012ABCD3456", 10, 60);
  const model = detection("产品型号：HD93S-G063/1600-DN", 10, 90);
  sn.scores[8] = 0.4;
  model.scores[12] = 0.6;
  const fields = context.parsePlateDetections([detection("HD9X系列高压变频器", 10, 20), sn, model]);
  assert.equal(fields.serial, undefined);
  assert.equal(fields.model, undefined);
});

test("a missing input reading leaves the output attached to its own label", () => {
  const fields = context.parseNameplateText({
    text: "HD9X系列高压变频器\n输入电压： 输出电压：3PH 0~10kV\n输入频率： 输出频率：0一50Hz"
  });
  assert.equal(fields.inputVoltage, undefined);
  assert.equal(fields.inputFrequency, undefined);
  assert.equal(fields.outputVoltage, "3PH 0～10 kV");
  assert.equal(fields.outputFrequency, "0～50 Hz");
});

test("a borderline model needs a matching second reading for the same field", () => {
  const model = "HD93S-J063/1600-DN";
  const box = detection(model, 25, 55);
  box.scores[1] = 0.72;
  const ids = new Map();
  const first = context.parsePlateDetections([detection("HD9X系列高压变频器", 25, 20), box], ids);
  assert.equal(first.model, undefined);
  assert.equal(context.parseNameplateText({ text: model, referenceIds: ids }).model, model);
  assert.equal(context.parseNameplateText({ text: model.replace("063", "083"), referenceIds: ids }).model, undefined);
});
