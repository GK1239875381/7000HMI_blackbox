"use strict";

// One tick is 0.2 ms. Sample 301 is the provisional fault reference for both loops.
const BboxScope = (() => {
  const engineeringRules=typeof module!=="undefined" && module.exports ? require("./bbox-engineering.js") : BboxEngineering;
  const step = i => i < 6 ? 1 : 10;
  const timeAt = (i,p) => (p-300)*step(i);
  const sampleAt = (i,t) => t%step(i)===0 && t>=timeAt(i,0) && t<=timeAt(i,399)
    ? 300+t/step(i) : null;
  const fmt = t => String(t/5);
  const extent = sel => sel.length && sel.every(i=>i<6) ? [-300,99] : [-3000,990];
  const overlap = sel => sel.some(i=>i<6) ? [-300,99] : extent(sel);
  const range = n => Array.from({length:n},(_,i)=>i);
  const clamp = (x,a,b) => Math.max(a,Math.min(b,x));
  const pts = range(400);

  // The viewport remains in ticks. Each ruler labels only actual samples in that loop.
  function pointNumber(i,t) {
    const p = sampleAt(i,t);
    return p === null ? "—" : p+1;
  }

  function pointRulers(sel,lo,hi,width) {
    const loops = [0,6].filter(i=>sel.some(j=>step(j)===step(i)));
    return loops.map(i=>{
      const first = Math.max(1,301+Math.ceil(lo/step(i)));
      const last = Math.min(400,301+Math.floor(hi/step(i)));
      const ticks = [];
      const pixels = width*step(i)/(hi-lo);
      function add(n) {
        if (n<first || n>last || ticks.some(t=>Math.abs(t.n-n)*pixels<32)) return;
        ticks.push({n,t:timeAt(i,n-1)});
      }
      add(301);
      add(first);
      add(last);
      const stride = [1,2,5,10,20,25,50,100,200,400].find(n=>n*pixels>=60) || 400;
      for(let n=Math.ceil(first/stride)*stride;n<=last;n+=stride) add(n);
      return {i, name:i===0?"快环":"慢环", ticks:ticks.sort((a,b)=>a.n-b.n)};
    });
  }

  function displayValue(sample, mode, i, settings) {
    if(mode==="原始数据")return sample & 0xffff;
    if(mode==="工程值")return engineeringRules.engineeringValue(i,sample,settings);
    return sample;
  }

  function initial(count) {
    const sel = range(Math.min(6,count));
    return {
      sel, focus:0, tiled:false,
      group:[1,1,2,2,3,3,4,4,4,5,5,5,6,6,7,8,9,10,11,12].slice(0,count),
      colors:palette.slice(0,count), dots:Array(count).fill(false), modes:Array(count).fill("采样值"),
      panel:"", fold:[false,false], pin:false, lo:-300, hi:99, p:0, lock:false, ranges:{}
    };
  }

  function timeWindow(sel, lo, hi, ratio, factor) {
    const [start,end] = extent(sel);
    const span = hi-lo;
    const next = clamp(Math.round(span*factor),30,end-start);
    const left = clamp(Math.round(lo+ratio*(span-next)),start,end-next);
    return [left,left+next];
  }

  function amplitudeWindow({low,high}, base, ratio, factor, rows=1, minimum=1) {
    const span = high-low, anchor = high-span*ratio;
    const next = clamp(span*factor,rows*minimum,8*(base.high-base.low));
    return {high:anchor+ratio*next,low:anchor-(1-ratio)*next};
  }

  // Expand each group's local limits to the full height of the shared plot.
  // Zoom and pan then use the same canvas coordinates as curves and axis ticks.
  function canvasScales(groups,tiled) {
    const scales=new Map();
    const count=tiled?groups.size:1;
    for (const g of [...groups.keys()].sort((a,b)=>a-b)) {
      const {low,high}=groups.get(g);
      const row=tiled?scales.size:0, span=high-low;
      scales.set(g,{low:low-(count-row-1)*span, high:high+row*span});
    }
    return scales;
  }

  const paths={
   check:"m4 12 5 5L20 6",
   wave:"M2 12h5l3-9 4 18 3-9h5", file:"M14 2H5v20h14V7z M14 2v6h5 M8 12h8 M8 16h8",
   fit:"M8 3H3v5 M16 3h5v5 M3 16v5h5 M16 21h5v-5 M6 12h3l2-5 3 10 2-5h2",
   measure:"M5 3v18M19 3v18M3 3h4m10 0h4M3 21h4m10 0h4M7.5 12h9m-6-3-3 3 3 3m3-6 3 3-3 3",
   tile:"M3 3h18v4H3z M3 10h18v4H3z M3 17h18v4H3z",
   list:"M9 5h12 M9 12h12 M9 19h12 M3 4h2v2H3z M3 11h2v2H3z M3 18h2v2H3z",
   tune:"M3 5h4m4 0h10 M3 12h11m4 0h3 M3 19h5m4 0h9 M11 5a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M18 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M12 19a2 2 0 1 1-4 0 2 2 0 1 1 4 0",
   right:"m9 6 6 6-6 6",left:"m15 6-6 6 6 6",up:"m6 15 6-6 6 6",down:"m6 9 6 6 6-6",
   pin:"M9 4h12v3h-2l-3 6 1 3-1 1-9-9 1-1 3 1 4-2 M11 13l-8 8"
  };
  const icon=k=>'<svg class="ic" aria-hidden="true" viewBox="0 0 24 24"><path d="'+paths[k]+'"/></svg>';
  const warningIcon = `<svg class="ic warning-icon" aria-hidden="true" viewBox="0 0 24 24">
    <path fill="currentColor" stroke="none" d="M10.2 3.9a2.1 2.1 0 0 1 3.6 0l9 15.2a2 2 0 0 1-1.8 3H3a2 2 0 0 1-1.8-3Z"/>
    <path d="M12 9v5m0 3.3v.1" stroke="#352a17" stroke-width="2.4"/>
  </svg>`;

  function recordInfo({name, fault, warning}) {
    const start = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\")) + 1;
    const [count, code, subcode] = fault;
    return {
      path:name.slice(0,start), file:name.slice(start), incomplete:!!warning,
      code:count ? code : null, subcode:count ? subcode : null
    };
  }

  function recordPicker(records, onSelect) {
    const element = document.createElement("div");
    element.className = "record-picker";
    element.innerHTML = `
      <button type="button" class="record-trigger" aria-haspopup="listbox" aria-expanded="false" aria-controls="bbox-records">
        <span class="record-status"></span><span class="record-file"></span>
        <span class="record-fault"></span>${icon("down")}
      </button>
      <div class="record-menu" tabindex="-1" hidden>
        <div class="record-columns" aria-hidden="true"><span></span><span>波形文件</span><span>故障1代码</span><span>子码1</span></div>
        <div id="bbox-records" role="listbox" aria-label="黑匣子记录"></div>
      </div>`;
    const trigger = element.querySelector("button");
    const menu = element.querySelector(".record-menu");
    const list = element.querySelector('[role="listbox"]');
    const info = records.map(recordInfo);
    let selected = 0;
    const rows = info.map(({path,file,incomplete,code,subcode},i) => {
      const row = document.createElement("div");
      row.className = "record-option";
      row.tabIndex = -1;
      row.setAttribute("role","option");
      row.setAttribute("aria-selected",String(i===selected));
      row.title = records[i].name;
      const faultText = code===null ? "无故障" : `故障1代码 ${code}，子码 ${subcode}`;
      row.setAttribute("aria-label",(incomplete?"记录不完整，":"")+row.title+"，"+faultText);
      row.innerHTML = `${incomplete ? warningIcon : icon("file")}
        <span class="record-name"><span class="record-path"></span><span class="record-file"></span></span>
        <b>${code ?? "—"}</b><b>${subcode ?? "—"}</b>${icon("check")}`;
      row.querySelector(".record-path").textContent = path;
      row.querySelector(".record-file").textContent = file;
      row.onclick = () => choose(i);
      list.append(row);
      return row;
    });
    function update() {
      const {file,incomplete,code,subcode} = info[selected];
      trigger.title = records[selected].name;
      trigger.setAttribute("aria-label","切换黑匣子记录，"+rows[selected].getAttribute("aria-label"));
      trigger.querySelector(".record-status").innerHTML = incomplete ? warningIcon : icon("file");
      trigger.querySelector(".record-file").textContent = file;
      trigger.querySelector(".record-fault").innerHTML = code===null ? "无故障" :
        `故障1 <b>${code}</b> 子码 <b>${subcode}</b>`;
    }
    function dismissOutside(event) {
      if (!element.contains(event.target)) toggle(false);
    }
    function toggle(open) {
      if (open===!menu.hidden) return;
      menu.hidden = !open;
      trigger.setAttribute("aria-expanded",String(open));
      if (open) {
        document.addEventListener("pointerdown",dismissOutside,true);
        rows[selected].focus();
      } else {
        document.removeEventListener("pointerdown",dismissOutside,true);
      }
    }
    function choose(i) {
      toggle(false);
      if (i!==selected) {
        rows[selected].setAttribute("aria-selected","false");
        selected = i;
        rows[i].setAttribute("aria-selected","true");
        update();
        onSelect();
      }
      trigger.focus({preventScroll:true});
    }
    // Keep focus inside the picker until the trigger click has toggled the list.
    trigger.onmousedown = e => e.preventDefault();
    trigger.onclick = () => menu.hidden ? toggle(true) : choose(selected);
    element.onfocusout = e => {
      if (!element.contains(e.relatedTarget)) toggle(false);
    };
    element.onkeydown = e => {
      if (menu.hidden) {
        if (e.key==="ArrowDown" || e.key==="ArrowUp") {
          e.preventDefault();
          toggle(true);
        }
        return;
      }
      if (e.key==="Tab") { choose(selected); return; }
      const i = e.target===menu ? selected : rows.indexOf(e.target);
      if (i<0) return;
      const last = rows.length-1;
      if (e.key==="Escape") choose(selected);
      else if (e.key==="Enter" || e.key===" ") choose(i);
      else if (e.key==="ArrowDown") rows[Math.min(i+1,last)].focus();
      else if (e.key==="ArrowUp") rows[Math.max(i-1,0)].focus();
      else if (e.key==="Home") rows[0].focus();
      else if (e.key==="End") rows[last].focus();
      else return;
      e.preventDefault();
    };
    update();
    return {element, get record() { return records[selected]; }, close:() => toggle(false)};
  }

  function recordWarning(record, total) {
    if (!record.warning) return null;
    const notice = document.createElement("details");
    notice.className = "bb-warning";
    notice.innerHTML = `
      <summary>
        ${warningIcon}
        <strong>当前波形记录不完整</strong>
        <span class="warning-count">仅读到 <b>${record.waves.length} / ${total}</b> 行波形，通道名按顺序推定</span>
        <span class="warning-toggle"><span>查看诊断</span><span>收起诊断</span>${icon("down")}</span>
      </summary>
      <div>无法确认缺失的是哪些行。通道名按从首通道连续写入的顺序推定，请对照原始记录核实。缺失数据未补零。</div>`;
    return notice;
  }
  const palette=["#52bfff","#ff9960","#55dc96","#e299ff","#fcd064","#ff7399","#ff7080","#69ee93","#779aff","#fbd365","#ca91ff","#4adbdc","#ffd15f","#61b5ff","#ee9ac7","#e4cd79","#70e1bf","#c5afef","#ff885f","#8fceff"];

  function mount(root, record, names, pick, session) {
    const all = range(record.waves.length);
    // Reuse the disclosure across plot redraws, but start collapsed for each new file.
    const warning = recordWarning(record, names.length);
    const st = initial(all.length);
    const app = document.createElement("div");
    app.className = "scope";
    root.replaceChildren(app);
    let drag = null, view = null, current, hover = false, mouseY = 0;
    const {rules}=engineeringRules;
    const mode=i=>st.modes[i];
    const engineering=i=>mode(i)==="工程值";
    const unit=i=>engineering(i)?rules[i].unit:"";
    const get=(i,p)=>displayValue(record.waves[i][p],mode(i),i,session.settings(record));
    const label=i=>mode(i)==="采样值"?"":unit(i)||mode(i);
    const decimalMode=i=>engineering(i)&&rules[i].decimals!==undefined;
    const format=(i,v)=>v==="—"||!engineering(i) ? v : decimalMode(i) ? v.toFixed(rules[i].decimals) : String(+v.toFixed(3));
    const valueText=i=>{const v=readout(i);return format(i,v)+(unit(i)&&v!=="—"?" "+unit(i):"")};
    const fit=limits=>{[st.lo,st.hi]=limits;st.p=clamp(st.p,st.lo,st.hi);st.ranges={};st.lock=false;hover=false};
    const readout=i=>{const p=sampleAt(i,st.p);return p===null?"—":get(i,p)};
    const lineWidth=1.5;
    const q=s=>app.querySelector(s),qa=s=>Array.from(app.querySelectorAll(s));
    const badge=i=>label(i)?'<em>'+label(i)+'</em>':"";
    function convert(index){
      engineeringRules.open({session,record,st,names,index,apply(ids,changed){
        for(const i of ids)st.modes[i]="工程值";
        for(const i of all)if(ids.includes(i) || (engineering(i)&&changed.includes(rules[i].code)))
          delete st.ranges[st.group[i]];
        render();
        q(index===undefined?'[data-op="params"]':'[data-mode="'+index+'"]')?.focus({preventScroll:true});
      }});
    }
    const color=i=>' style="--color:'+st.colors[i]+'"';
    const check=(flag,tag,label)=>'<input type="checkbox" '+tag+' aria-label="'+label+'" '+(flag?'checked':'')+'>';
    const btn=(op,text,label,attr="")=>'<button type="button" data-op="'+op+'" aria-label="'+label+'" '+attr+'>'+text+'</button>';
    const options=(arr,b)=>arr.map(x=>'<option '+(x===b?'selected':'')+'>'+x+'</option>').join("");
    function drawer(){
      const folder=(k,l,ids)=>{const n=ids.filter(i=>st.sel.includes(i)).length;
        return '<div class="'+(k===2?"":"folder")+'">'+(k===2?"":btn("fold"+k,icon(st.fold[k]?"right":"down"),(st.fold[k]?"展开":"收起")+l))+'<label class="'+(k===2?"all":"")+'">'+check(n===ids.length,'data-set="'+k+'" '+(n&&n<ids.length?"data-partial":""),l)+l+'<small>'+n+' / '+ids.length+'</small></label></div>'+
        (k===2||st.fold[k]?"":ids.map(i=>'<label class="choice"'+color(i)+'>'+check(st.sel.includes(i),'data-channel="'+i+'"',names[i])+'<span class="swatch"></span>'+names[i]+'</label>').join(""))};
      return '<aside class="drawer"><div class="drawer-head">'+icon("list")+'<b>通道选择</b>'+btn("pin",icon("pin"),"固定面板",'aria-pressed="'+st.pin+'"')+btn("side",icon("left"),"收起通道选择")+'</div>'+folder(2,"全部通道",all)+folder(0,"快环",all.slice(0,6))+(all.length>6?folder(1,"慢环",all.slice(6)):"")+'</aside>';
    }
    function config(){
      return '<div class="config"><table><thead><tr>'+["通道名称","组号","曲线点","颜色","显示类型"].map(x=>'<th>'+x+'</th>').join("")+'</tr></thead><tbody>'+st.sel.map(i=>{
          const select=(key,content,label,cls="")=>'<span class="picker '+(cls?"narrow":"")+'"><select data-'+key+'="'+i+'" class="'+cls+'" aria-label="'+names[i]+label+'">'+content+'</select></span>';
          return '<tr'+color(i)+'><td><span class="swatch"></span><span class="signal-name">'+names[i]+'</span></td><td>'+select("group",options(range(20).map(x=>x+1),st.group[i]),"组号","num")+'</td><td>'+check(st.dots[i],'data-dots="'+i+'"',names[i]+"曲线点")+'</td><td><input type="color" value="'+st.colors[i]+'" data-color="'+i+'" aria-label="'+names[i]+'颜色"></td><td>'+select("mode",options(["采样值","原始数据","工程值"],mode(i)),"显示类型")+'</td></tr>';
      }).join("")+'</tbody></table>'+(st.sel.length?"":'<div class="empty" style="color:#536c67">请先选择通道</div>')+'</div>';
    }
    const measure = BboxMeasure.create({app, st, names, get, icon, render, unit, label, format, scope:BboxScope});
    let defaults;
    function render(){
      if(!st.sel.length)measure.enabled=false;
      const tableScroll = q(".measure-grid")?.scrollTop || 0;
      const configX=q(".config")?.scrollLeft||0;
      const drawerScroll = q(".drawer")?.scrollTop || 0;
      drag = null;
      if(!st.sel.includes(st.focus))st.focus=st.sel[0]??-1;
      const groups=new Map();
      for(const i of st.sel){
        const g=st.group[i];
        if(!groups.has(g))groups.set(g,[]);
        groups.get(g).push(i);
      }
      const limits=new Map();
      for(const [g,ids] of groups)limits.set(g,scaleFor(ids));
      defaults=canvasScales(limits,st.tiled);
      const measuring=measure.enabled && st.sel.length>0;
      app.classList.toggle("measuring",measuring);
      const conf=st.panel==="config",side=st.panel==="side";
      const legend=i=>'<div class="key"'+color(i)+'>'+check(true,'data-channel="'+i+'"',"显示"+names[i])+btn("key"+i,names[i]+'<b data-val="'+i+'"></b>'+badge(i),names[i]+'，第'+st.group[i]+'组，切换纵轴','aria-pressed="'+(st.focus===i)+'"')+'</div>';
      app.innerHTML='<div class="bar"><div class="logo">'+icon("wave")+'<span>7000 HMI 示波器</span></div><div class="filename"></div>'+btn("fit",icon("fit")+"自适应","自适应",'aria-pressed="'+!st.tiled+'"')+btn("tile",icon("tile")+"平铺","平铺",'aria-pressed="'+st.tiled+'"')+
        btn("measure",icon("measure")+"游标","游标",'aria-pressed="'+measuring+'"'+(st.sel.length?"":" disabled"))+'</div>'+
        '<div class="desk">'+(side?drawer():'<div class="channel-rail">'+btn("side",icon("list")+'<span>通道选择</span>'+icon("right"),"通道选择")+'</div>')+
        '<div class="monitor"><div class="bank">'+(st.sel.length?
          '<div class="legend"><div class="keys">'+st.sel.map(legend).join("")+'</div></div>'+
          '<div class="plot"><div class="yzone"></div><div class="ink"></div></div>'+(measuring?measure.panel():""):
          '<div class="empty">请在「通道选择」中勾选波形</div>')+
        '</div><div class="ruler"></div><div class="navline"><span>点号</span><div class="overview"></div></div><div class="floating" hidden></div></div></div>'+
        '<div class="foot">'+btn("config",icon("tune")+"通道配置"+icon(conf?"down":"up"),"通道配置")+btn("params","基值信息","基值信息")+'<span class="count">'+st.sel.length+' 通道　'+groups.size+' 组</span><span class="rates">快环 0.2 ms/点　 慢环 2 ms/点</span><span class="point">'+(measuring?'':'相对时间　<strong></strong> ms')+'</span></div>'+(conf?config():"");
      q(".filename").append(pick);
      if (warning) q(".bar").after(warning);
      if(conf)q(".config").scrollLeft=configX;
      if (side) q(".drawer").scrollTop = drawerScroll;
      q(".floating").classList.toggle("dense",st.sel.length>16);
      renderOverview();
      qa(".key button").forEach(b=>{const i=+b.dataset.op.slice(3);b.title=names[i]+" · "+(i<6?"快环":"慢环")+" · 组 "+st.group[i]+" · 行首时间戳 "+record.stamps[i]});
      qa("[data-partial]").forEach(x=>x.indeterminate=true);
      const box=q(".plot");
      view=box?{box,zone:q(".yzone"),ink:q(".ink")}:null;
      q(".ruler").setAttribute("aria-label","采样点号，滚轮缩放横轴，双击恢复全程");
      current=q(".monitor");obs.disconnect();obs.observe(current);
      if(measuring)obs.observe(box);
      plot();
      if(measuring)q(".measure-grid").scrollTop=tableScroll;
    }
    const percent=i=>(i-st.lo)*100/(st.hi-st.lo);
    function faultPins(l,W,H){
      if(st.lo>0||st.hi<0)return "";
      const x=W*percent(0)/100;
      const marks=st.sel.map(i=>({i,y:H*l.yf(i,get(i,300))/100}))
        .filter(m=>m.y>=0&&m.y<=H).sort((a,b)=>a.y-b.y);
      const clusters=[];
      for(const m of marks){
        const c=clusters.at(-1);
        if(c&&m.y-c.at(-1).y<12)c.push(m);
        else clusters.push([m]);
      }
      return '<svg class="fault-pins" aria-hidden="true">'+clusters.map(c=>c.map(({i,y},j)=>{
        const n=c.length;
        const width=n===1?12:Math.min(10,Math.max(3,60/n));
        const offset=(j-(n-1)/2)*(width+1.5);
        const top=y-(n===1?11:12);
        return '<path d="M'+x+' '+y+' L'+(x+offset-width/2)+' '+top+' h'+width+' Z" stroke="#050a0c" stroke-width="1.2" stroke-linejoin="round" fill="'+st.colors[i]+'"/>';
      }).join("")).join("")+'</svg>';
    }
    function scaleFor(ids){
      const z=ids.flatMap(i=>pts.map(p=>get(i,p)));
      const min=Math.min(...z),max=Math.max(...z),flat=min===max;
      if(ids.some(decimalMode)){
        const pad=flat ? Math.max(.005,Math.abs(min)*.05) : (max-min)*.08;
        return {low:min-pad,high:max+pad};
      }
      const span=flat?Math.max(2,Math.abs(min)*.1):max-min;
      const step=10**Math.floor(Math.log10(span/8));
      const stride=Math.max(1,[1,1.5,2,2.5,3,4,5,6,8,10,12].map(x=>Math.ceil(x*step)).find(x=>x*8>=Math.max(span+2,span*1.12)) || Math.ceil(span/6));
      const mid=clamp(Math.round((min+max)/2/stride)*stride,max+1-4*stride,min-1+4*stride);
      let low=mid-4*stride,high=mid+4*stride;
      if(span<=4){low=min-1;high=max+1}
      return {high,low};
    }
    function scaledTicks(low,high,count,minStep=0){
      const raw=Math.max(minStep,(high-low)/count),unit=10**Math.floor(Math.log10(raw));
      const steps=unit===minStep ? [1,2,3,4,5,6,8,10] : [1,1.5,2,2.5,3,4,5,6,8,10];
      const stride=unit*(steps.find(v=>v*unit>=raw*.93)||10);
      const result=[];
      for(let i=Math.ceil(low/stride-1e-8);i<=Math.floor(high/stride+1e-8);i++){
        result.push(+((i*stride).toPrecision(10)));
      }
      return result;
    }
    function plot(){
      if(!current?.clientWidth)return;
      const ruler=q(".ruler");
      const rows=pointRulers(st.sel,st.lo,st.hi,ruler.clientWidth);
      ruler.innerHTML=rows.map(row=>`
        <div class="sample-row" data-loop="${row.i}">
          <span class="loop-name">${row.name}</span>
          ${row.ticks.map(({n,t})=>`<span class="x${t===0?' fault-label':''}" style="left:${percent(t)}%">${n}</span>`).join("")}
          <span class="cp"></span>
        </div>`).join("");
      // Use one grid even in a mixed view. Prefer the more detailed ruler.
      const grid=rows.reduce((a,b)=>b.ticks.length>a.length?b.ticks:a,[]);
      const ticks=grid.map(tick=>tick.t);
      const fault=st.lo<=0&&st.hi>=0;
      if(view)drawPlot(view,ticks,fault);
      const [start,end]=extent(st.sel);
      const selection=q(".viewspan");
      selection.style.left=100*(st.lo-start)/(end-start)+"%";
      selection.style.right=100*(end-st.hi)/(end-start)+"%";
      cursor();
    }
    function drawPlot(l,ticks,fault){
      const {box}=l,H=box.clientHeight,W=box.clientWidth;
      const ids=st.sel,axis=st.focus;
      const scales = new Map(defaults);
      for (const g of defaults.keys()) if(st.ranges[g]) scales.set(g,st.ranges[g]);
      const {high,low}=scales.get(st.group[axis]);
      l.group=st.group[axis];l.scales=scales;l.base=defaults.get(l.group);
      const suffix=unit(axis)?" "+unit(axis):"";
      l.zone.setAttribute("aria-label","第"+l.group+"组"+suffix+"，滚轮缩放纵轴，双击恢复量程");
      l.zone.textContent=unit(axis);
      l.yf=(i,v)=>{const s=scales.get(st.group[i]);return (s.high-v)/(s.high-s.low)*100};
      box.style.setProperty("--axis-color",st.colors[axis]);
      box.setAttribute("aria-label",names[axis]+" 纵轴 "+(+low.toFixed(3))+" 至 "+(+high.toFixed(3))+suffix);
      let lines=ticks.map(p=>'<i class="tick" style="left:'+percent(p)+'%"></i>').join("");
      const frequency=unit(axis)==="Hz";
      const labels=scaledTicks(low,high,H>=420?12:8,frequency ? 0.01 : 0);
      labels.forEach(v=>{
        const y=l.yf(axis,v);
        lines+='<i class="ytick '+(v===0?"zero":"")+'" style="top:'+y+'%"></i>';
        lines+='<span class="y" style="top:'+y+'%">'+(frequency?format(axis,v):v)+'</span>';
      });
      const mixed=ids.some(i=>i>=6)&&ids.some(i=>i<6);
      box.classList.toggle("combined",mixed);
      if(ids.every(i=>i<6)||(mixed&&axis<6)){
        const a=clamp(percent(-300),0,100),b=clamp(percent(99),0,100);
        for(const [x,w] of [[0,a],[b,100-b]])if(w>0)lines+='<div class="nodata" style="left:'+x+'%;width:'+w+'%"></div>';
      }
      l.points=new Map();
      const draw=ids.slice().sort((a,b)=>Number(a===st.focus)-Number(b===st.focus)).map(i=>{
        const coords=pts.filter(p=>timeAt(i,p)>=st.lo&&timeAt(i,p)<=st.hi).map(p=>[percent(timeAt(i,p))*W/100,l.yf(i,get(i,p))*H/100]);
        l.points.set(i,coords);
        if(!coords.length)return "";
        if(coords.length===1)return '<circle cx="'+coords[0][0]+'" cy="'+coords[0][1]+'" r="2" fill="'+st.colors[i]+'"/>';
        const d=coords.map(([x,y])=>x.toFixed(2)+","+y.toFixed(2)).join(" ");
        return '<g opacity="'+(i!==st.focus ? .8 : 1)+'"><polyline fill="none" stroke="'+st.colors[i]+'" stroke-width="'+(lineWidth+(i===st.focus ? .45 : 0))+'" stroke-linejoin="round" points="'+d+'"/>'+(st.dots[i]?coords.map(a=>'<circle cx="'+a[0]+'" cy="'+a[1]+'" r="2" fill="'+st.colors[i]+'"/>').join(""):"")+'</g>';
      }).join("");
      l.ink.innerHTML=lines+'<svg class="trace" style="overflow:hidden" role="img" aria-label="'+ids.map(i=>names[i]).join("、")+'">'+draw+'</svg><div class="cursor"></div>'+(fault?faultPins(l,W,H):"");
    }

    // Reuse the full-record overview while dragging and zooming.
    function renderOverview(){
      const [start,end]=extent(st.sel),span=end-start;
      const overview=st.sel.map(i=>{
        const arr=pts.map(p=>get(i,p)),a=Math.min(...arr),b=Math.max(...arr);
        return '<polyline stroke="'+st.colors[i]+'" opacity="'+(st.focus===i ? .95 : .35)+'" stroke-width="1" vector-effect="non-scaling-stroke" fill="none" points="'+arr.map((v,p)=>((timeAt(i,p)-start)*1000/span).toFixed(2)+","+(a===b?13:22-(v-a)/(b-a)*18).toFixed(1)).join(" ")+'"/>';
      }).join("");
      q(".overview").innerHTML='<svg class="trace" viewBox="0 0 1000 26" preserveAspectRatio="none">'+overview+'</svg><i class="faultmark" style="left:'+(-start*100/span)+'%"></i><div class="viewspan"><i class="handle" data-drag="lo"></i><i class="handle" data-drag="hi"></i></div>';
    }
    function cursor(){
      // Keep the same space for single-cursor values when their labels are hidden.
      qa("[data-val]").forEach(e=>e.textContent=format(+e.dataset.val,readout(+e.dataset.val)));
      if(measure.enabled && view){
        measure.draw(view);
        return;
      }
      const left=percent(st.p);
      q(".point strong").textContent=fmt(st.p);
      const ruler=q(".ruler"), cursorX=ruler.clientWidth*left/100;
      ruler.querySelectorAll(".sample-row").forEach(row=>{
        const cp=row.querySelector(".cp");
        cp.style.left=left+"%";
        cp.textContent=pointNumber(+row.dataset.loop,st.p);
        row.querySelectorAll(".x").forEach(x=>{
          x.style.visibility=Math.abs(parseFloat(x.style.left)-left)*ruler.clientWidth/100<29?"hidden":"visible";
        });
      });
      const line=view?.box.querySelector(".cursor");
      if(line){
        line.style.left=left+"%";
        line.innerHTML=st.p===0?"":st.sel.map(i=>{const value=readout(i);if(value==="—")return "";const y=view.yf(i,value);return y<0||y>100?"":'<i class="sample-dot" style="top:'+y+'%;--color:'+st.colors[i]+'"></i>'}).join("");
      }
      const float=q(".floating");float.hidden=(!hover&&!st.lock)||!view||current.clientWidth<345;
      if(!float.hidden){
          float.innerHTML='<b>相对时间　'+fmt(st.p)+' ms'+(st.lock?"　已锁定":"")+'</b>'+st.sel.map(i=>'<div'+color(i)+'><span class="swatch"></span><span>'+names[i]+'</span><strong>'+valueText(i)+'</strong></div>').join("");
          const x=ruler.offsetLeft+cursorX;
          const marker=q(".ruler").offsetLeft+q(".ruler").clientWidth*percent(0)/100;
          const w=float.offsetWidth,space=current.clientWidth-w-4;
          const choices=[x+19,x-w-19,marker+19,marker-w-19];
          const safe=choices.find(a=>a>=4&&a<=space&&(a>=x+10||a+w<=x-10)&&(a>=marker+15||a+w<=marker-15));
          float.style.left=(safe??clamp(x+19<=space?x+19:x-w-19,4,space))+"px";
          float.style.top=clamp(mouseY-25,5,current.clientHeight-float.offsetHeight-5)+"px";
      }
    }
    const obs=new ResizeObserver(()=>plot());
    function nearest(e,l){
      const rect=l.box.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top;
      let best=e.pointerType==="touch"?14:7,hit=-1;
      for(const [i,coords] of l.points){
        for(let j=0;j<coords.length;j++){
          const [x1,y1]=coords[j], [x2,y2]=coords[j+1]||coords[j];
          if(x<x1-best||x>x2+best)continue;
          const dx=x2-x1,dy=y2-y1,k=clamp(((x-x1)*dx+(y-y1)*dy)/(dx*dx+dy*dy||1),0,1);
          const d=Math.hypot(x-x1-dx*k,y-y1-dy*k);
          if(d<=best){best=d;hit=i}
        }
      }
      return hit;
    }
    app.addEventListener("click",e=>{
      const k=e.target.closest("[data-op]")?.dataset.op;if(!k)return;
      if(k==="params")return convert();
      if(k==="measure"){
        measure.enabled=!measure.enabled;
        st.lock=false;
        lastTap=null;
      }
      if(k==="side"||k==="config")st.panel=st.panel===k?"":k;
      if(k==="pin")st.pin=!st.pin;
      if(k.startsWith("fold")){const n=+k.slice(4);st.fold[n]=!st.fold[n]}
      if(k.startsWith("key")){st.focus=+k.slice(3);st.lock=false}
      if(k==="fit"){st.tiled=false;fit(extent(st.sel))}
      if(k==="tile"){st.tiled=true;st.ranges={};st.lock=false}
      hover=false;render();
    });
    app.addEventListener("change",e=>{
      if(e.target.closest(".measure-panel"))return;
      const t=e.target,d=t.dataset;
      if("channel" in d||"set" in d){
        const ids="channel" in d?[+d.channel]:+d.set===2?all:+d.set===0?all.slice(0,6):all.slice(6);
        st.sel=all.filter(i=>ids.includes(i)?t.checked:st.sel.includes(i));
        fit(extent(st.sel));
      }
      if("dots" in d)st.dots[+d.dots]=t.checked;
      if("group" in d){st.group[+d.group]=+t.value;st.ranges={}}
      if("color" in d)st.colors[+d.color]=t.value;
      if("mode" in d){
        const i=+d.mode;
        if(t.value==="工程值"){
          t.value=st.modes[i]; // Stage the selection until confirmation, including Escape.
          return convert(i);
        }
        st.modes[i]=t.value;
        delete st.ranges[st.group[i]];
      }else st.lock=false;
      hover=false;render();
    });
    const frac=(e,box)=>clamp((e.clientX-box.getBoundingClientRect().left)/box.clientWidth,0,1);
    const locate=(e,box)=>{
      const t=st.lo+frac(e,box)*(st.hi-st.lo);
      const unit=st.sel.some(i=>i<6)&&t>=-300&&t<=99?1:10;
      return clamp(Math.round(t/unit)*unit,st.lo,st.hi);
    };
    let lastTap=null;
    app.addEventListener("pointerdown",e=>{
      if(e.target.closest(".yzone,.ruler,.measure-line,.measure-panel"))return;
      const box=e.target.closest(".plot,.overview");if(!box)return;
      const onPlot=view?.box===box;
      const hit=onPlot?nearest(e,view):-1;
      const group=st.group[hit>=0?hit:st.focus];
      drag={box,hit,group,start:frac(e,box),x:e.clientX,y:e.clientY,lo:st.lo,hi:st.hi,
        type:e.target.dataset.drag||(onPlot?"plot":"move"),range:view?.scales.get(group),moved:false};
      mouseY=e.clientY-current.getBoundingClientRect().top;
      box.setPointerCapture(e.pointerId);
    });
    app.addEventListener("pointermove",e=>{
      if(drag){
        const d=drag,delta=frac(e,d.box)-d.start,dy=e.clientY-d.y;
        if(Math.abs(e.clientX-d.x)+Math.abs(dy)<4&&!d.moved)return;
        d.moved=true;hover=false;
        const [start,end]=extent(st.sel),span=end-start;
        if(d.type==="lo")st.lo=clamp(Math.round(d.lo+delta*span),start,st.hi-30);
        else if(d.type==="hi")st.hi=clamp(Math.round(d.hi+delta*span),st.lo+30,end);
        else if(d.type==="plot"&&Math.abs(dy)>Math.abs(e.clientX-d.x)){
          const {low,high}=d.range,shift=clamp(dy/d.box.clientHeight,-.8,.8)*(high-low);
          st.ranges[d.group]={low:low+shift,high:high+shift};
        }
        else {const len=d.hi-d.lo;st.lo=clamp(Math.round(d.lo+delta*(d.type==="plot"?-len:span)),start,end-len);st.hi=st.lo+len}
        st.p=clamp(st.p,st.lo,st.hi);plot();return;
      }
      if(st.lock||measure.enabled)return;
      const box=!e.target.closest(".yzone")&&e.target.closest(".plot");if(box){mouseY=e.clientY-current.getBoundingClientRect().top;hover=true;st.p=locate(e,box);cursor()}
      else if(hover){hover=false;cursor()}
    });
    app.addEventListener("pointerleave",()=>{hover=false;if(!measure.enabled&&q(".cp"))cursor()});
    app.addEventListener("pointercancel",()=>{drag=null});
    app.addEventListener("pointerup",e=>{
      if(!drag)return;
      if(!drag.moved&&drag.type==="plot"){
        const again=lastTap&&lastTap.box===drag.box&&e.timeStamp-lastTap.t<450&&Math.hypot(e.clientX-lastTap.x,e.clientY-lastTap.y)<6;
        lastTap={box:drag.box,t:e.timeStamp,x:e.clientX,y:e.clientY};
        if(again&&st.sel.some(i=>i<6)){
          lastTap=null;drag=null;fit(overlap(st.sel));st.p=0;plot();return;
        }
        st.p=locate(e,drag.box);hover=false;
        if(drag.hit>=0){
          st.focus=drag.hit;st.lock=false;
          renderOverview();
          qa('.key button').forEach(b=>b.setAttribute("aria-pressed",String(b.dataset.op==="key"+st.focus)));
          plot();
        }else if(!measure.enabled)st.lock=!st.lock;
        if(st.panel==="side"&&!st.pin){st.panel="";render()}else if(!measure.enabled)cursor();
      }else if(!drag.moved){const [start,end]=extent(st.sel),span=st.hi-st.lo;st.lo=clamp(start+Math.round(drag.start*(end-start)-span/2),start,end-span);st.hi=st.lo+span;st.p=clamp(st.p,st.lo,st.hi);plot()}
      drag=null;
    });
    function zoomY(l,ratio,factor){
      const {low,high}=l.scales.get(l.group);
      const decimal=st.sel.some(i=>st.group[i]===l.group&&decimalMode(i));
      const bounds=amplitudeWindow({low,high},l.base,ratio,factor,st.tiled?defaults.size:1,
        decimal?Math.min(.01,(l.base.high-l.base.low)/100):1);
      if(Math.abs(bounds.high-high)+Math.abs(bounds.low-low)<1e-8)return false;
      if(Math.abs(bounds.high-l.base.high)<1e-7&&Math.abs(bounds.low-l.base.low)<1e-7)delete st.ranges[l.group];
      else st.ranges[l.group]=bounds;
      return true;
    }
    function zoomX(ratio,factor){
      const [left,right]=timeWindow(st.sel,st.lo,st.hi,ratio,factor);
      if(left===st.lo && right===st.hi)return false;
      st.lo=left;
      st.hi=right;
      st.p=clamp(st.p,st.lo,st.hi);
      return true;
    }
    app.addEventListener("wheel",e=>{
      if(!view||e.ctrlKey||e.metaKey||drag||!e.deltaY)return;
      const box=e.target.closest(".yzone,.ruler,.plot");
      if(!box)return;
      const l=view.zone===box?view:null;
      const delta=e.deltaY*(e.deltaMode===1?32:e.deltaMode===2?100:1);
      const factor=Math.pow(1.25,clamp(delta/100,-1,1));
      if(l||box.matches(".ruler"))e.preventDefault();
      let updated;
      if(l){
        const r=l.box.getBoundingClientRect();
        updated=zoomY(l,clamp((e.clientY-r.top)/r.height,0,1),factor);
      }else updated=zoomX(frac(e,box),factor);
      if(!updated)return;
      e.preventDefault();
      if(!box.matches(".plot"))hover=false;
      plot();
    },{passive:false});
    app.addEventListener("dblclick",e=>{
      const zone=e.target.closest(".yzone,.ruler");if(!zone)return;
      if(view?.zone===zone)delete st.ranges[view.group];
      else [st.lo,st.hi]=extent(st.sel);
      hover=false;plot();
    });
    render();
    return () => obs.disconnect();
  }

  return {mount, recordInfo, recordPicker, initial, step, timeAt, sampleAt, pointNumber, pointRulers, extent, overlap, timeWindow, amplitudeWindow, canvasScales, displayValue};
})();
if (typeof module !== "undefined") module.exports = BboxScope;
