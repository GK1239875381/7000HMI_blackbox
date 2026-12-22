const assert=require("node:assert/strict");
const {test}=require("node:test");
const {createSession,normalize,peers,readSystem,rules}=require("../bbox-engineering.js");
const scope=require("../bbox-scope.js");
const {demo,csv}=require("../bbox.js");

test("all 20 rules match the reference channel order for signed values",()=>{
  const ratings=[135,135,145,145,145,145,6600,6600,6600,6000,6000,6000,null,null,null,1400,145,1250,null,null];
  const session=createSession({simulated:true}), settings=session.settings({});
  assert.deepEqual(rules.map(r=>r.unit),["A","A","A","A","A","A","V","V","V","V","V","V","Hz","Hz","V","kW","A","kW","","Hz"]);
  for(const [index,rating] of ratings.entries()){
    for(const x of [-32768,-4096,-1,0,1,2048,4096,32767]){
      const eng=scope.displayValue(x,"工程值",index,rating===null?{}:settings);
      const expected=[12,13,19].includes(index)?x/100:rating===null?x:x*rating/4096;
      assert.equal(eng,expected);
    }
  }
});

test("demo values are editable, shared only within a session and never change export",()=>{
  global.BboxScope=scope;
  const record=demo();
  delete global.BboxScope;
  const before=csv(record);
  const session=createSession({simulated:true,readParameters(){throw Error("live settings accessed")}});
  const values=session.settings(record);
  const atFault=i=>scope.displayValue(record.waves[i][300],"工程值",i,values);
  assert.deepEqual([12,13,14,15,16,17,18,19].map(i=>+atFault(i).toFixed(2)),
    [50,49.70,6210,546.88,44.25,451.66,3300,9.80]);
  assert.equal(Object.keys(values).length,6);
  assert.equal(values["F1-04"],undefined);
  values["F1-03"].value=160;
  assert.equal(atFault(16).toFixed(2),"48.83");
  assert.equal(session.defaults()["F1-03"].value,145);
  assert.equal(csv(record),before);
});

test("Hz channels always use hundredths, independent of the motor rating",()=>{
  const settings=readSystem({querySelector(selector){
    assert.ok(!selector.includes("F1-04"));
    return null;
  }});
  assert.equal(Object.keys(settings).length,6);
  for(const [i,raw,text] of [[12,5000,"50.00"],[13,4970,"49.70"],[19,980,"9.80"]]){
    assert.equal(rules[i].code,undefined);
    assert.equal(scope.displayValue(raw,"工程值",i).toFixed(rules[i].decimals),text);
    assert.equal(scope.displayValue(-raw,"工程值",i,{"F1-04":{value:60}}),-raw/100);
  }
});

test("standalone CSVs require a sharing decision, packages share, reimport clears",()=>{
  const a={},b={};
  for(const shared of [false,true]){
    const files=createSession({separateFiles:true});
    assert.equal(files.sharing,null);
    files.chooseShare(shared);
    files.settings(a)["FF-03"]={value:99};
    assert.equal(files.settings(b)["FF-03"]?.value,shared?99:undefined);
    assert.equal(files.settings(a)["FF-03"].value,99);
  }
  const batch=createSession();
  assert.equal(batch.settings(a),batch.settings(b));
  assert.deepEqual(batch.settings(a),{});
});

test("every channel proposes all and only channels with the same conversion across both loops",()=>{
  const st=scope.initial(20);
  st.sel=Array.from({length:20},(_,i)=>i);
  const sets=[[1,2],[3,4,5,6,17],[7,8,9],[10,11,12],[13,14,20],[15],[16],[18],[19]];
  for(const set of sets)for(const channel of set){
    assert.deepEqual(peers(st,channel-1).map(i=>i+1),set.filter(n=>n!==channel));
  }
});

test("assigning all traces to one display group never links different parameters or units",()=>{
  const st=scope.initial(20);
  st.sel=Array.from({length:20},(_,i)=>i);
  st.group.fill(1);
  assert.deepEqual(peers(st,0),[1]);
  assert.deepEqual(peers(st,2),[3,4,5,16]);
  assert.deepEqual(peers(st,6),[7,8]);
  assert.deepEqual(peers(st,14),[]);
  assert.deepEqual(peers(st,15),[]);
});

test("only selected peers still in sample or raw mode are offered",()=>{
  const st=scope.initial(20);
  assert.deepEqual(peers(st,2),[3,4,5]);
  st.modes[3]="工程值";
  st.modes[4]="原始数据";
  assert.deepEqual(peers(st,2),[4,5]);
  st.sel=[12,13,19];
  st.modes[12]="工程值";
  assert.deepEqual(peers(st,13),[19]);
  st.modes[19]="工程值";
  assert.deepEqual(peers(st,13),[]);
});

test("ratings reject mixed units, ambiguous input, zero and overflow",()=>{
  assert.equal(normalize("FF-16","6.6","kV"),6600);
  assert.equal(normalize("F1-01","1350000 W"),1350);
  assert.equal(normalize("F1-03"," 42.50 A "),42.5);
  for(const value of ["0","-1","1e309","0～6.6","1,200","6 V","0x10","9".repeat(310)])
    assert.equal(normalize("FF-17",value,"A"),null);
  assert.equal(normalize("FF-16","6.6"),null);
  assert.equal(normalize("FF-16","6.6 kV","V"),null);
});

test("nameplate fallback checks phase prefix, example mode and FF-16 conflicts",()=>{
  const plate={value:"3PH 6.6 kV",readOnly:false};
  let row=null;
  const doc={querySelector(s){
    if(s.includes("inputVoltage"))return plate;
    return s.includes("FF-16")?row:null;
  }};
  assert.equal(readSystem(doc)["FF-16"].value,6600);
  plate.readOnly=true;
  assert.equal(readSystem(doc)["FF-16"].value,undefined);
  plate.readOnly=false;
  row={querySelector:s=>({value:s.includes("=unit")?"V":"6000"})};
  assert.match(readSystem(doc)["FF-16"].issue,/核对/);
  plate.value="3PH 6 kV";
  assert.equal(readSystem(doc)["FF-16"].value,6000);
});

test("engineering zoom permits a fractional span without affecting integer zoom",()=>{
  const base={low:0,high:3};
  assert.equal(scope.amplitudeWindow(base,base,0,0.01,1,0.01).low,2.97);
  assert.equal(scope.amplitudeWindow(base,base,0,0.01).low,2);
});
