"use strict";

// Channel order follows 工程值转换规则.xlsx. The original signed waves stay intact.
const BboxEngineering = (() => {
  const params = {
    "FF-03": {name:"变频器功率", unit:"kW", demo:1400},
    "FF-16": {name:"变频器额定输入电压", unit:"V", demo:6600},
    "FF-17": {name:"变频器额定输入电流", unit:"A", demo:135},
    "F1-01": {name:"电机额定功率", unit:"kW", demo:1250},
    "F1-02": {name:"电机额定电压", unit:"V", demo:6000},
    "F1-03": {name:"电机额定电流", unit:"A", demo:145}
  };
  const codes = Object.keys(params);
  const rated = code => ({code, unit:params[code].unit, divisor:4096, decimals:2});
  const frequency = {unit:"Hz", divisor:100, decimals:2};
  const rules = [
    rated("FF-17"),rated("FF-17"),rated("F1-03"),rated("F1-03"),rated("F1-03"),rated("F1-03"),
    rated("FF-16"),rated("FF-16"),rated("FF-16"),rated("F1-02"),rated("F1-02"),rated("F1-02"),
    frequency,frequency,{unit:"V"},rated("FF-03"),rated("F1-03"),rated("F1-01"),{unit:""},frequency
  ];

  function engineeringValue(i,sample,settings) {
    const {code,divisor=1}=rules[i];
    const scaled=sample/divisor;
    return code ? scaled * settings[code].value : scaled;
  }
  function peers(st,i) {
    // Display groups and sampling rates do not affect the conversion.
    const {code,divisor,unit}=rules[i];
    return st.sel.filter(j=>j!==i && st.modes[j]!=="工程值" &&
      rules[j].code===code && rules[j].divisor===divisor && rules[j].unit===unit);
  }
  // Only accept a single, positive rating. A range, missing unit or a mismatched
  // dimension requires confirmation in the specified unit, not parseFloat().
  function positive(text) {
    if(!/^\+?(?:\d+(?:\.\d*)?|\.\d+)$/.test(text.trim()))return null;
    const n=Number(text);
    return n>0 && Number.isFinite((8*n)**2*400) && n/4096>0 ? n : null;
  }
  function normalize(code,value,unit="") {
    const m=value.trim().match(/^(\+?(?:\d+(?:\.\d*)?|\.\d+))\s*([a-zA-Z]*)$/);
    if(!m)return null;
    const label=(unit.trim()||m[2]).toLowerCase();
    if(m[2] && m[2].toLowerCase()!==label)return null;
    const factor=({V:{v:1,kv:1000},A:{a:1},kW:{kw:1,w:0.001}})[params[code].unit][label];
    const n=positive(m[1]);
    return n && typeof factor==="number" && Number.isFinite((8*n*factor)**2*400) ? n*factor : null;
  }
  function readSystem(doc) {
    const settings={};
    for(const code of codes) {
      const row=doc.querySelector('[data-parameter-group="'+code.slice(0,2)+'"] tr[data-code="'+code+'"]');
      const value=row && normalize(code,row.querySelector('[data-property=value]').value,
        row.querySelector('[data-property=unit]').value);
      settings[code]=value ? {value,source:"系统参数"} : {issue:row?"请核对数值和单位":"待补充"};
    }
    const input=doc.querySelector('#nameplate-specs [name=inputVoltage]');
    if(input && !input.readOnly && !doc.querySelector("#device-info.showing-example")){
      const voltage=normalize("FF-16",input.value.trim().replace(/^3\s*PH\s*/i,""));
      const ff=settings["FF-16"];
      if(voltage && ff.value && Math.abs(voltage-ff.value)>1e-6)
        settings["FF-16"]={issue:"FF-16 为 "+ff.value+" V，铭牌为 "+voltage+" V，请核对"};
      else if(voltage && !ff.value && ff.issue==="待补充")
        settings["FF-16"]={value:voltage,source:"设备输入电压"};
    }
    return settings;
  }

  // Lifetime is one successful import. Never infer equipment identity from a file name.
  function createSession({simulated=false,separateFiles=false,readParameters}={}) {
    let share=separateFiles ? null : true;
    const shared={}, individual=new Map();
    function defaults(){
      if(!simulated)return readParameters();
      return Object.fromEntries(codes.map(code=>[code,{value:params[code].demo,source:"模拟参数"}]));
    }
    if(simulated)Object.assign(shared,defaults());
    function settings(record){
      if(share)return shared;
      if(!individual.has(record))individual.set(record,{});
      return individual.get(record);
    }
    return {simulated,defaults,settings,get sharing(){return share},
      chooseShare(answer){if(share===null)share=answer}};
  }

  function modal(title,body,actions) {
    const dialog=document.createElement("dialog");
    dialog.className="bb-convert";
    dialog.setAttribute("aria-labelledby","bb-convert-title");
    dialog.innerHTML='<form novalidate><header><h2 id="bb-convert-title">'+title+'</h2>'+
      '<button type="button" class="bb-close" aria-label="关闭">×</button></header>'+
      '<div class="bb-content">'+body+'</div><footer><button type="button" class="button bb-cancel">取消</button>'+
      actions+'</footer></form>';
    document.body.append(dialog);
    dialog.querySelectorAll(".bb-close,.bb-cancel").forEach(el=>el.onclick=()=>dismiss(dialog));
    dialog.oncancel=e=>{e.preventDefault();dismiss(dialog)};
    dialog.showModal();
    return dialog;
  }
  function dismiss(dialog){
    dialog.close();
    dialog.remove();
  }
  const primary='<button type="submit" class="button primary bb-submit">确认切换</button>';

  function open({session,record,st,names,index,apply}) {
    const manage=index===undefined;
    if(record.warning && !manage){
      const dialog=modal("无法确认通道","记录不完整，通道位置仅为推定。请导入完整的 20 路波形后再切换工程值。","");
      dialog.querySelector(".bb-cancel").textContent="知道了";
      return;
    }
    const code=manage ? null : rules[index].code;
    const others=manage ? [] : peers(st,index);
    if(session.sharing===null && (manage || code)){
      const choice=modal("这些 CSV 来自同一台设备吗？",
        "同一台设备的记录可共用基值信息。不同设备或来源不确定时，请分别设置。",
        '<button type="button" class="button bb-separate">分别设置</button>'+
        '<button type="button" class="button primary bb-share">同一设备，共用参数</button>');
      function choose(shared){
        session.chooseShare(shared);
        dismiss(choice);
        open({session,record,st,names,index,apply});
      }
      choice.querySelector(".bb-separate").onclick=()=>choose(false);
      choice.querySelector(".bb-share").onclick=()=>choose(true);
      return;
    }
    const confirmed=session.settings(record);
    if(!manage && !others.length && (!code || confirmed[code])) {
      apply([index],[]);
      return;
    }
    const candidates=manage ? [] : [index,...others];
    const fields=manage ? codes : code ? [code] : [];
    const group=others.length ? '<label class="bb-group"><input type="checkbox" name="together">'+
      '<span>一起切换相同换算规则的通道（'+rules[index].unit+'）<small>'+others.map(i=>names[i]).join("、")+'</small></span></label>' : "";
    const rows=fields.map(c=>'<div class="bb-param" data-code="'+c+'">'+
      '<label for="scope-'+c+'">'+params[c].name+'<small>'+c+'</small></label>'+
      '<div class="bb-amount"><input type="text" id="scope-'+c+'" inputmode="decimal" autocomplete="off" placeholder="请输入" aria-describedby="hint-'+c+'"><span>'+params[c].unit+'</span></div>'+
      '<small id="hint-'+c+'"></small></div>').join("");
    const scope=session.simulated?"仅用于模拟样例，退出后恢复默认值。":
      (session.sharing?"仅用于本次导入，不写回系统参数。":"仅用于当前 CSV，不与其他记录共用。");
    const dialog=modal(manage?"基值信息":names[index]+" · 工程值",
      '<p class="bb-scope-note"></p>'+group+
      (fields.length?'<div class="bb-params">'+rows+'</div>':"")+
      (manage?'<button type="button" class="bb-reload">'+(session.simulated?"恢复模拟值":"重新读取系统参数")+'</button>':"")+
      '<p class="bb-check" role="status"></p>',primary);
    const q=s=>dialog.querySelector(s);
    q(".bb-scope-note").textContent=(session.simulated?"":record.name+" · 请核对设备。")+scope;
    const together=q("[name=together]");
    const form=q("form");
    const buttons=q(".bb-submit");
    const entries=fields.map(c=>{
      const row=q('[data-code="'+c+'"]');
      return {c,row,input:row.querySelector("input"),hint:row.querySelector(":scope > small")};
    });
    function fill(source){
      for(const item of entries){
        item.origin=source[item.c]||{};
        item.input.value=item.origin.value??"";
      }
      check();
    }

    function check(){
      const selected=manage ? [] : together?.checked ? candidates : [index];
      const draft={},issues=[];
      for(const {c,row,input,hint,origin} of entries) {
        const required=selected.filter(i=>rules[i].code===c);
        row.hidden=!manage && !required.length;
        if(row.hidden)continue;
        const value=positive(input.value);
        const changed=value!==origin.value;
        const source=changed?"临时填写":origin.source;
        const invalid=!value && !!input.value.trim();
        const missing=!value && (!manage || confirmed[c] || invalid);
        hint.textContent=value ? source : invalid ? "请输入有效正数" : origin.issue||"待补充";
        row.classList.toggle("bb-missing",!value);
        input.setAttribute("aria-invalid",String(!!missing));
        if(value)draft[c]={value,source};
        if(missing)issues.push((manage?params[c].name:required.map(i=>names[i]).join("、"))+"（"+c+"）");
      }
      const ready=selected.filter(i=>!rules[i].code || draft[rules[i].code]);
      const status=q(".bb-check");
      status.classList.toggle("bb-warn",!!issues.length);
      if(manage){
        buttons.textContent="保存参数";
        buttons.disabled=!!issues.length || !Object.keys(draft).length;
        status.textContent=issues.length?"请补齐或修正："+issues.join("、"):
          "已填写 "+Object.keys(draft).length+" / "+codes.length+" 项。保存后同步更新使用这些参数的工程值。";
      }else{
        buttons.disabled=!ready.length;
        buttons.textContent=issues.length && ready.length?"仅切换可用通道":
          together?.checked?"一起切换":together?"仅切换当前通道":"确认切换";
        status.textContent=issues.length?"参数缺失或无效："+issues.join("、")+"。"+
          (ready.length?"继续将只切换"+ready.map(i=>names[i]).join("、")+"，其余保持原显示。":"请补充后再切换。"):
          "将切换："+ready.map(i=>names[i]).join("、");
      }
      return {draft,ready};
    }
    if(manage)q(".bb-reload").onclick=()=>fill(session.defaults());
    form.oninput=check;
    form.onsubmit=e=>{
      e.preventDefault();
      const {draft,ready}=check();
      if(buttons.disabled)return;
      const changed=Object.keys(draft).filter(c=>confirmed[c]?.value!==draft[c].value);
      Object.assign(confirmed,draft);
      dismiss(dialog);
      apply(ready,changed);
    };
    fill(fields.length ? {...session.defaults(),...confirmed} : {});
    (q(".bb-param:not([hidden]).bb-missing input")||together||q(".bb-param:not([hidden]) input")||buttons).focus();
  }

  return {rules,params,engineeringValue,normalize,readSystem,createSession,peers,open};
})();
if(typeof module!=="undefined")module.exports=BboxEngineering;
