const assert=require("node:assert/strict");
const {test}=require("node:test");
const {readings,levelReadings,move,startTimes,resizeFrame}=require("../bbox-measure.js");
const scope=require("../bbox-scope.js");

test("initial fast interval matches the preview and mixed defaults align",()=>{
  assert.deepEqual(startTimes([0],-300,99),[-115,15]);
  for(const ids of [[0,6],[6],[0]]){
    const [a,b]=startTimes(ids,...scope.extent(ids));
    assert.ok(a<b);
    for(const i of ids)for(const t of [a,b])assert.notEqual(scope.sampleAt(i,t),null);
  }
});

test("interval includes both endpoints and reversing only negates the difference",()=>{
  const get=(_,p)=>[-3,0,4][p-299];
  const stats=[1/3,Math.sqrt(25/3),-3,4,7];
  assert.deepEqual(readings(scope,get,0,-1,1),[-3,4,7,...stats]);
  assert.deepEqual(readings(scope,get,0,1,-1),[4,-3,-7,...stats]);
  assert.deepEqual(readings(scope,get,0,-1,-1),[-3,-3,0,-3,3,-3,-3,0]);
});

test("no interpolation, missing endpoints do not exclude real interior samples",()=>{
  const get=(_,p)=>p+1;
  assert.deepEqual(readings(scope,get,6,-1,1),[null,null,null,301,301,301,301,0]);
  assert.deepEqual(readings(scope,get,6,1,9),Array(8).fill(null));
  assert.deepEqual(readings(scope,get,0,100,990),Array(8).fill(null));
  assert.deepEqual(readings(scope,get,0,-310,-300),[null,1,null,1,1,1,1,0]);
  assert.deepEqual(readings(scope,get,6,990,991),[400,null,null,400,400,400,400,0]);
});

test("locked cursors maintain signed separation through both limits",()=>{
  for(const pair of [[-115,15],[15,-115],[30,30]]){
    for(const k of [0,1])for(const target of [-500,-40,200]){
      const [a,b]=move(pair,k,target,true,-300,99);
      assert.equal(b-a,pair[1]-pair[0]);
      assert.ok(Math.min(a,b)>=-300&&Math.max(a,b)<=99);
    }
  }
  assert.deepEqual(move([-115,15],0,80,false,-300,99),[80,15]);
});

test("statistics use unrounded engineering values, including negative differences",()=>{
  const settings={"FF-16":{value:6600}};
  const get=(_,p)=>scope.displayValue(p===300?-1:2,"工程值",6,settings);
  const scale=6600/4096;
  assert.deepEqual(readings(scope,get,6,0,10),[-scale,2*scale,3*scale,
    scale/2,Math.sqrt(2.5*scale**2),-scale,2*scale,3*scale]);
  assert.equal(readings(scope,get,6,10,0)[2],-3*scale);
  assert.equal(readings(scope,()=>scope.displayValue(-1,"原始数据"),6,0,0)[0],65535);
});

test("frequency cursors and interval statistics use Hz without device settings",()=>{
  for(const i of [12,13,19]){
    const get=(channel,p)=>scope.displayValue([5000,4970,980][p-300],"工程值",channel);
    const stats=readings(scope,get,i,0,20);
    assert.deepEqual(stats.map(v=>v.toFixed(2)),
      ["50.00","9.80","-40.20","36.50",(Math.hypot(50,49.7,9.8)/Math.sqrt(3)).toFixed(2),"9.80","50.00","40.20"]);
  }
});

test("all eight panel handles resize only their own sides",()=>{
  const rect={x:100,y:80,width:600,height:260}, bounds={width:900,height:460};
  for(const edge of ["n","e","s","w","ne","nw","se","sw"]){
    const {x,y,width,height}=resizeFrame(rect,edge,40,30,bounds,350,150);
    assert.equal(x,edge.includes("w")?140:100);
    assert.equal(y,edge.includes("n")?110:80);
    assert.equal(x+width,edge.includes("e")?740:700);
    assert.equal(y+height,edge.includes("s")?370:340);
  }
  assert.deepEqual(rect,{x:100,y:80,width:600,height:260});
});

test("panel size limits preserve the opposite edges and respect narrow views",()=>{
  const rect={x:100,y:80,width:600,height:260}, bounds={width:900,height:460};
  const resize=(edge,d)=>resizeFrame(rect,edge,d,d,bounds,350,150);
  assert.deepEqual(resize("nw",1000),{x:350,y:190,width:350,height:150});
  assert.deepEqual(resize("se",-1000),{x:100,y:80,width:350,height:150});
  assert.deepEqual(resize("nw",-1000),{x:0,y:0,width:700,height:340});
  assert.deepEqual(resize("se",1000),{x:100,y:80,width:800,height:380});
  const narrow={x:9,y:12,width:317,height:224};
  assert.deepEqual(resizeFrame(narrow,"w",90,0,{width:335,height:400},350,150),narrow);
});

test("horizontal cursors map the same heights to each group's own scale",()=>{
  const levels=[.25,.75];
  const first={low:-2000,high:2000},second={low:100,high:500};
  assert.deepEqual(levelReadings(levels,first),[-1000,1000,2000]);
  assert.deepEqual(levelReadings(levels,second),[200,400,200]);
  assert.deepEqual(levelReadings([...levels].reverse(),second),[400,200,-200]);
  assert.deepEqual(levelReadings([.5,.5],second),[300,300,0]);
});

test("horizontal readout inverts the tiled full-canvas axis including group offsets",()=>{
  const scales=scope.canvasScales(new Map([[7,{low:100,high:500}],[2,{low:-20,high:20}]]),true);
  const levels=[.625,.875];
  assert.deepEqual(levelReadings(levels,scales.get(2)),[-10,10,20]);
  assert.deepEqual(levelReadings(levels,scales.get(7)),[600,800,200]);
  const old=scales.get(2);
  scales.set(2,scope.amplitudeWindow(old,old,.5,.5,2));
  assert.deepEqual(levelReadings(levels,scales.get(2)),[-15,-5,10]);
  assert.deepEqual(levelReadings(levels,scales.get(7)),[600,800,200]);
});

test("locked movement preserves each scale's difference at the canvas edge",()=>{
  const pair=move([.25,.75],0,.9,true,0,1);
  assert.deepEqual(pair,[.5,1]);
  assert.deepEqual(levelReadings(pair,{low:0,high:10}),[5,10,5]);
  assert.deepEqual(levelReadings(pair,{low:-500,high:500}),[0,500,500]);
});
