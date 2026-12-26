const assert = require("node:assert/strict");
const {test} = require("node:test");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");
const read = name => readFileSync(__dirname+"/../"+name,"utf8");
const page=read("7000HmiBlackBox.html.in");
const ctx=vm.createContext({TextDecoder});
vm.runInContext(read("bbox.js")+"\n"+read("log-info.js")+"\n"+page.slice(page.indexOf("// ZIP and HMI CSV readers."),page.indexOf("// Presentation and interaction.")),ctx);
const box=vm.runInContext("Bbox",ctx);
const config=Array.from({length:40},(_,i)=>65535-i);
const fault=[2,4,1322,2,83,0,4,...Array(19).fill(65027)];
const lines=[config,fault,...Array.from({length:20},(_,i)=>["20260101 00:00:00:9",0,32767,32768,65535,...Array(396).fill(i)])];
const raw=lines.map(row=>"\uFEFF"+row.join(",")+",").join("\r\n");
const file=(name,body=raw,webkitRelativePath="")=>({name,webkitRelativePath,arrayBuffer:()=>new TextEncoder().encode(body).buffer});
test("bbox keeps both unsigned headers, handles each BOM and converts all channels",async()=>{
  const record=await ctx.loadLocalCsv([file("现场.csv")],"现场",false);
  const b=record.boxes[0];
  assert.deepEqual([...b.config],config);
  assert.deepEqual([...b.fault],fault);
  assert.equal(b.waves.length,20);
  b.waves.forEach((w,i)=>{
    assert.equal(w.length,400);
    assert.deepEqual([...w.slice(0,4)],[0,32767,-32768,-1]);
    assert.equal(w[399],i);
  });
  assert.match(box.csv(b),/编码器速度,20260101 00:00:00:9,0,32767,-32768,-1,19/);
});
test("waveforms open newest first by device filename, including variable-width milliseconds",async()=>{
  const names = [
    "20261224 15_12_21_584.csv", "20261224 10_56_56_988.csv", "20261224 13_42_40_824.csv",
    "20261225 15_43_49_423.csv", "20261225 15_43_49_9.csv", "20261225 15_43_49_68.CSV"
  ];
  const record = await ctx.loadLocalCsv(names.map(name => file(name)), "现场", false);
  assert.deepEqual(Array.from(record.boxes, b => b.name), [3,5,4,0,2,1].map(i => names[i]));
});
test("waveforms fall back to the date directory and keep ties and undated files in import order",async()=>{
  const paths = [
    "SD/bboxinfo/z.csv", "SD/bboxinfo/20261224/renamed.csv", "SD/bboxinfo/20261223 23_59_59_999.csv",
    "SD/bboxinfo/20260230 00_00_00_000.csv", "SD\\bboxinfo\\a\\20261224 00_00_00_0.csv",
    "SD/bboxinfo/b/20261224 00_00_00_000.csv", "SD/bboxinfo/a.csv"
  ];
  const files = paths.map(path => file(path.split(/[\\/]/).pop(),raw,path));
  const record = await ctx.loadLocalCsv(files, "SD", true);
  assert.deepEqual(Array.from(record.boxes, b => b.name), [4,5,1,2,0,3,6].map(i => paths[i]));
});
test("bbox isolates damaged records and preserves valid siblings",async()=>{
  const files=[file("a.csv",raw,"SD/bboxinfo/day/a.csv"),file("b.csv",raw.replace(",32767,",",,"),"SD/bboxinfo/day/b.csv")];
  const record=await ctx.loadLocalCsv(files,"SD",true);
  assert.equal(record.boxes.length,1);
  assert.match(record.diagnostics[0],/b.csv.*第 3 行/);
  assert.throws(()=>box.parse(raw.replace(",32767,",",65536,")),/65535/);
  assert.throws(()=>box.parse(raw.replace(",32767,",",")),/400/);
  assert.throws(()=>box.parse(raw.split("\r\n").slice(1).join("\n")),/40/);
});
test("bbox and device logs coexist without assigning waveform time to events",async()=>{
  const record=await ctx.loadLocalCsv([file("20260101 00_00_00_001.csv"),file("20260101.csv","2026-01-01 00:36:21:36,5,3,运行状态: 停机\n")],"SD",false);
  assert.equal(record.boxes.length,1);
  assert.equal(record.events.length,1);
  assert.equal(record.events[0].kind,"log");
});
test("mixed imports keep incomplete warnings tied to individual waveform files", async () => {
  const partial = n => raw.split("\r\n").slice(0, n+2).join("\n");
  const result = await ctx.loadLocalCsv([
    file("a.csv",partial(9)), file("b.csv"), file("c.csv",partial(3)), file("d.csv",partial(0))
  ],"mixed",false);
  const records = new Map(result.boxes.map(b => [b.name,b]));
  assert.equal(records.size,3);
  assert.match(records.get("a.csv").warning,/9\/20/);
  assert.equal(records.get("b.csv").warning,"");
  assert.match(records.get("c.csv").warning,/3\/20/);
  assert.equal(result.diagnostics.length,3);
  assert.ok(result.diagnostics.some(text => text.includes("d.csv")));
});
test("partial waveform files warn without inventing missing channels", async () => {
  for (const size of [1,6,14,19]) {
    const text = raw.split("\r\n").slice(0,2+size).join("\n");
    const result = await ctx.loadLocalCsv([file("partial.csv",text)],"partial",false);
    const b = result.boxes[0];
    assert.equal(b.waves.length,size);
    assert.ok(result.diagnostics[0].includes(size+"/20"));
    assert.ok(box.csv(b).includes(b.warning));
    assert.equal(box.csv(b).includes("慢环"),size>6);
    assert.equal(b.waves.at(-1)[399],size-1);
  }
  assert.throws(()=>box.parse(raw.split("\r\n").slice(0,2).join("\n")),/22/);
  assert.throws(()=>box.parse(raw+"\n"+lines[2].join(",")),/22/);
});
