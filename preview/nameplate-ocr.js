"use strict";

function findNameplateFrame(pixels) {
  const { width, height } = pixels;
  // Look for the four long edges of the printed frame near the photo margins.
  function findEdge(vertical, far) {
    const length = vertical ? height : width;
    const depth = vertical ? width : height;
    const step = 4;
    const range = Math.floor(depth * 0.23);
    const first = far ? depth - range : 0;
    const binCount = Math.ceil((depth + length) / step);
    const votes = new Uint32Array(binCount);
    let best = null;
    for (let gradient = -20; gradient <= 20; gradient++) {
      const slope = gradient / 80;
      votes.fill(0);
      for (let along = 0; along < length; along += step) {
        const drift = (along - length / 2) * slope;
        for (let across = first; across < first + range; across += 2) {
          const index = vertical ? along * width + across : across * width + along;
          if (pixels.data[index * 4] === 0) votes[Math.round((across - drift + length / 2) / step)]++;
        }
      }
      for (let bin = 0; bin < votes.length; bin++) {
        if (!best || votes[bin] > best.votes) {
          best = { slope, distance: bin * step - length / 2, votes: votes[bin] };
        }
      }
    }
    if (best.votes < length / step * 0.58) return null;
    return { slope: best.slope, offset: best.distance - length / 2 * best.slope };
  }
  if (Math.min(width, height) < 240) return null;
  const top = findEdge(false, false);
  const bottom = findEdge(false, true);
  const left = findEdge(true, false);
  const right = findEdge(true, true);
  if (!top || !bottom || !left || !right) return null;

  function intersect(horizontal, vertical) {
    const x = (vertical.offset + vertical.slope * horizontal.offset) / (1 - vertical.slope * horizontal.slope);
    return { x, y: horizontal.offset + horizontal.slope * x };
  }
  const topLeft = intersect(top, left);
  const topRight = intersect(top, right);
  const bottomLeft = intersect(bottom, left);
  const bottomRight = intersect(bottom, right);
  if (topRight.x - topLeft.x < width * 0.56 || bottomRight.x - bottomLeft.x < width * 0.56
    || bottomLeft.y - topLeft.y < height * 0.56 || bottomRight.y - topRight.y < height * 0.56) return null;

  return { topLeft, topRight, bottomLeft, bottomRight };
}

function straightenNameplate(context, pixels, frame) {
  if (!frame) return pixels;
  const { width, height } = pixels;
  const { topLeft, topRight, bottomLeft, bottomRight } = frame;
  const corrected = context.createImageData(width, height);
  corrected.data.fill(255);
  // Resample inside the edges so the frame itself does not break OCR rows.
  for (let y = 0; y < height; y++) {
    const v = 0.01 + 0.98 * y / height;
    const leftX = topLeft.x + (bottomLeft.x - topLeft.x) * v;
    const rightX = topRight.x + (bottomRight.x - topRight.x) * v;
    const leftY = topLeft.y + (bottomLeft.y - topLeft.y) * v;
    const rightY = topRight.y + (bottomRight.y - topRight.y) * v;
    for (let x = 0; x < width; x++) {
      const u = 0.008 + 0.984 * x / width;
      const sourceX = Math.round(leftX + (rightX - leftX) * u);
      const sourceY = Math.round(leftY + (rightY - leftY) * u);
      if (sourceX < 0 || sourceX >= width || sourceY < 0 || sourceY >= height) continue;
      const offset = (y * width + x) * 4;
      const value = pixels.data[(sourceY * width + sourceX) * 4];
      corrected.data[offset] = corrected.data[offset + 1] = corrected.data[offset + 2] = value;
    }
  }
  return corrected;
}

function prepareNameplatePhoto(image) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 1500 / Math.max(image.naturalWidth, image.naturalHeight));
  const width = canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  const height = canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);

  // Average fine screen moiré before thresholding against the local background.
  const pixels = context.getImageData(0, 0, width, height);
  const stride = width + 1;
  const integral = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let total = 0;
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      total += (77 * pixels.data[offset] + 150 * pixels.data[offset + 1] + 29 * pixels.data[offset + 2]) >> 8;
      const index = (y + 1) * stride + x + 1;
      integral[index] = integral[index - stride] + total;
    }
  }
  function average(x, y, radius) {
    const left = Math.max(0, x - radius);
    const right = Math.min(width, x + radius + 1);
    const top = Math.max(0, y - radius);
    const bottom = Math.min(height, y + radius + 1);
    const sum = integral[bottom * stride + right] - integral[bottom * stride + left]
      - integral[top * stride + right] + integral[top * stride + left];
    return sum / ((right - left) * (bottom - top));
  }
  const gray = context.createImageData(width, height);
  gray.data.fill(255);
  const smoothingRadius = Math.min(2, Math.floor(Math.max(width, height) / 600));
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const shade = average(x, y, Math.max(0, smoothingRadius - 1));
      gray.data[offset] = gray.data[offset + 1] = gray.data[offset + 2] = shade;
      const value = average(x, y, smoothingRadius) < average(x, y, 18) * 0.86 ? 0 : 255;
      pixels.data[offset] = pixels.data[offset + 1] = pixels.data[offset + 2] = value;
    }
  }
  const frame = findNameplateFrame(pixels);
  const corrected = straightenNameplate(context, gray, frame);
  return {
    gray: corrected,
    png(binary) {
      context.putImageData(binary ? straightenNameplate(context, pixels, frame) : corrected, 0, 0);
      return new Promise((resolve, reject) => canvas.toBlob(blob =>
        blob ? resolve(blob) : reject(new Error("Unable to prepare image")), "image/png"));
    }
  };
}

