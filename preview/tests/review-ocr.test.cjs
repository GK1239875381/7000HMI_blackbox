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

function cell(w=48,h=22) {
  const pixels = new Uint8Array(w*h).fill(204);
  const ink = (x,y,width,height) => {
    for (let j=y; j<y+height; j++) pixels.fill(70,j*w+x,j*w+x+width);
  };
  return {w,h,bg:204,dark:70,pixels,ink,complete:true,obscured:false};
}

test("a narrow vertical rule cannot confirm 1 without a visible cap and foot",()=>{
  const ctx = readers(), img = cell();
  img.ink(11,5,2,10);
  assert.equal(ctx.parameterMarkEvidence(img,"1"),false);
  img.ink(10,5,3,1);
  img.ink(9,14,6,1);
  assert.equal(ctx.parameterMarkEvidence(img,"1"),true);
  img.ink(17,13,2,2);
  assert.equal(ctx.parameterMarkEvidence(img,"1"),false);
});

test("a signed decimal needs both physical marks in the right positions",()=>{
  const ctx = readers(), img = cell();
  for (const x of [10,21,28,35]) img.ink(x,5,5,12);
  img.ink(17,15,2,2);
  assert.equal(ctx.parameterMarkEvidence(img,"-0.083"),false);
  img.ink(3,11,5,2);
  assert.equal(ctx.parameterMarkEvidence(img,"-0.083"),true);
  for (const s of ["0.083","-00.83","+0.083","-0083"]) assert.equal(ctx.parameterMarkEvidence(img,s),false);
  img.pixels.fill(204,15*48+17,15*48+19);
  img.pixels.fill(204,16*48+17,16*48+19);
  assert.equal(ctx.parameterMarkEvidence(img,"-0.083"),false);
});

test("matching digits cannot repair changed signs, other digits or shifted decimals",()=>{
  const ctx=readers(), strip={ setting:token("-0.083",100,20) };
  const read=(other,opts={})=>ctx.disputedParameterValue({...strip,...opts},{value:""},
    {value:"-0.083"},{value:other},"FF");
  assert.equal(read("-0083"),"-0.083");
  for(const s of ["0083","0.083","-0.088","-00.83","-0.83","+0083",""])assert.equal(read(s),"");
  assert.equal(read("-0083",{fragmented:true}),"");
});

test("a low-confidence single number or contradictory hint stays pending",()=>{
  const ctx=readers();
  const read=(c,hint)=>ctx.disputedParameterValue({setting:token("1",100,20,6,12,c)},
    {value:""},{value:""},{value:"",digitHint:hint},"changed");
  assert.equal(read(88,"1"),"1");
  for(const t of [undefined,"7","I"]) assert.equal(read(88,t),"");
  assert.equal(read(75,"1"),"");
});

test("only a completely visible, unoccluded blank can clear unit review",()=>{
  const ctx=readers(), bg={bg:220,min:201,dark:211,max:230,complete:true,obscured:false,h:32};
  assert.equal(ctx.cleanParameterBackground(bg),true);
  for(const bad of [{h:8},{obscured:true},{complete:false},{max:255},{dark:194},{min:146},{bg:245}]){
    assert.equal(ctx.cleanParameterBackground({...bg,...bad}),false);
  }
});

test("white patches, partial crops and a flat clean background have distinct evidence",()=>{
  const ctx=readers(), strip={x:5,y:25,span:200,pitch:42,angle:0};
  const source={canvas:{width:200,height:70},getImageData(x,y,width,height){
    const data=new Uint8Array(width*height*4).fill(205);
    if(this.cover)for(let j=5;j<=14;j++)data.fill(255,4*(j*width+9),4*(j*width+14));
    return {width,height,data};
  }};
  const sample=()=>ctx.originalParameterCell(source,strip,.70,.88);
  assert.equal(ctx.cleanParameterBackground(sample()),true);
  source.cover=true;
  assert.equal(sample().obscured,true);
  source.cover=false;
  source.canvas.width=170;
  assert.equal(sample().complete,false);
  assert.equal(ctx.cleanParameterBackground(sample()),false);
});

function unitTestContext() {
  const c=readers();
  c.originalParameterCell=()=>({ complete:true, fraction:1 });
  const strips=["F1-01","F1-02","F1-03"].map((code,i)=>({code,slot:i,
    line:token(code,50,50+i*64),unit:token("HE",460,50+i*64,20,12,80)}));
  const rows=strips.map(({code,slot})=>({code,slot,value:"10.0",unit:slot?"":"Hz",unitNeedsReview:!!slot}));
  const grid={anchors:strips.map(s=>s.line),direct:structuredClone(rows),extra:structuredClone(rows)};
  const original={source:{getContext:()=>({})},layout:{strips}};
  c.readParameterDetails=async (_,{strips})=>{
    for(const s of strips) Object.assign(s,{unitScore:94,detailUnit:"Hz",unitShape:"Hz",
      unitSample:{ratio:1,raster:[1,1,1,0]},...s.reject});
  };
  return {rows,grid,strips,run:()=>c.reviewOriginalCells(original,grid,rows,new AbortController().signal,"F1")};
}

test("Hz needs an independently confirmed peer, not an HE or H2 substitution",async()=>{
  const {strips,rows,run}=unitTestContext();
  strips[2].unit=token("H2",460,178,22,12,99);
  await run();
  assert.equal(rows[1].unit,"Hz");
  assert.equal(rows[2].unit,"");
  assert.equal(rows[2].unitNeedsReview,true);
  const other=unitTestContext();
  other.rows[0].unit="";
  await other.run();
  assert.equal(other.rows[1].unit,"");
});

test("a different peer shape, unit conflict or weak secondary text blocks the repair",async()=>{
  for(const reject of [{unitShape:"V"},{detailUnit:"s"},{unitScore:45},
    {unitSample:{ratio:1,raster:[0,0,1,1]}}]){
    const {strips,rows,run}=unitTestContext();
    strips[1].reject=reject;
    await run();
    assert.equal(rows[1].unit,"");
  }
});

test("identifiers with competing digits 5/8, 0/6 or 1/7 never borrow a reading",async()=>{
  for(const [original,code] of [["F9-59","F9-89"],["F0-02","F6-02"],["F1-01","F1-07"]]){
    const {grid,rows,run,strips}=unitTestContext();
    strips[1].line.text=strips[1].code=grid.direct[1].code=rows[1].code=original;
    grid.extra[1].code=code;
    await run();
    assert.equal(rows[1].unit,"");
  }
});

test("missing outer padding alone is different from a partial unit",()=>{
  const ctx=readers();
  const edge={fraction:.83,complete:false,bg:150,min:129};
  assert.equal(ctx.partialParameterUnit(edge,{}),false);
  assert.equal(ctx.partialParameterUnit({...edge,min:70},{}),true);
  assert.equal(ctx.partialParameterUnit({...edge,fraction:.62},{}),true);
  assert.equal(ctx.partialParameterUnit(edge,{clippedUnit:true}),true);
  assert.equal(ctx.cleanParameterBackground(edge),false);
});

test("no unit recovery from a neighbouring row or a cut-off cell",async()=>{
  const {strips,rows,run,grid}=unitTestContext();
  grid.extra[1].slot=9;
  strips[2].clippedUnit=true;
  await run();
  assert.equal(rows[1].unit,"");
  assert.equal(rows[2].unit,"");
});
