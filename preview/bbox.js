"use strict";

const Bbox = (() => {
  const names = ["R相输入电流","T相输入电流","U相输出电流","V相输出电流","id给定","iq给定",
    "R相输入电压","S相输入电压","T相输入电压","U相输出电压","V相输出电压","W相输出电压",
    "瞬时给定频率","反馈频率","母线电压最大值","输入功率","输出电流最大值","输出功率","磁链反馈","编码器速度"];
  const fields = ["个数", ...[1,2,3,4].flatMap(i => ["故障"+i,"子码"+i,"等级"+i]),
    "反馈频率","输出电流","输出电压","输入电流","输入电压","变频器故障","DI：1-16","DI：17-26",
    "PLC：X00-X17","DO：1-16","DO：17-32","DO：33-34","PLC：Y0-Y17"];
  const code = i => "C0-" + String(i).padStart(2,"0");
  function parse(text, name) {
    const lines = text.trim().split(/\r\n?|\n/);
    if (lines.length < 3 || lines.length > 22) throw Error("完整黑匣子应有 22 行，实际 " + lines.length + " 行");
    const stamps = [];
    const rows = lines.map((line, i) => {
      const cells = line.trim().replace(/,$/,"").split(",").map(v => v.trim());
      if (i >= 2) {
        const stamp = cells.shift();
        if (!/^\d{8} \d{2}:\d{2}:\d{2}:\d{1,3}$/.test(stamp)) throw Error("第 " + (i+1) + " 行时间戳格式错误");
        stamps.push(stamp);
      }
      const count = [40,26][i] ?? 400;
      if (cells.length !== count) throw Error("第 " + (i+1) + " 行应有 " + count + " 个值，实际 " + cells.length);
      return cells.map((v,j) => {
        if (!/^\d+$/.test(v) || +v > 65535) throw Error("第 " + (i+1) + " 行第 " + (j+1) + " 个数据超出 0～65535 或为空");
        return i >= 2 && +v > 32767 ? +v - 65536 : +v;
      });
    });
    const waves = rows.slice(2);
    const warning = waves.length === names.length ? "" :
      `记录不完整，仅读到 ${waves.length}/20 行波形。通道名称按文件从首通道连续写入推定，缺失位置无法确认。请对照原始记录，未补零。`;
    return {name, config:rows[0], fault:rows[1], waves, stamps, warning};
  }
  function csv(record) {
    const rows = [["功能码","配置项","原值"]];
    record.config.forEach((v,i) => rows.push([code(i),"通道"+(i%20+1)+(i<20?"信号源选择":"采样间隔设定"),v]));
    rows.push([],["多级故障信息"],fields,record.fault);
    if (record.warning) rows.push([],["提示",record.warning]);
    record.waves.forEach((wave,i) => {
      if (i===0 || i===6) rows.push([],[i?"慢环":"快环","行首时间戳",...wave.map((_,j)=>j+1)]);
      rows.push([names[i],record.stamps[i],...wave]);
    });
    return "\uFEFF"+rows.map(row=>row.join(",")).join("\r\n");
  }

  function mount(root, records) {
    root.innerHTML = '<div class="bb-head"><select aria-label="黑匣子记录"></select><button class="button">导出处理结果 CSV</button></div><div class="bb-body"></div>';
    if (!records.length) {
      root.textContent = "请导入 bboxinfo 中的单个 CSV、文件夹或包含该目录的 ZIP。";
      return;
    }
    const pick = root.querySelector("select"), body = root.querySelector(".bb-body");
    records.forEach((r,i) => pick.add(new Option(r.name,i)));
    root.querySelector("button").onclick = () => {
      const record = records[pick.selectedIndex], a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv(record)],{type:"text/csv;charset=utf-8"}));
      a.download = record.name.split(/[\\/]/).pop().replace(/\.csv$/i,"")+" 处理结果.csv";
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),10000);
    };
    function draw() {
      const {config, fault, waves, stamps, warning} = records[pick.selectedIndex];
      const faults = Array.from({length:Math.min(4,fault[0])},(_,i) =>
        "故障 "+fault[1+i*3]+"　子码 "+fault[2+i*3]+"　等级 "+fault[3+i*3]);
      body.innerHTML = `${warning ? `<div role="alert" class="bb-alert"><b>${warning}</b></div>` : ""}
        <div class="bb-alert"><b>多级故障 · ${fault[0]} 条</b>${faults.map(x=>"<span>"+x+"</span>").join("")}</div>
        <details><summary>多级故障信息（26 项）</summary><div class="bb-grid">${fields.map((k,i)=>`<div>${k}<b>${fault[i]}</b></div>`).join("")}</div></details>
        <details><summary>黑匣子配置数据（40 项）</summary><div class="bb-grid">${config.map((v,i)=>`<div>${code(i)}　通道${i%20+1}${i<20?"信号源选择":"采样间隔设定"}<b>${v}</b></div>`).join("")}</div></details>
        <div class="bb-controls"><select aria-label="显示波形"><option>全部通道</option><option>快环</option><option>慢环</option></select>
        <label>采样点 <input type="range" min="1" max="400" value="1"></label><output></output>
        <select aria-label="显示范围"><option value="400">全程 400 点</option><option value="101">局部 101 点</option><option value="41">局部 41 点</option></select>
        <small>各通道独立纵轴 · 点击波形定位 · 按点号对照</small></div>
        <div class="bb-plots"></div>`;
      const plots=body.querySelector(".bb-plots"), slider=body.querySelector("input"), mode=body.querySelector("select");
      const zoom=body.querySelector('[aria-label="显示范围"]');
      mode.options[2].disabled = waves.length <= 6;
      let start=0, span=399;
      function locate() {
        const p=Number(slider.value)-1;
        if (p<start || p>start+span) return plot();
        body.querySelector("output").textContent=(p+1)+" / 400";
        plots.style.setProperty("--cursor",100*(p-start)/span+"%");
        plots.querySelectorAll(".bb-lane").forEach(el=>{
          el.querySelector("strong").textContent=waves[el.dataset.channel][p];
        });
      }
      function plot() {
        span=Number(zoom.value)-1;
        start=Math.max(0,Math.min(399-span,Number(slider.value)-1-Math.floor(span/2)));
        const ticks=[0,1,2,3,4].map(k=>"<span>"+(start+1+Math.floor(k*span/4))+"</span>").join("");
        plots.replaceChildren();
        waves.forEach((wave,i)=>{
          if ((mode.selectedIndex===1 && i>=6)||(mode.selectedIndex===2 && i<6)) return;
          if (i===0 || i===6) {
            const header=document.createElement("h3");
            const label = i ? "慢环数据" : "快环数据";
            const count = i ? waves.length - 6 : Math.min(waves.length,6);
            header.textContent = `${label} · ${count} 通道${warning ? "（按行序推定）" : ""}`;
            plots.append(header);
          }
          const visible=wave.slice(start,start+span+1);
          const lo=Math.min(...visible),hi=Math.max(...visible);
          const y=v=>lo===hi?50:92-84*(v-lo)/(hi-lo);
          const points=visible.map((v,j)=>j+","+y(v).toFixed(2)).join(" ");
          const el=document.createElement("div");
          el.className="bb-lane";
          el.dataset.channel=i;
          el.style.setProperty("--ink",["#00796d","#3159b3","#b54d1b"][i%3]);
          el.innerHTML=`<div><b>${names[i]}</b><strong></strong><small>范围　${lo} ～ ${hi}</small></div>
            <div class="bb-wave"><svg viewBox="0 0 ${span} 100" preserveAspectRatio="none" aria-label="${names[i]}">
            ${lo<0&&hi>0?`<path d="M0 ${y(0)} H${span}" stroke="#a7baba" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>`:""}
            <polyline points="${points}" fill="none" stroke="var(--ink)" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>
            <div class="bb-axis">${ticks}</div></div>`;
          el.title="行首时间戳 "+stamps[i];
          el.querySelector(".bb-wave").onclick=e=>{
            const rect=e.currentTarget.getBoundingClientRect();
            slider.value=start+1+Math.round(span*(e.clientX-rect.left)/rect.width);
            locate();
          };
          plots.append(el);
        });
        locate();
      }
      slider.oninput=locate;
      mode.onchange=plot;
      zoom.onchange=plot;
      plot();
    }
    pick.onchange=draw;
    draw();
  }
  return {parse,mount,csv};
})();
if (typeof module !== "undefined") module.exports=Bbox;