function parseNameplateText({ text, words = "", identifierConfidence, referenceIds }) {
  const plate = text.normalize("NFKC")
    .replace(/[‐‑–—−]/g, "-")
    .replace(/\b(INOVANCE)(?=[A-Z]{2}\d)/gi, "$1 ")
    .replace(/(\d)[一~～〜]+(?=\d)/g, "$1~")
    .replace(/([\u3400-\u9fff])[ \t]+(?=[\u3400-\u9fff])/g, "$1");
  const find = pattern => plate.match(pattern)?.[1];
  function confirmsId(field, value) {
    if (identifierConfidence) return identifierConfidence(field, value);
    if (referenceIds?.has(field)) return referenceIds.get(field) === value;
    return words.split("\n").some(row => {
      const columns = row.split("\t");
      const tokens = columns[11]?.normalize("NFKC").match(/[A-Z0-9][A-Z0-9./-]*/gi);
      return Number(columns[10]) >= 80 && tokens?.includes(value);
    });
  }
  const fields = {};
  fields.name = find(/\b([A-Z]{2}\d[A-Z0-9]{0,5}\s*系列[^\n\d:;]{0,14}变频器)/i)?.replace(/\s+/g, "");
  fields.model = find(/\b(HD[A-Z0-9]{2,5}\s*[-.]\s*[A-Z]\d{3}\s*\/\s*\d{3,5}\s*[-.]\s*[A-Z]{1,4})\b/i)
    ?.replace(/[\t ]+/g, "").replace(/\./g, "-").toUpperCase();
  fields.model ??= find(/(?:产品型号|设备型号)[ :;,.、，。]+([A-Z0-9][A-Z0-9/.\-]{3,40})\b/i);
  if (fields.model && !confirmsId("model", fields.model)) delete fields.model;
  const serial = find(/(?:出厂(?:编号|纺号)|序列号|\bS\/?N\b)[ :;,.、，。]*([A-Z0-9][A-Z0-9-]{7,30})\b/i);
  fields.manufacturer = find(/^\s*([\u3400-\u9fff]{4,28}(?:有限责任公司|有限公司|股份公司))/m);
  const protection = find(/\b[Il1]P\s*(\d{2})\b/i);
  // A legible manufacturer, IP rating and frequency can identify a plate even
  // when the product name and serial number are unreadable.
  const hasRatings = fields.manufacturer && protection && /\d\s*Hz\b/i.test(plate);
  if (!fields.name && !fields.model && !serial && !hasRatings) return {};
  if (serial && confirmsId("serial", serial)) fields.serial = serial;

  if (/\bINOVANCE\b/i.test(plate) || (fields.name && /\b(?:INOWNCE|NOWNCE)\b/i.test(plate))) {
    fields.brand = "INOVANCE";
  }
  if (!fields.manufacturer && fields.brand === "INOVANCE" && /苏州汇川技术[^\n]{0,3}公司/.test(plate)) {
    fields.manufacturer = "苏州汇川技术有限公司";
  }

  const capacity = find(/\b(\d+(?:\.\d+)?)\s*(?:k{1,2}VA)\b/i);
  if (capacity) fields.capacity = capacity + " kVA";
  const power = plate.match(/(变频器功率|配电机(?:功率)?)[ \t:;,。]*(\d+(?:\.\d+)?)\s*(kW|MW)\b/i);
  if (power) {
    fields.power = power[2] + (power[3].toLowerCase() === "kw" ? " kW" : " MW");
    fields.motorPower = power[1].startsWith("配电机");
  }

  const voltage = /(?<![a-z0-9.~～〜-])(?:([123])\s*P\s*H\s*)?(\d+(?:\.\d+)?)(?:\s*[~～〜-]\s*(\d+(?:\.\d+)?))?\s*(kV|V)\b/gi;
  const frequency = /(?<![a-z0-9.~～〜-])([0-9OS]{1,3}(?:\.\d+)?)(?:\s*[~～〜人-]\s*([0-9OS]{1,3}(?:\.\d+)?))?\s*Hz\b/gi;
  const digits = value => value.replace(/O/gi, "0").replace(/S/gi, "5");
  for (const line of plate.split("\n")) {
    let end = 0;
    for (const match of line.matchAll(voltage)) {
      const [reading, phase, first, last, unit] = match;
      const label = [...line.slice(end, match.index).matchAll(/([入出])电压/g)].at(-1)?.[1];
      end = match.index + reading.length;
      if (!phase && !label) continue;
      const value = (phase ? phase + "PH " : "") + first + (last ? "～" + last : "")
        + (unit.toLowerCase() === "kv" ? " kV" : " V");
      if (label === "出" || (last && label !== "入")) fields.outputVoltage ??= value;
      else fields.inputVoltage ??= value;
    }
    end = 0;
    for (const match of line.matchAll(frequency)) {
      const [reading, first, last] = match;
      const label = [...line.slice(end, match.index).matchAll(/([入出])频率/g)].at(-1)?.[1];
      end = match.index + reading.length;
      if ((!last && !/\d/.test(first)) || /^0\d/.test(digits(first))) continue;
      const value = digits(first) + (last ? "～" + digits(last) : "") + " Hz";
      if (label === "出" || (last && label !== "入")) fields.outputFrequency ??= value;
      else fields.inputFrequency ??= value;
    }
  }
  fields.factor = find(/(?:功率[因囚]数[ :;,。]*([≥>]?\s*(?:0\.\d+|1(?:\.0+)?)))/)?.replace(/\s/g, "")
    ?? find(/(>\s*0\.\d+)/)?.replace(/\s/g, "");
  if (protection) fields.protection = "IP" + protection;
  fields.cooling = find(/(强迫风冷|自然风冷|强制风冷|自然冷却)/)
    ?? find(/冷却方式[ :;,.、，。]*(风冷|水冷|液冷)/);
  const weight = plate.match(/\b(\d+(?:\.\d+)?)\s*(kg|t)\b/i);
  if (weight) fields.weight = weight[1] + " " + weight[2].toLowerCase();
  return fields;
}

