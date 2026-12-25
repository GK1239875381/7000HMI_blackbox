const assert = require("node:assert/strict");
const {test} = require("node:test");
const scope = require("../bbox-scope.js");
const {readFileSync} = require("node:fs");
const vm = require("node:vm");

test("file picker shows only the first fault, including zero and unsigned subcodes", () => {
  const record = {name:"SD2/bboxinfo/day/wave.csv", warning:"记录不完整", fault:[2,4,0,2,83,1322,1]};
  assert.deepEqual(scope.recordInfo(record), {
    path:"SD2/bboxinfo/day/", file:"wave.csv", incomplete:true, code:4, subcode:0
  });
  assert.deepEqual(scope.recordInfo({name:"day\\wave.csv",warning:"",fault:[1,0,65535,2]}), {
    path:"day\\", file:"wave.csv", incomplete:false, code:0, subcode:65535
  });
  assert.equal(record.name,"SD2/bboxinfo/day/wave.csv");
});

test("zero fault count suppresses stale fault slots independently of waveform integrity", () => {
  for (const warning of ["","记录不完整"]) {
    assert.deepEqual(scope.recordInfo({name:"wave.csv",warning,fault:[0,4,1322,2]}), {
      path:"", file:"wave.csv", incomplete:!!warning, code:null, subcode:null
    });
  }
});

test("start on fast channels only and never invent rows on partial records", () => {
  for (let n=1; n<=20; n++) {
    const state=scope.initial(n);
    assert.deepEqual(state.sel,Array.from({length:Math.min(n,6)},(_,i)=>i));
    assert.equal(state.tiled,false);
    assert.deepEqual([state.lo,state.hi],scope.extent(state.sel));
    for(const a of [state.modes,state.dots,state.colors,state.group]) assert.equal(a.length,n);
    assert.ok(state.modes.every(m=>m==="采样值"));
  }
});

test("both loops meet at sample 301 and their endpoints remain exact", () => {
  for (let i=0; i<20; i++) {
    const ends=i<6?[-60,19.8]:[-600,198];
    assert.deepEqual([0,399].map(p=>scope.timeAt(i,p)/5),ends);
    assert.equal(scope.sampleAt(i,0),300);
    for (let p=0; p<400; p++) assert.equal(scope.sampleAt(i,scope.timeAt(i,p)),p);
    for (const p of [-1,400]) assert.equal(scope.sampleAt(i,scope.timeAt(i,p)),null);
  }
  assert.equal(scope.sampleAt(6,1),null);
  assert.equal(scope.sampleAt(6,-1),null);
  assert.deepEqual(scope.overlap([0,6]),[-300,99]);
  assert.deepEqual(scope.extent([0,6]),[-3000,990]);
});

test("sampling and unsigned word agree for every 16-bit input", () => {
  for(let raw=0;raw<=65535;raw++) {
    const sample=raw>32767 ? raw-65536 : raw;
    assert.equal(scope.displayValue(sample,"采样值"),sample);
    assert.equal(scope.displayValue(sample,"原始数据"),raw);
  }
});

test("horizontal wheel zoom keeps the pointer within half a tick and limits the window", () => {
  for(const ids of [[0,1],[0,6],[6,7]]) {
    const limits=scope.extent(ids);
    for (const r of [0,.17,.5,.75,1]) {
      const [a,b]=limits;
      let [lo,hi]=scope.timeWindow(ids,a,b,r,.8);
      assert.ok(Math.abs(lo+(hi-lo)*r-(a+(b-a)*r))<=.500001);
      for(let n=0;n<60;n++)[lo,hi]=scope.timeWindow(ids,lo,hi,r,.8);
      assert.equal(hi-lo,30);
      assert.ok(lo>=a && hi<=b);
      assert.deepEqual(scope.timeWindow(ids,lo,hi,r,200),limits);
    }
  }
});

test("amplitude zoom preserves the pointer value without moving another group", () => {
  const base={low:-240,high:400}, other={low:-12,high:12};
  const state=scope.initial(6);
  state.ranges[2]=other;
  for(const ratio of [0,.01,.25,.5,.75,.9,1]) {
    const s=scope.amplitudeWindow(base,base,ratio,.8);
    state.ranges[1]=s;
    const value=b=>b.high-ratio*(b.high-b.low);
    assert.ok(Math.abs(value(s)-value(base))<1e-8);
    assert.equal(s.high-s.low,512);
    assert.deepEqual(state.ranges[2],{low:-12,high:12});
    assert.deepEqual([state.lo,state.hi],[-300,99]);
  }
});

