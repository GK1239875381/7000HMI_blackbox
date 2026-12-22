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

  // Generated entirely in memory. Keep site records out of the standalone build.
  function demo() {
    const waves = names.map((_,i) => Array.from({length:400}, (_,p) => {
      const t = BboxScope.timeAt(i,p) / 5;
      const after = Math.max(0,t);
      const decay = Math.exp(-after / (i < 6 ? 4 : 38));
      const phase = 2*Math.PI*(t/20 + (i%3)/3);
      if (i < 4) {
        const surge = 1 + .6*Math.exp(-((t+1)**2)/5);
        return Math.round((i<2 ? 1200 : 840)*Math.sin(phase+i*.4)*decay*surge);
      }
      if (i < 6) return Math.round((i===4 ? 240 : 690+45*Math.cos(t/5))*decay);
      if (i < 12) return Math.round(3200*Math.sin(phase)*(i<9 ? 1 : decay));
      return Math.round([5000,4970,6210,1600,1250,1480,3300,980][i-12]*decay);
    }));
    return {
      name:"模拟样例 · 快慢环故障波形", warning:"", waves,
      stamps:names.map(()=>"模拟"), config:Array(40).fill(0),
      fault:[1,4,0,2,...Array(22).fill(0)]
    };
  }

  const disposers = new WeakMap();
  function mount(root, records, options = {}) {
    disposers.get(root)?.();
    disposers.delete(root);
    if (!records.length) {
      root.innerHTML = '<div class="empty">请导入 bboxinfo 中的 CSV、文件夹或包含该目录的 ZIP。</div>';
      return;
    }
    root.innerHTML = `
      <div class="bb-warning" role="alert" hidden></div>
      <div class="bb-body"></div>
      <div class="bb-actions">
        <strong></strong>
        <span class="bb-faults"></span>
        <button type="button" class="button">导出处理结果 CSV</button>
      </div>
      <details><summary>多级故障信息（26 项）</summary><div class="bb-grid"></div></details>
      <details><summary>黑匣子配置数据（40 项）</summary><div class="bb-grid"></div></details>`;
    const session = BboxEngineering.createSession(options);
    const pick = document.createElement("select");
    pick.setAttribute("aria-label","黑匣子记录");
    records.forEach((record,i) => pick.add(new Option(record.name, i)));
    const warning = root.querySelector(".bb-warning");
    const [faultGrid, configGrid] = root.querySelectorAll(".bb-grid");

    function draw() {
      const record = records[pick.selectedIndex];
      const {config, fault} = record;
      pick.title = record.name;
      warning.hidden = !record.warning;
      warning.textContent = record.warning;
      root.querySelector(".bb-actions strong").textContent = "多级故障 · " + fault[0] + " 条";
      root.querySelector(".bb-faults").textContent = Array.from({length:Math.min(4,fault[0])},(_,i) =>
        "故障 " + fault[1+i*3] + "　子码 " + fault[2+i*3] + "　等级 " + fault[3+i*3]).join("　 /　 ");
      faultGrid.innerHTML = fields.map((k,i)=>`<div>${k}<b>${fault[i]}</b></div>`).join("");
      configGrid.innerHTML = config.map((v,i)=>`<div>${code(i)}　通道${i%20+1}${i<20?"信号源选择":"采样间隔设定"}<b>${v}</b></div>`).join("");
      disposers.get(root)?.();
      disposers.set(root, BboxScope.mount(root.querySelector(".bb-body"),record,names,pick,session));
    }

    root.querySelector(".bb-actions button").onclick = () => {
      const record = records[pick.selectedIndex], a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv(record)],{type:"text/csv;charset=utf-8"}));
      a.download = record.name.split(/[\\/]/).pop().replace(/\.csv$/i,"")+" 处理结果.csv";
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),10000);
    };
    pick.onchange = event => {
      event.stopPropagation();
      draw();
    };
    draw();
  }
  return {parse,mount,csv,demo};
})();
if (typeof module !== "undefined") module.exports=Bbox;
