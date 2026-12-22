"use strict";

// Ticks and channel indices follow BboxScope. Endpoints must match real samples;
// interval statistics use every available sample in the closed interval.
const BboxMeasure = (() => {
  const clamp = (x,lo,hi) => Math.max(lo,Math.min(x,hi));
  const letters = ["A","B"];
  const ms = t => (t/5).toFixed(1)+" ms";
  const fmt = x => x == null ? "—" : String(+x.toFixed(3));

  // Shared horizontal cursors are fractions of the plot height from the bottom.
  // Use the same full-canvas scales as the traces, including tiled offsets and zoom.
  function levelReadings(levels,{low,high}){
    const [a,b]=levels.map(f=>low+f*(high-low));
    return [a,b,b-a];
  }

  function readings(scope,get,i,a,b) {
    const sample = t => {
      const p = scope.sampleAt(i,t);
      return p===null ? null : get(i,p);
    };
    const A=sample(a), B=sample(b);
    const out=[A,B,A===null||B===null ? null : B-A];
    const dt=scope.step(i);
    const first=Math.max(0,300+Math.ceil(Math.min(a,b)/dt));
    const last=Math.min(399,300+Math.floor(Math.max(a,b)/dt));
    if(first>last)return [...out,null,null,null,null,null];
    let sum=0,squares=0,min=Infinity,max=-Infinity;
    for(let p=first;p<=last;p++){
      const v=get(i,p);
      sum+=v;squares+=v*v;
      min=Math.min(min,v);max=Math.max(max,v);
    }
    const n=last-first+1;
    return [...out,sum/n,Math.sqrt(squares/n),min,max,max-min];
  }

  function move(pair,index,target,locked,lo,hi){
    if(!locked) return pair.map((x,k)=>k===index?clamp(target,lo,hi):x);
    // Clamp a single shared translation, including when B is left of A.
    const delta=clamp(target-pair[index],lo-Math.min(...pair),hi-Math.max(...pair));
    return pair.map(x=>x+delta);
  }

  function startTimes(sel,lo,hi){
    const fast=sel.some(i=>i<6),slow=sel.some(i=>i>=6);
    // Prefer positions common to both loops when the viewport permits.
    if(fast && slow && Math.min(hi,90)-Math.max(lo,-300)>=30){
      const l=Math.ceil(Math.max(-300,lo)/10), h=Math.floor(Math.min(90,hi)/10);
      return [.46,.81].map(f=>10*Math.round(l+(h-l)*f));
    }
    const unit=fast && lo>=-300 && hi<=99 ? 1 : 10;
    const l=Math.ceil(lo/unit), h=Math.floor(hi/unit);
    return [185/399,315/399].map(f=>unit*Math.round(l+f*(h-l)));
  }

  // Work from the pointer-down rectangle so a clipped edge never drifts.
  function resizeFrame(rect,edge,dx,dy,bounds,minWidth,minHeight){
    let {x,y,width,height}=rect;
    const right=x+width,bottom=y+height;
    if(edge.includes("w")){
      x=clamp(x+dx,0,right-Math.min(width,minWidth));
      width=right-x;
    }else if(edge.includes("e")){
      width=clamp(width+dx,Math.min(width,minWidth),bounds.width-x);
    }
    if(edge.includes("n")){
      y=clamp(y+dy,0,bottom-Math.min(height,minHeight));
      height=bottom-y;
    }else if(edge.includes("s")){
      height=clamp(height+dy,Math.min(height,minHeight),bounds.height-y);
    }
    return {x,y,width,height};
  }

  function create({app,st,names,get,icon,render,unit,label,format,scope}){
    const q=s=>app.querySelector(s);
    let horizontal=false, locked=false, times=null, levels=null, view;
    let drag=null, frame=null, domain;
    const api={enabled:false,panel,draw};
    const labels=["名称","A","B","B − A","平均值","均方根","最小值","最大值","最大值 − 最小值"];
    const activePair=()=>horizontal?levels:times;

    function panel(){
      drag=null;
      return `<section class="measure-panel${horizontal?" horizontal":""}" aria-label="游标信息">
        <div class="measure-body">
        <div class="measure-head" title="拖动标题栏移动，双击恢复默认大小和位置">${icon("measure")}游标信息
          <button type="button" class="measure-reset" title="在当前视图重新放置游标并解除锁定">复位游标</button>
          <button type="button" class="measure-close" data-op="measure" aria-label="关闭游标信息"><svg class="ic" viewBox="0 0 24 24"><path d="M5 5l14 14M5 19 19 5"/></svg></button>
        </div>
        <div class="measure-options">
          <label><input type="radio" name="measure-axis" value="time" ${horizontal?"":"checked"}>垂直</label>
          <label><input type="radio" name="measure-axis" value="level" ${horizontal?"checked":""}>水平</label>
          <div class="measure-summary"></div>
          <label><input class="measure-lock" type="checkbox" ${locked?"checked":""}>锁定 A 和 B 之间的距离</label>
        </div>
        <div class="measure-grid"><table aria-label="${horizontal?"各通道水平游标读数":"双游标区间统计"}">
          <thead><tr>${labels.slice(0,horizontal?4:9).map(s=>`<th>${s}</th>`).join("")}</tr></thead>
          <tbody></tbody></table></div>
        </div>
        ${["n","s","w","e","nw","ne","sw","se"].map(edge=>
          `<i class="measure-edge" data-edge="${edge}" aria-hidden="true" title="拖动调整窗口大小"></i>`).join("")}
      </section>`;
    }

    function resetLevels(){
      const groups=[...view.scales.keys()];
      const n=st.tiled?groups.length:1, row=st.tiled?groups.indexOf(view.group):0;
      levels=[.65,.35].map(f=>1-(row+f)/n);
    }

    function draw(nextView){
      view=nextView;
      const [lo,hi]=scope.extent(st.sel);
      const slowOnly=st.sel.every(i=>i>=6);
      if(!times || times.some(t=>t<lo||t>hi||(slowOnly && t%10))){
        times=startTimes(st.sel,st.lo,st.hi);
        if(!horizontal)locked=false;
      }
      if(horizontal && !levels)resetLevels();
      q(".measure-lock").checked=locked;
      domain=horizontal?[0,1]:[st.lo,st.hi];
      if(!q(".measure-line")){
        view.box.insertAdjacentHTML("beforeend",letters.map((letter,k)=>
          `<button type="button" class="measure-line ${horizontal?"level":"time"}" data-index="${k}" aria-label="游标 ${letter}" title="拖动游标 ${letter}，方向键微调"><span>${letter}</span></button>`).join(""));
      }
      refresh();
      placePanel();
    }

    function minimumPanelHeight(){
      return q(".measure-head").offsetHeight+q(".measure-options").offsetHeight+(horizontal?52:76);
    }

    function placePanel(){
      const win=q(".measure-panel"), bank=q(".bank");
      win.classList.toggle("positioned",!!frame);
      win.classList.toggle("sized",!!frame?.width);
      if(!frame){
        win.removeAttribute("style");
        return;
      }
      const bounds=bank.getBoundingClientRect();
      if(frame.width){
        win.style.width=Math.min(frame.width,bounds.width)+"px";
        // Leave space for the table even when the option bar wraps.
        win.style.height=Math.min(bounds.height,Math.max(minimumPanelHeight(),frame.height))+"px";
      }
      const {width,height}=win.getBoundingClientRect();
      win.style.left=clamp(frame.x,0,bounds.width-width)+"px";
      // A narrower corner drag can wrap the controls mid-drag. Keep the bottom fixed.
      if(drag?.edge?.includes("n")){
        frame.y=drag.rect.y+drag.rect.height-height;
        frame.height=height;
      }
      win.style.top=clamp(frame.y,0,bounds.height-height)+"px";
    }

    function refresh(){
      const [lo,hi]=domain;
      const positions=activePair().map(v=>horizontal?1-v:(v-lo)/(hi-lo));
      const size=horizontal?view.box.clientHeight:view.box.clientWidth;
      const close=Math.abs(clamp(positions[0],0,1)-clamp(positions[1],0,1))*size<29;
      positions.forEach((f,k)=>{
        const line=q(`.measure-line[data-index="${k}"]`);
        line.style[horizontal?"top":"left"]=100*clamp(f,0,1)+"%";
        const arrow=f<0?(horizontal?"↑":"←"):f>1?(horizontal?"↓":"→"):"";
        line.classList.toggle("outside",!!arrow);
        line.classList.toggle("split",close);
        line.firstChild.textContent=letters[k]+arrow;
      });
      if(!horizontal)drawLabels(positions,close);
      const point=t=>st.sel.some(i=>i<6)&&st.sel.some(i=>i>=6)
        ? `快 ${scope.pointNumber(0,t)} / 慢 ${scope.pointNumber(6,t)}`
        : `第 ${scope.pointNumber(st.sel[0],t)} 点`;
      const amplitudes=i=>levelReadings(levels,view.scales.get(st.group[i]));
      const [a,b]=horizontal?amplitudes(st.focus):times;
      const suffix=unit(st.focus)?" "+unit(st.focus):"";
      const shown=(i,value,delta=false)=>{
        const str=unit(i) ? String(format(i,value)) : fmt(value);
        return delta&&Number(str)>0?"+"+str:str;
      };
      const diff=horizontal?shown(st.focus,b-a,true)+suffix:ms(b-a);
      const focus=horizontal?`<span class="axis-name">纵轴 · ${names[st.focus]}</span>`:"";
      q(".measure-summary").innerHTML=focus+[a,b].map((v,k)=>
        `<span class="measure-${letters[k]}"><b>${letters[k]}</b>${horizontal?shown(st.focus,v)+suffix:point(v)}</span>`).join("")+
        `<strong>${horizontal?"B − A":"Δt"} = ${diff}</strong>`;
      q(".point").innerHTML=(horizontal?names[st.focus]+" 幅值差":"时间差")+`　<strong>${diff}</strong>`;
      const cells=values=>values.map(v=>`<td>${v}</td>`).join("");
      let rows=horizontal?"":`<tr class="measure-clock">${cells(["相对时间",ms(a),ms(b),diff,...Array(5).fill("—")])}</tr>`;
      for(const i of st.sel){
        const data=horizontal?amplitudes(i):readings(scope,get,i,a,b);
        const values=data.map((v,j)=>
          v===null?"—":j===3||j===4?v.toFixed(2):shown(i,v,j===2));
        const mode=label(i)?" · "+label(i):"";
        rows+=`<tr${horizontal&&i===st.focus?' aria-current="true"':''}><td><i class="swatch" style="--color:${st.colors[i]}"></i>${names[i]}${mode}</td>${cells(values)}</tr>`;
      }
      q(".measure-grid tbody").innerHTML=rows;
    }

    function drawLabels(positions,close){
      for(const row of app.querySelectorAll(".sample-row")){
        for(const tag of row.querySelectorAll(".measure-tag"))tag.remove();
        const visible=positions.map((v,k)=>({v,k})).filter(({v})=>v>=0&&v<=1);
        const combined=close&&visible.length===2;
        for(const tick of row.querySelectorAll(".x")){
          const pos=parseFloat(tick.style.left)/100;
          tick.style.visibility=visible.some(({v})=>Math.abs(pos-v)*row.clientWidth<(combined?49:30))?"hidden":"";
        }
        for(const {v,k} of visible){
          const tag=document.createElement("span");
          tag.className="measure-tag";
          tag.dataset.index=k;
          const x=combined?clamp((positions[0]+positions[1])*row.clientWidth/2,34,row.clientWidth-34)+(k?17:-17):v*row.clientWidth;
          tag.style.left=x+"px";
          tag.textContent=scope.pointNumber(+row.dataset.loop,times[k]);
          row.append(tag);
        }
      }
    }

    function adjust(k,value){
      if(horizontal){
        levels=move(levels,k,value,locked,0,1);
      }else{
        const unit=st.sel.some(i=>i<6)&&value>=-300&&value<=99 ? 1 : 10;
        times=move(times,k,Math.round(value/unit)*unit,locked,...scope.extent(st.sel));
      }
      refresh();
    }

    app.addEventListener("change",e=>{
      if(e.target.matches(".measure-lock"))locked=e.target.checked;
      else if(e.target.name==="measure-axis"){
        horizontal=e.target.value==="level";
        locked=false;
        render();
      }
    });
    app.addEventListener("click",e=>{
      if(!e.target.closest(".measure-reset"))return;
      if(horizontal)levels=null;
      else times=null;
      locked=false;
      draw(view);
    });
    app.addEventListener("dblclick",e=>{
      if(e.target.closest(".measure-head")&&!e.target.closest("button")){
        frame=null;placePanel();
      }
    });
    app.addEventListener("keydown",e=>{
      if(!e.target.matches(".measure-line"))return;
      const sign=({ArrowLeft:-1,ArrowRight:1,ArrowUp:1,ArrowDown:-1})[e.key];
      if(!sign)return;
      e.preventDefault();
      const k=+e.target.dataset.index, v=activePair()[k];
      let target=v;
      for(let n=0;n<(e.shiftKey?10:1);n++){
        if(horizontal)target+=sign/view.box.clientHeight;
        else if(st.sel.some(i=>i<6)&&target+sign>=-300&&target+sign<=99)target+=sign;
        else target=sign>0?(Math.floor(target/10)+1)*10:(Math.ceil(target/10)-1)*10;
      }
      adjust(k,target);
    });
    app.addEventListener("pointerdown",e=>{
      const line=e.target.closest(".measure-line");
      const head=e.target.closest(".measure-head");
      const edge=e.target.closest(".measure-edge");
      if(!e.isPrimary || e.button!==0 || (!line&&!edge&&(!head||e.target.closest("button"))))return;
      const target=line||edge||head;
      target.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,x:e.clientX,y:e.clientY,k:line?+line.dataset.index:null};
      if(!line){
        const bounds=q(".bank").getBoundingClientRect();
        const r=q(".measure-panel").getBoundingClientRect();
        drag.rect={x:r.x-bounds.x,y:r.y-bounds.y,width:r.width,height:r.height};
        drag.edge=edge?.dataset.edge;
        drag.bounds=bounds;
      }
    });
    app.addEventListener("pointermove",e=>{
      if(drag?.id!==e.pointerId)return;
      if(drag.k===null){
        const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
        if(drag.edge){
          frame=resizeFrame(drag.rect,drag.edge,dx,dy,drag.bounds,350,minimumPanelHeight());
        }else{
          frame={...frame,x:drag.rect.x+dx,y:drag.rect.y+dy};
        }
        placePanel();return;
      }
      const r=view.box.getBoundingClientRect();
      const f=horizontal?(r.bottom-e.clientY)/r.height:(e.clientX-r.left)/r.width;
      adjust(drag.k,domain[0]+clamp(f,0,1)*(domain[1]-domain[0]));
    });
    for(const name of ["pointerup","pointercancel","lostpointercapture"]){
      app.addEventListener(name,e=>{if(drag?.id===e.pointerId)drag=null});
    }
    return api;
  }
  return {create,readings,levelReadings,move,startTimes,resizeFrame};
})();
if(typeof module!=="undefined")module.exports=BboxMeasure;
