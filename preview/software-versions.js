"use strict";

function hmiPhotoCanvas(image) {
  const source = document.createElement("canvas");
  const scale = Math.min(1, 2300 / Math.max(image.naturalWidth, image.naturalHeight));
  source.width = Math.max(1, Math.round(image.naturalWidth * scale));
  source.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const sourceContext = source.getContext("2d", { willReadFrequently: true });
  sourceContext.imageSmoothingQuality = "high";
  sourceContext.drawImage(image, 0, 0, source.width, source.height);
  return source;
}

function prepareSoftwareVersionPhoto(image, enhance = false) {
  const source = hmiPhotoCanvas(image);
  const { width, height } = source;
  const pixels = source.getContext("2d").getImageData(0, 0, width, height).data;
  function isScreen(x, y) {
    const index = (y * width + x) * 4;
    const red = pixels[index];
    const green = pixels[index + 1];
    const blue = pixels[index + 2];
    return Math.min(red, green, blue) > 145 && Math.max(red, green, blue) - Math.min(red, green, blue) < 50;
  }
  function longestRun(length, qualifies) {
    let best = [0, 0];
    let start = 0;
    for (let position = 0; position <= length; position += 3) {
      if (position < length - 3 && qualifies(position)) continue;
      if (position - start > best[1] - best[0]) best = [start, position];
      start = position + 3;
    }
    return best;
  }
  const [top, bottom] = longestRun(height, y => {
    let count = 0;
    for (let index = 0; index < 36; index++) {
      count += isScreen(Math.floor(width * (0.18 + 0.62 * index / 35)), y);
    }
    return count >= 27;
  });
  const [left, right] = longestRun(width, x => {
    let count = 0;
    for (let index = 0; index < 24; index++) {
      count += isScreen(x, Math.floor(top + (bottom - top) * (0.23 + 0.62 * index / 23)));
    }
    return count >= 16;
  });
  const canvas = document.createElement("canvas");
  const screenFound = bottom - top >= height * 0.28 && right - left >= width * 0.5;
  const x = screenFound ? Math.max(0, left - 9) : 0;
  const y = screenFound ? Math.max(0, top - 10) : 0;
  canvas.width = (screenFound ? Math.min(width, right + 9) : width) - x;
  canvas.height = (screenFound ? Math.min(height, bottom + 10) : height) - y;
  // Keep grayscale sampling on the same readback path as the source canvas.
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.filter = enhance ? "grayscale(1) contrast(1.65)" : "grayscale(1)";
  context.drawImage(source, -x, -y);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Unable to prepare version photo")), "image/png");
  });
}

const softwareGroupNames = { main: "主控", units: "单元", options: "选配" };
const softwareVersionFormat = /^\d{1,5}(?:\.\d{1,5}){1,4}(?:-\d{1,5}(?:\.\d{1,5}){1,4})?$/;
const softwareUnitFormat = /^[ABC][1-9]\d?$/;

function parseSoftwareVersionPhoto({ words: tsv }) {
  const page = tsv.split("\n").find(row => row.startsWith("1\t"));
  const width = Number(page?.split("\t")[8]);
  return parseSoftwareVersionWords(tesseractWords(tsv), width);
}

function parseSoftwareVersionWords(words, width) {
  const center = word => word.y + word.height / 2;
  // Some panels print a label and its version in one detected line.
  const inlineVersion = /^([ABC][1-9]\d?单元|设备版本|采样板|ARM407|ARM|DSP|FPGA|HMI|PLC)[:：]?(\d+[.][\d.-]+)$/i;
  const versions = words.filter(word => /^[\dOUD.,-]{3,30}$/i.test(word.text) && /[.,]/.test(word.text));
  const closestVersion = word => {
    const nearby = versions.filter(version => version.x - word.x > width * 0.07 && version.x - word.x < width * 0.32
      && Math.abs(center(version) - center(word)) <= Math.max(word.height, version.height) * 0.72);
    return nearby.sort((a, b) => a.x - b.x)[0];
  };
  const labels = { 设备版本: "device", ARM: "arm", ARM407: "arm407", DSP: "dsp", FPGA: "fpga", FPOA: "fpga", HMI: "hmi",
    PLC: "plc", "PL(": "plc", 采样板: "sampling" };
  const fixed = new Map();
  const unitReads = new Map();
  for (const word of words) {
    const neighbors = words.filter(other => other.x >= word.x && other.x < word.x + width * 0.095
      && Math.abs(center(word) - center(other)) <= Math.max(word.height, other.height) * 0.4)
      .sort((a, b) => a.x - b.x);
    const inline = word.text.replace(/\s+/g, "").match(inlineVersion);
    const phrase = inline?.[1] ?? neighbors.map(other => other.text).join("").replace(/\s+/g, "");
    const labelText = inline?.[1] ?? word.text;
    const candidate = inline ? { ...word, text: inline[2] } : closestVersion(word);
    if (!candidate) continue;
    const unit = phrase.match(/^([ABC])([1-9]\d?|[Il])单元/i);
    if (unit) {
      const id = unit[1].toUpperCase() + unit[2].replace(/[Il]/gi, "1");
      unitReads.set(id, candidate);
      continue;
    }
    const label = Object.hasOwn(labels, labelText.toUpperCase()) ? labels[labelText.toUpperCase()]
      : Object.hasOwn(labels, phrase) ? labels[phrase] : null;
    if (label && !fixed.has(label)) fixed.set(label, candidate);
  }
  if (unitReads.size >= 2 || (unitReads.size && /单\s*元\s*编\s*号/.test(words.map(word => word.text).join("").replace(/[^\u3400-\u9fff]/g, "")))) {
    return { group: "units", reads: unitReads };
  }
  const isMain = ["device", "dsp", "hmi"].some(key => fixed.has(key));
  const isOptions = ["plc", "sampling", "arm407"].some(key => fixed.has(key));
  if (isMain === isOptions) return { group: null, reads: new Map() };
  if (isMain) return { group: "main", reads: new Map([...fixed].filter(([key]) => key !== "arm407")) };
  if (fixed.has("arm") && !fixed.has("arm407")) fixed.set("arm407", fixed.get("arm"));
  return { group: "options", reads: new Map([...fixed].filter(([key]) => key !== "arm" && key !== "fpga")) };
}