function parsePlateDetections(detections, referenceIds = new Map()) {
  const boxes = [];
  for (const { text, scores, box } of detections) {
    if (!text.trim() || !scores.length) continue;
    const mean = scores.reduce((sum, score) => sum + score, 0) / scores.length;
    if (mean < 0.8) continue;
    const ys = box.map(point => point[1]);
    const top = Math.min(...ys);
    const bottom = Math.max(...ys);
    boxes.push({ text, scores, left: Math.min(...box.map(point => point[0])),
      center: (top + bottom) / 2, height: bottom - top });
  }
  // Detection order is not reading order: adjacent labels and values can be separate boxes.
  const rows = [];
  for (const box of boxes.sort((a, b) => a.center - b.center)) {
    const row = rows.at(-1);
    if (row && box.center - row.center < Math.min(box.height, row.height) * 0.55) row.boxes.push(box);
    else rows.push({ center: box.center, height: box.height, boxes: [box] });
  }
  const text = rows.map(row => row.boxes.sort((a, b) => a.left - b.left)
    .map(box => box.text).join(" ")).join("\n");
  function identifierConfidence(field, value) {
    return boxes.some(box => {
      const token = box.text.normalize("NFKC");
      if (token.length !== box.scores.length) return false;
      const index = token.indexOf(value);
      if (index < 0) return false;
      const scores = box.scores.slice(index, index + value.length);
      if (scores.length !== value.length) return false;
      // A borderline character needs an identical, independent Tesseract reading.
      if (scores.every(score => score >= 0.6)) referenceIds.set(field, value);
      return scores.every(score => score >= 0.8);
    });
  }
  return parseNameplateText({ text, identifierConfidence });
}

async function readNameplatePhoto(image, signal) {
  const photo = prepareNameplatePhoto(image);
  const referenceIds = new Map();
  const incomplete = fields => Object.values(fields).filter(value => typeof value === "string" && value).length < 15;
  return readPhotoWithOcr(photo.gray, signal, {
    parse: lines => parsePlateDetections(lines, referenceIds),
    needsReview: incomplete,
    async supplement(primary) {
      const fields = primary ?? {};
      let succeeded = primary !== undefined;
      for (const binary of [false, true]) {
        try {
          const raw = await recognizeSupplementalText(photo.png(binary), signal);
          const extra = parseNameplateText({ ...raw, referenceIds });
          if (!fields.power && extra.power) fields.motorPower = extra.motorPower;
          for (const [key, value] of Object.entries(extra)) {
            if (key !== "motorPower" && value && !fields[key]) fields[key] = value;
          }
          succeeded = true;
          if (!incomplete(fields)) break;
        } catch (error) {
          signal.throwIfAborted();
          if (binary && !succeeded) throw error;
        }
      }
      return fields;
    }
  });
}