test("one canvas packs only visible groups in numeric order and preserves overlay limits", () => {
  const limits=new Map([[12,{low:0,high:2}],[2,{low:-80,high:40}],[7,{low:100,high:110}]]);
  assert.deepEqual(scope.canvasScales(limits,false),limits);
  const scales=scope.canvasScales(limits,true);
  assert.deepEqual([...scales.keys()],[2,7,12]);
  const y=({low,high},value)=>(high-value)/(high-low);
  for(const [row,g] of [2,7,12].entries()){
    const s=scales.get(g);
    assert.equal(y(s,limits.get(g).high),row/3);
    assert.equal(y(s,limits.get(g).low),(row+1)/3);
  }
  for(const groups of [new Map(),new Map([[7,limits.get(7)]])]){
    assert.deepEqual(scope.canvasScales(groups,true),groups);
  }
});

test("tiled vertical zoom anchors to the full canvas even outside the selected group", () => {
  const limits=new Map([[2,{low:-2,high:2}],[4,{low:0,high:10}],[8,{low:10,high:20}]]);
  const scales=scope.canvasScales(limits,true);
  const base=scales.get(4);
  assert.deepEqual(base,{low:-10,high:20});
  for(const r of [0,.25,.5,.8,1]){
    const next=scope.amplitudeWindow(base,base,r,.8);
    const at=s=>s.high-r*(s.high-s.low);
    assert.ok(Math.abs(at(next)-at(base))<1e-9);
    assert.equal(next.high-next.low,24);
  }
  assert.deepEqual(scales.get(8),{low:10,high:40});
  const min=scope.amplitudeWindow(base,base,.5,.001,scales.size);
  assert.equal(min.high-min.low,3); // one unit per group
});

test("offline demo has all fields and never modifies a parsed record", () => {
  const ctx=vm.createContext({BboxScope:scope});
  const box=vm.runInContext(readFileSync(__dirname+"/../bbox.js","utf8")+"\nBbox",ctx);
  const demo=box.demo();
  assert.match(demo.name,/模拟/);
  assert.equal(demo.config.length,40);
  assert.equal(demo.fault.length,26);
  assert.equal(demo.waves.length,20);
  assert.ok(demo.waves.every(row=>row.length===400&&row.every(Number.isInteger)));
  const before=box.csv(demo);
  const copy=box.demo();
  copy.waves[0][0]=31415;
  assert.equal(box.csv(demo),before);
});

test("ruler uses one-based local points and preserves missing readings", () => {
  assert.equal(scope.pointNumber(0,-247),54); // -49.4 ms
  assert.equal(scope.pointNumber(6,-247),"—");
  assert.equal(scope.pointNumber(0,-300),1);
  assert.equal(scope.pointNumber(6,-300),271);
  assert.equal(scope.pointNumber(0,0),301);
  assert.equal(scope.pointNumber(6,0),301);
  assert.equal(scope.pointNumber(0,99),400);
  assert.equal(scope.pointNumber(6,99),"—");
  assert.equal(scope.pointNumber(0,990),"—");
  assert.equal(scope.pointNumber(6,990),400);
});

test("only actual visible samples are labeled after zooming or panning", () => {
  for (const ids of [[0],[12],[5,6,18]]) {
    const [lo,hi]=scope.extent(ids);
    const rows=scope.pointRulers(ids,lo,hi,800);
    assert.deepEqual(rows.map(row=>row.name),ids.length>1?["快环","慢环"]:[ids[0]<6?"快环":"慢环"]);
    const full=rows.at(-1);
    assert.equal(full.ticks[0].n,1);
    assert.equal(full.ticks.at(-1).n,400);
    for(const row of rows)assert.ok(row.ticks.some(({n,t})=>n===301&&t===0));
  }
  for(const width of [210,640,800,1550]) {
    for(const [lo,hi] of [[-3000,990],[-1977,-775],[-300,99],[-9,21],[31,92],[701,989]]) {
      const rows=scope.pointRulers([1,15],lo,hi,width);
      for(const {i,ticks} of rows) {
        ticks.forEach(({t,n},j)=>{
          assert.ok(t>=lo && t<=hi);
          assert.equal(scope.pointNumber(i,t),n);
          assert.ok(n>=1&&n<=400);
          if(j)assert.ok((t-ticks[j-1].t)*width/(hi-lo)>=31.999);
        });
      }
      if(lo>99||hi< -300)assert.equal(rows[0].ticks.length,0);
    }
  }
});