function clearVersion(word) {
  return word.confidence >= 65 && softwareVersionFormat.test(word.text) ? word.text : null;
}

async function retrySoftwareVersionCells(photo, entries, signal) {
  const image = await createImageBitmap(await photo);
  const canvas = document.createElement("canvas");
  const rowHeight = 80;
  canvas.width = 220;
  canvas.height = entries.length * rowHeight + 10;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  entries.forEach(([, word], index) => {
    const padding = Math.round(word.height * 0.6);
    const x = Math.max(0, word.x - Math.round(word.height * 0.8));
    const y = Math.max(0, word.y - padding);
    const width = Math.min(image.width - x, word.width + Math.round(word.height * 2.4));
    const height = Math.min(image.height - y, word.height + padding * 2);
    context.drawImage(image, x, y, width, height, 15, index * rowHeight + 7, 185, 68);
  });
  image.close();
  const stitched = new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  const { words } = await recognizeSupplementalText(stitched, signal, { whitelist: "0123456789.-" });
  const values = new Map();
  for (const word of tesseractWords(words)) {
    const index = Math.floor((word.y + word.height / 2) / rowHeight);
    if (entries[index] && clearVersion(word)) values.set(entries[index][0], word.text);
  }
  return values;
}

async function readSupplementalVersions(image, signal, secondaryPhoto) {
  const primary = parseSoftwareVersionPhoto(await recognizeSupplementalText(prepareSoftwareVersionPhoto(image, true), signal));
  const values = new Map([...primary.reads].flatMap(([key, word]) => clearVersion(word) ? [[key, word.text]] : []));
  const expected = { main: 5, options: 3, units: 10 }[primary.group];
  if (expected && values.size >= expected && values.size === primary.reads.size) {
    return { group: primary.group, values };
  }
  const secondary = parseSoftwareVersionPhoto(await recognizeSupplementalText(secondaryPhoto, signal, { pageMode: "11" }));
  const group = primary.group ?? secondary.group;
  if (secondary.group === group && group) {
    for (const [key, word] of secondary.reads) {
      if (clearVersion(word) && !values.has(key)) values.set(key, word.text);
    }
    if ([...secondary.reads.keys()].some(key => !values.has(key))) {
      const cells = [...secondary.reads].sort((a, b) => a[1].y - b[1].y);
      const recovered = await retrySoftwareVersionCells(secondaryPhoto, cells, signal);
      for (const [key, value] of recovered) {
        if (!values.has(key)) values.set(key, value);
      }
    }
  }
  return { group, values };
}

async function readSoftwareVersionPhoto(image, signal) {
  const photo = prepareSoftwareVersionPhoto(image);
  const tentative = new Map();
  return readPhotoWithOcr(photo, signal, {
    parse(lines, pixels) {
      const words = lines.map(line => ({ ...line, text: line.text.normalize("NFKC").trim() }));
      const { group, reads } = parseSoftwareVersionWords(words, pixels.width);
      const values = new Map();
      for (const [key, word] of reads) {
        if (!softwareVersionFormat.test(word.text)) continue;
        if (word.confidence >= 80) values.set(key, word.text);
        else if (word.confidence >= 60) tentative.set(key, word.text);
      }
      return { group, values };
    },
    needsReview: result => result.values.size < ({ main: 5, options: 3, units: 10 }[result.group] ?? 1),
    async supplement(primary) {
      const secondary = await readSupplementalVersions(image, signal, photo);
      if (!primary?.group) return secondary;
      if (!secondary.group) return primary;
      if (primary.group !== secondary.group) return { group: null, values: new Map() };
      for (const [key, value] of secondary.values) {
        const first = primary.values.get(key) ?? tentative.get(key);
        if (!first || first === value) primary.values.set(key, value);
        else primary.values.delete(key);
      }
      return primary;
    }
  });
}

function setupSoftwareVersions() {
  const fields = Array.from(document.querySelectorAll(".software-fields input"));
  const rows = byId("software-unit-rows");
  const summary = byId("software-units-summary");
  const form = byId("software-unit-form");
  const notice = byId("software-unit-notice");
  const manualFields = new Set();
  const manualUnits = new Map();
  let photoResults = [];

  function showUnitDifferences() {
    const entries = Array.from(rows.querySelectorAll("tr"), row => ({ row, version: row.querySelector("input").value.trim() }));
    const counts = new Map();
    for (const { version } of entries) {
      if (version) counts.set(version, (counts.get(version) ?? 0) + 1);
    }
    const count = entries.filter(entry => entry.version).length;
    const [common, occurrences = 0] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [];
    const majority = occurrences > count / 2;
    const differs = counts.size > 1;
    for (const { row, version } of entries) {
      const different = differs && Boolean(version) && (!majority || version !== common);
      row.classList.toggle("has-difference", different);
      row.querySelector(".unit-difference").textContent = different ? "版本不同" : "";
    }
    summary.classList.toggle("has-difference", differs);
    if (!count) summary.textContent = "暂未录入单元版本。可上传 HMI 各分页照片。";
    else if (!differs) summary.textContent = "已录入 " + count + " 个单元 · " + (count > 1 ? "版本一致 " : "") + common;
    else if (majority) summary.textContent = "常见版本 " + common + " · " + (count - occurrences) + " 个单元版本不同";
    else summary.textContent = count + " 个单元有 " + counts.size + " 种版本 · 无多数版本";
  }

  function renderVersions() {
    const versions = { main: new Map(), units: new Map(), options: new Map() };
    for (const { result } of photoResults) {
      if (!result?.group) continue;
      for (const [key, version] of result.values) versions[result.group].set(key, version);
    }
    for (const field of fields) {
      if (!manualFields.has(field)) field.value = versions.main.get(field.name) ?? versions.options.get(field.name) ?? "";
    }
    for (const [id, version] of manualUnits) {
      if (version === null) versions.units.delete(id);
      else versions.units.set(id, version);
    }
    const active = document.activeElement;
    const editing = rows.contains(active) && active instanceof HTMLInputElement;
    const caret = editing ? [active.selectionStart, active.selectionEnd] : null;
    const entries = [...versions.units].sort(([a], [b]) => Number(a.slice(1)) - Number(b.slice(1)) || a.localeCompare(b));
    let resumeEditing;
    rows.replaceChildren(...entries.map(([id, version]) => {
      const row = document.createElement("tr");
      const unit = row.insertCell();
      unit.textContent = id;
      const field = document.createElement("input");
      field.type = "text";
      field.autocomplete = "off";
      field.spellcheck = false;
      field.value = version;
      field.name = id;
      field.setAttribute("aria-label", id + " FPGA 版本");
      field.addEventListener("input", () => {
        manualUnits.set(id, field.value);
        showUnitDifferences();
      });
      if (editing && active.name === id) resumeEditing = field;
      row.insertCell().append(field);
      row.insertCell().className = "unit-difference";
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "photo-remove";
      remove.textContent = "移除";
      remove.setAttribute("aria-label", "移除单元 " + id);
      remove.addEventListener("click", () => {
        manualUnits.set(id, null);
        renderVersions();
        form.elements.unit.focus();
      });
      row.insertCell().append(remove);
      return row;
    }));
    byId("software-unit-table").hidden = !entries.length;
    if (resumeEditing) {
      resumeEditing.focus();
      resumeEditing.setSelectionRange(...caret);
    }
    showUnitDifferences();
  }

  for (const field of fields) field.addEventListener("input", () => manualFields.add(field));
  form.addEventListener("submit", event => {
    event.preventDefault();
    const id = form.elements.unit.value.trim().toUpperCase();
    const version = form.elements.version.value.trim();
    if (!softwareUnitFormat.test(id) || !version) {
      notice.textContent = "请输入有效的单元编号和版本，例如 A1。";
      notice.hidden = false;
      return;
    }
    if (Array.from(rows.querySelectorAll("input")).some(input => input.name === id)) {
      notice.textContent = id + " 已存在，可直接编辑该行版本。";
      notice.hidden = false;
      return;
    }
    notice.hidden = true;
    manualUnits.set(id, version);
    form.reset();
    renderVersions();
    form.elements.unit.focus();
  });

  return setupPhotoRecognition({
    label: "识别软件版本",
    readPhoto: (image, signal) => readSoftwareVersionPhoto(image, signal),
    describe: result => {
      const count = result.values.size;
      const total = result.group === "main" ? 5 : 3;
      return !count ? "未识别到版本 · 可手动录入"
        : softwareGroupNames[result.group] + " · " + (result.group === "units" ? count + " 个单元" : count + "/" + total + " 项");
    },
    render: results => {
      photoResults = results;
      renderVersions();
    }
  });
}
