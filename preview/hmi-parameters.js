"use strict";

async function prepareFactoryParameterPhoto(croppedPhoto, threshold, radius) {
  const screen = await createImageBitmap(await croppedPhoto);
  const canvas = document.createElement("canvas");
  const width = canvas.width = screen.width;
  const height = canvas.height = screen.height;
  const context = canvas.getContext("2d");
  context.drawImage(screen, 0, 0);
  screen.close();
  const pixels = context.getImageData(0, 0, width, height);
  const stride = width + 1;
  const integral = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      sum += pixels.data[(y * width + x) * 4];
      const index = (y + 1) * stride + x + 1;
      integral[index] = integral[index - stride] + sum;
    }
  }
  function average(x, y, size) {
    const left = Math.max(0, x - size);
    const right = Math.min(width, x + size + 1);
    const top = Math.max(0, y - size);
    const bottom = Math.min(height, y + size + 1);
    return (integral[bottom * stride + right] - integral[top * stride + right]
      - integral[bottom * stride + left] + integral[top * stride + left]) / ((right - left) * (bottom - top));
  }
  // Remove the fine LCD pixel grid while retaining decimal points and minus signs.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = (y * width + x) * 4;
      const light = average(x, y, radius);
      const background = average(x, y, 22);
      const value = 255 - Math.max(0, background - light - threshold) * 12;
      pixels.data[offset] = pixels.data[offset + 1] = pixels.data[offset + 2] = value;
    }
  }
  context.putImageData(pixels, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Unable to prepare parameter photo")), "image/png");
  });
}

const factoryRowHeight = 85;
const factoryColumns = [
  [[0.033, 0.221], [0.253, 0.465], [0.762, 0.893]],
  [[0.915, 1.117], [1.152, 1.380], [1.618, 1.790]]
];
const changedColumns = factoryColumns.map((columns, side) => [
  ...columns.slice(0, 2), side === 0 ? [0.750, 0.921] : [1.605, 1.864]
]);
const motorColumns = [changedColumns[0], [...factoryColumns[1].slice(0, 2), [1.655, 1.795]]];

function parameterColumnGroups(group) {
  return group === "FF" ? factoryColumns : group === "F1" ? motorColumns : changedColumns;
}

function parameterTableLayout(screen, group) {
  const { width, height } = screen;
  const fixed = { scale: height, top: height * 0.100, pitch: height * 0.1235 };
  if (group === "FF") return fixed;
  // The first column gives the row spacing even when a photo cuts off the bottom of the HMI display.
  const x = Math.round(width * 0.021);
  const bandWidth = Math.max(1, Math.round(width * 0.062));
  const pixels = screen.data;
  const ink = new Uint32Array(height + 1);
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let col = 0; col < bandWidth; col++) count += pixels[(y * width + x + col) * 4] < 160;
    ink[y + 1] = ink[y] + count;
  }
  const radius = Math.max(1, Math.round(height * 0.016));
  let best;
  for (let pitch = Math.round(height * 0.108); pitch <= height * 0.151; pitch++) {
    for (let first = Math.round(height * 0.120); first <= height * 0.197; first += 2) {
      if (first + pitch * 5 + radius >= height) break;
      let score = 0;
      let supported = 0;
      for (let row = 0; row < 6; row++) {
        const center = first + pitch * row;
        const weight = ink[center + radius] - ink[center - radius];
        score += Math.sqrt(weight);
        supported += weight > bandWidth * radius * 0.065;
      }
      if (supported >= 3 && (!best || score > best.score)) best = { first, pitch, score };
    }
  }
  return best ? { scale: best.pitch / 0.1235, top: best.first - best.pitch * 0.372, pitch: best.pitch } : fixed;
}

function cleanFactoryCell(context, region) {
  const { x, y, width, height } = region;
  const pixels = context.getImageData(x, y, width, height);
  const visited = new Uint8Array(width * height);
  const components = [];
  for (let start = 0; start < visited.length; start++) {
    if (visited[start] || pixels.data[start * 4] > 145) continue;
    const indices = [start];
    visited[start] = 1;
    let left = width;
    let right = 0;
    let top = height;
    let bottom = 0;
    for (let next = 0; next < indices.length; next++) {
      const index = indices[next];
      const col = index % width;
      const row = Math.floor(index / width);
      left = Math.min(left, col);
      right = Math.max(right, col);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
      for (let ny = Math.max(0, row - 1); ny <= Math.min(height - 1, row + 1); ny++) {
        for (let nx = Math.max(0, col - 1); nx <= Math.min(width - 1, col + 1); nx++) {
          const neighbor = ny * width + nx;
          if (!visited[neighbor] && pixels.data[neighbor * 4] <= 145) {
            visited[neighbor] = 1;
            indices.push(neighbor);
          }
        }
      }
    }
    if (indices.length >= 3 && right - left < width / 2 && bottom - top < height * 0.57) {
      components.push({ indices, left, right, top, bottom });
    }
  }
  const glyphs = components.filter(component => component.indices.length >= 20
    && component.bottom - component.top >= height * 0.16 && component.right - component.left >= 4);
  pixels.data.fill(255);
  for (const component of components) {
    const isNearbyMark = glyphs.some(glyph => component.left <= glyph.right + 16 && component.right >= glyph.left - 16
      && component.top <= glyph.bottom + 3 && component.bottom >= glyph.top - 9);
    if (!isNearbyMark) continue;
    for (const index of component.indices) {
      pixels.data[index * 4] = pixels.data[index * 4 + 1] = pixels.data[index * 4 + 2] = 0;
    }
  }
  context.putImageData(pixels, x, y);
  return glyphs.length > 0;
}

function describeFactoryGlyph(context, { x, y, width, height }) {
  const pixels = context.getImageData(x, y, width, height).data;
  const dark = (column, row) => pixels[(row * width + column) * 4] < 128;
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      if (!dark(column, row)) continue;
      left = Math.min(left, column);
      right = Math.max(right, column);
      top = Math.min(top, row);
      bottom = Math.max(bottom, row);
    }
  }
  if (right < 0) return null;
  const columns = right - left + 1;
  const rows = bottom - top + 1;
  const raster = new Uint8Array(40 * 26);
  for (let row = 0; row < 26; row++) {
    for (let column = 0; column < 40; column++) {
      raster[row * 40 + column] = dark(left + Math.floor((column + 0.5) * columns / 40), top + Math.floor((row + 0.5) * rows / 26));
    }
  }
  return { raster, ratio: columns / rows, left, right, top, bottom };
}

const factoryGlyphs = new Map();

function factoryGlyphTemplates(value) {
  if (factoryGlyphs.has(value)) return factoryGlyphs.get(value);
  const canvas = document.createElement("canvas");
  canvas.width = 225;
  canvas.height = 58;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const templates = ["400 35px Arial", "600 35px Arial", "400 35px Verdana", "600 35px Verdana"].flatMap(font => {
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.font = font;
    context.fillStyle = "#000";
    context.fillText(value, 5, 42);
    const shape = describeFactoryGlyph(context, { x: 0, y: 0, width: canvas.width, height: canvas.height });
    return shape ? [shape] : [];
  });
  factoryGlyphs.set(value, templates);
  return templates;
}

function factoryShapeDistance(shape, template) {
  let mismatch = 0;
  let area = 0;
  for (let index = 0; index < shape.raster.length; index++) {
    mismatch += shape.raster[index] !== template.raster[index];
    area += shape.raster[index] || template.raster[index];
  }
  return mismatch / area + 0.26 * Math.abs(Math.log(shape.ratio / template.ratio));
}

function chooseFactoryGlyph(candidates, shapes, { limit = 0.53, gap = 0.09, agreement = -Infinity } = {}) {
  const visible = shapes.filter(Boolean);
  if (!visible.length || candidates.length < 2) return "";
  const ranking = candidates.map(value => {
    const templates = factoryGlyphTemplates(value);
    const distances = visible.map(shape => Math.min(...templates.map(template => factoryShapeDistance(shape, template))));
    return { value, distances, average: distances.reduce((total, distance) => total + distance, 0) / distances.length };
  }).sort((a, b) => a.average - b.average);
  const [best, next] = ranking;
  return best.average < limit && next.average - best.average >= gap
    && best.distances.every((distance, index) => next.distances[index] - distance >= agreement) ? best.value : "";
}

function parameterCharacters(context, region) {
  const { x, y, width, height } = region;
  const pixels = context.getImageData(x, y, width, height).data;
  const characters = [];
  let start = 0;
  for (let column = 0; column <= width; column++) {
    let visible = false;
    if (column < width) {
      for (let row = 0; row < height && !visible; row++) visible = pixels[(row * width + column) * 4] < 128;
    }
    if (visible) continue;
    if (column - start >= 2) {
      const shape = describeFactoryGlyph(context, { x: x + start, y, width: column - start, height });
      if (shape) characters.push(shape);
    }
    start = column + 1;
  }
  return characters;
}

function matchParameterCodeCharacters(codes, samples) {
  if (codes.length < 2 || codes.some(code => code.length !== codes[0].length)) return "";
  const glyphs = samples.filter(sample => sample.length === codes[0].length && sample[2].ratio > 1.18);
  if (!glyphs.length) return "";
  const differing = Array.from(codes[0], (_, index) => index).filter(index => codes.some(code => code[index] !== codes[0][index]));
  let matches = codes;
  for (const index of differing) {
    const letters = [...new Set(matches.map(code => code[index]))];
    if (letters.length < 2) continue;
    const letter = chooseFactoryGlyph(letters, glyphs.map(sample => sample[index]), { limit: 0.55, gap: 0.075 });
    if (letter) matches = matches.filter(code => code[index] === letter);
  }
  return matches.length === 1 ? matches[0] : "";
}

function decimalPosition(characters, digitCount) {
  if (characters.length !== digitCount + 1) return null;
  const baseHeight = Math.max(...characters.map(character => character.bottom - character.top + 1));
  const marks = characters.map((character, index) => ({ character, index }))
    .filter(({ character, index }) => index > 0 && index < characters.length - 1
      && character.bottom - character.top + 1 < baseHeight * 0.35 && character.ratio > 0.56 && character.ratio < 1.8
      && Math.abs(character.bottom - characters[index - 1].bottom) < baseHeight * 0.19);
  return marks.length === 1 ? marks[0].index : null;
}

async function readFactoryCells(preparedPhoto, signal, group, language = "chi_sim") {
  const screen = await createImageBitmap(await preparedPhoto);
  const layoutCanvas = document.createElement("canvas");
  layoutCanvas.width = screen.width;
  layoutCanvas.height = screen.height;
  const layoutContext = layoutCanvas.getContext("2d");
  if (group !== "FF") layoutContext.drawImage(screen, 0, 0);
  const layout = parameterTableLayout(group === "FF" ? screen
    : layoutContext.getImageData(0, 0, screen.width, screen.height), group);
  const atlas = document.createElement("canvas");
  const cellWidth = 230;
  const cellHeight = factoryRowHeight;
  atlas.width = cellWidth * 3;
  atlas.height = cellHeight * 12;
  const context = atlas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, atlas.width, atlas.height);
  const regions = [];
  // HMI firmware displays two six-row groups with the unit aligned at the far right of each group.
  const characters = [group === "changed" ? "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-." : "Ff0123456789-.",
    parameterSettingCharacters(group), group === "FF" ? "%VAkΩQOC°℃HzhmsMWr/λ" : "%VAkΩQOC°℃HzhmsMWrpn/λ"];
  const columnGroups = parameterColumnGroups(group);
  for (const [side, columns] of columnGroups.entries()) {
    for (let row = 0; row < 6; row++) {
      const y = (side * 6 + row) * cellHeight;
      const top = layout.top + row * layout.pitch;
      for (const [column, [left, right]] of columns.entries()) {
        const x = column * cellWidth;
        const width = (right - left) * layout.scale;
        const height = layout.scale * 0.092;
        const scale = Math.min((cellWidth - 20) / width, (cellHeight - 4) / height);
        context.drawImage(screen, left * layout.scale, top, width, height, x + 10, y + 2, width * scale, height * scale);
        const region = { x, y, width: cellWidth, height: cellHeight, characters: characters[column] };
        const containsText = cleanFactoryCell(context, region);
        regions.push({ ...region, containsText,
          shape: containsText && (column !== 0 || group === "changed") ? describeFactoryGlyph(context, region) : null,
          glyphs: containsText && column !== 2 && group === "changed" ? parameterCharacters(context, region) : [] });
      }
    }
  }
  screen.close();
  const blob = new Promise(resolve => atlas.toBlob(resolve, "image/png"));
  const result = await recognizeSupplementalText(blob, signal, { pageMode: "7", language,
    regions: regions.map(({ x, y, width, height, characters }) => ({ x, y, width, height, characters })) });
  const cells = result.regions.map((reading, index) => {
    const words = tesseractWords(reading.words);
    return {
      text: reading.text.normalize("NFKC").trim().replace(/\s+/g, ""),
      confidence: words.length ? Math.min(...words.map(word => word.confidence)) : 0,
      visible: regions[index].containsText,
      shape: regions[index].shape,
      glyphs: regions[index].glyphs
    };
  });
  return { layout, cells: Array.from({ length: 12 }, (_, row) => cells.slice(row * 3, row * 3 + 3)) };
}

async function readChangedParameterCodes(preparedPhoto, signal, layout) {
  const screen = await createImageBitmap(await preparedPhoto);
  const canvas = document.createElement("canvas");
  canvas.width = 240;
  canvas.height = 12 * factoryRowHeight;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const regions = [];
  for (const [side, [left, right]] of [[0.023, 0.203], [0.908, 1.103]].entries()) {
    for (let row = 0; row < 6; row++) {
      const y = (side * 6 + row) * factoryRowHeight;
      context.drawImage(screen, left * layout.scale, layout.top + row * layout.pitch,
        (right - left) * layout.scale, 0.092 * layout.scale, 16, y + 2, 199, 81);
      regions.push({ x: 12, y: y + 6, width: 205, height: 68, characters: "AFaf0123456789ABCDEFabcdef-.OILSZoilsz" });
    }
  }
  screen.close();
  const blob = new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  const result = await recognizeSupplementalText(blob, signal, { pageMode: "7", language: "eng", regions });
  return result.regions.map(reading => {
    const words = tesseractWords(reading.words);
    return { text: reading.text.normalize("NFKC").replace(/\s+/g, ""),
      confidence: words.length ? Math.min(...words.map(word => word.confidence)) : 0 };
  });
}

function parameterSettingCharacters(group) {
  return group === "changed" ? "0123456789+.-ABCDEFabcdefxX" : "0123456789+.-";
}

async function readFactorySettings(preparedPhoto, signal, language, layout, group) {
  const screen = await createImageBitmap(await preparedPhoto);
  const canvas = document.createElement("canvas");
  canvas.width = 240;
  canvas.height = 12 * factoryRowHeight;
  const context = canvas.getContext("2d");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  const regions = [];
  const characters = parameterSettingCharacters(group);
  for (const [group, [left, right]] of [[0.250, 0.465], [1.153, 1.380]].entries()) {
    for (let row = 0; row < 6; row++) {
      const y = (group * 6 + row) * factoryRowHeight;
      context.drawImage(screen, left * layout.scale, layout.top + row * layout.pitch,
        (right - left) * layout.scale, 0.092 * layout.scale, 15, y + 2, 204, 81);
      regions.push({ x: 25, y: y + 7, width: 176, height: 66, characters });
    }
  }
  screen.close();
  const blob = new Promise(resolve => canvas.toBlob(resolve, "image/png"));
  const result = await recognizeSupplementalText(blob, signal, language === "eng"
    ? { pageMode: "7", language, regions } : { whitelist: characters });
  if (result.regions) {
    return result.regions.map(reading => tesseractWords(reading.words).sort((a, b) => b.confidence - a.confidence)[0]);
  }
  const words = tesseractWords(result.words);
  return regions.map((_, index) => words.filter(word => Math.floor((word.y + word.height / 2) / factoryRowHeight) === index
    && word.height >= 13).sort((a, b) => b.confidence - a.confidence)[0]);
}

function sequentialCode(word, group) {
  return group === "FF" ? word.text.match(/(?:^|[^F])F{1,3}[-.]?(\d{2,3})$/i)?.[1]
    : word.text.match(/^F1[-.]?(\d{2,3})$/i)?.[1];
}

function sequentialParameterCodes(primary, alternate, group) {
  const prefix = group === "FF" ? /^F{2}/i : /^F1/i;
  return [0, 6].flatMap(start => {
    const slots = primary.slice(start, start + 6);
    const offsets = new Map();
    const candidates = slots.map(([code], index) => {
      const other = alternate[start + index][0];
      const tokens = [code, other].filter(word => prefix.test(word.text)).map(word => sequentialCode(word, group)).filter(Boolean);
      for (const token of new Set(tokens)) {
        const offset = Number(token) - index;
        offsets.set(offset, (offsets.get(offset) ?? 0) + 1);
      }
      return [{ ...code, code: sequentialCode(code, group) }, { ...other, code: sequentialCode(other, group) }];
    });
    const ranking = [...offsets].sort((a, b) => b[1] - a[1]);
    const [base, support = 0] = ranking[0] ?? [];
    // Fill a damaged code only when the other rows confirm the consecutive sequence displayed by the HMI.
    const sequence = support >= 4 && support >= (ranking[1]?.[1] ?? 0) + 2;
    return candidates.map((words, index) => {
      const reliable = words.filter(word => word.code && prefix.test(word.text));
      if (reliable.length === 2 && reliable[0].code === reliable[1].code) return group + "-" + reliable[0].code;
      if (sequence && words.some(word => word.visible)) return group + "-" + String(base + index).padStart(2, "0");
      const best = reliable.sort((a, b) => b.confidence - a.confidence)[0];
      return best?.confidence >= 75 ? group + "-" + best.code : null;
    });
  });
}

const mixedParameterCode = /^[A-Z][0-9A-F]-[0-9]{2,3}$/;

function normalizeMixedParameterCode(text) {
  const clean = text.toUpperCase().replace(/^FF(?=[0-9OILSZ])/, "F");
  const match = clean.match(/^([A-Z])([0-9A-FOILSZ])(?:[0-9OILSZ]?[-.]|)([0-9ODILSZ]{2,3})$/);
  if (!match) return "";
  const substitutions = { O: "0", D: "0", I: "1", L: "1", S: "5", Z: "2" };
  const digit = value => substitutions[value] ?? value;
  const second = /[0-9A-F]/.test(match[2]) ? match[2] : digit(match[2]);
  return match[1] + second + "-" + Array.from(match[3], digit).join("");
}

function changedParameterCodes(primary, alternate, unfiltered) {
  return primary.map(([first], index) => {
    const second = alternate[index][0];
    const candidates = [first, second, unfiltered[index]].flatMap(word => {
      const code = normalizeMixedParameterCode(word.text);
      return code ? [{ code, confidence: word.confidence }] : [];
    });
    const distinct = [...new Set(candidates.map(candidate => candidate.code))];
    const competing = [...new Set(distinct.flatMap(code => code[1] === "D" ? [code, code[0] + "0" + code.slice(2)] : [code]))];
    const glyph = matchParameterCodeCharacters(competing, [first.glyphs, second.glyphs])
      || chooseFactoryGlyph(competing, [first.shape, second.shape], { limit: 0.61, gap: 0.027, agreement: 0.015 });
    if (glyph) return glyph;
    const nearMatch = chooseFactoryGlyph(competing, [first.shape, second.shape], { limit: 0.57, gap: 0.012, agreement: 0.005 });
    if (nearMatch && candidates.some(candidate => candidate.code === nearMatch && candidate.confidence >= 60)) {
      const finalDigits = competing.filter(code => code.slice(0, -1) === nearMatch.slice(0, -1)).map(code => code[code.length - 1]);
      const aligned = [first.glyphs, second.glyphs].filter(sample => sample.length === nearMatch.length && sample[2].ratio > 1.18);
      if (aligned.length === 2 && chooseFactoryGlyph(finalDigits, aligned.map(sample => sample[sample.length - 1]),
        { limit: 0.54, gap: 0.023, agreement: -0.006 }) === nearMatch[nearMatch.length - 1]) return nearMatch;
    }
    const [best, other] = distinct.map(code => {
      const matches = candidates.filter(candidate => candidate.code === code);
      return { code, votes: matches.length, confidence: Math.max(...matches.map(candidate => candidate.confidence)) };
    }).sort((a, b) => b.votes - a.votes || b.confidence - a.confidence);
    if (best?.votes >= 2 && best.votes > (other?.votes ?? 0)) return best.code;
    return best?.confidence >= 68 && (!other || best.confidence - other.confidence >= 28) ? best.code : null;
  });
}

function validParameterSetting(text, group) {
  return /^[+-]?\d+(?:\.\d+)?$/.test(text) || (group === "changed"
    && /^(?:0X[0-9A-F]+|(?=[0-9A-F]*[0-9])(?=[0-9A-F]*[A-F])[0-9A-F]+)$/.test(text));
}

function selectFactorySetting(readings, group) {
  const scores = new Map();
  for (const reading of readings) {
    if (!reading) continue;
    const text = reading.text.toUpperCase();
    if (!validParameterSetting(text, group)) continue;
    const weight = 0.04 + (reading.confidence / 100) ** 2;
    scores.set(text, (scores.get(text) ?? 0) + weight);
  }
  const choices = [...scores].sort((a, b) => b[1] - a[1]);
  const [value, score = 0] = choices[0] ?? [];
  if (group === "changed" && /^[+-]?\d{2,}$/.test(value ?? "")) {
    const positions = readings.slice(0, 2).map(reading => decimalPosition(reading.glyphs, value.length));
    if (positions.some(position => position !== null)) {
      const at = positions.find(position => position !== null);
      const dotted = value.slice(0, at) + "." + value.slice(at);
      if (positions.every(position => position === at) || scores.has(dotted)
        || chooseFactoryGlyph([dotted, value], readings.slice(0, 2).map(reading => reading.shape)) === dotted) return dotted;
      return "";
    }
  }
  const decimalConflict = value && !value.includes(".") && choices.some(([reading]) => reading.includes(".")
    && reading.replace(".", "") === value && Number(reading) !== Number(value));
  if (!decimalConflict && score >= 0.65 && score - (choices[1]?.[1] ?? 0) >= 0.19) return value;
  return chooseFactoryGlyph(choices.map(([reading]) => reading), readings.map(reading => reading?.shape),
    group === "changed" ? { limit: 0.51, gap: 0.04, agreement: 0.02 } : undefined);
}

function normalizedParameterUnit(text) {
  if (/^k[ΩOQ]$/.test(text)) return "kΩ";
  return /^(%|V|A|Ω|°C|Hz|ms|s|rpm|kW|kV|mA|W|MΩ)$/.test(text) ? text : "";
}

function selectFactoryUnit(readings, group, detectedUnit) {
  const units = readings.filter(word => word.confidence >= 60)
    .map(word => normalizedParameterUnit(word.text)).filter(Boolean);
  if (new Set(units).size === 1) return units[0];
  const choices = ["%", "Ω", "kΩ", "MΩ", "°C", "A", "V", "Hz", "ms", "s", "rpm", "kW", "kV", "mA", "W"];
  const shapes = readings.map(reading => reading.shape);
  const match = chooseFactoryGlyph(choices, shapes, group === "F1" ? { limit: 0.53, gap: 0.06, agreement: 0.03 } : undefined);
  if (match || units.length || !detectedUnit) return match;
  // A faint detected unit needs the same unique glyph in both independent threshold images.
  return shapes.every(shape => shape && chooseFactoryGlyph(choices, [shape], { limit: 0.50, gap: 0.05 }) === detectedUnit)
    ? detectedUnit : "";
}

async function readSupplementalParameters(cropped, photo, signal, group, detectedRows) {
  const alternatePhoto = prepareFactoryParameterPhoto(cropped, 4, 3);
  const { layout, cells: primary } = await readFactoryCells(photo, signal, group);
  const { layout: alternateLayout, cells: alternate } = await readFactoryCells(alternatePhoto, signal, group, group === "changed" ? "eng" : "chi_sim");
  const extraPhoto = group === "changed" ? prepareFactoryParameterPhoto(cropped, 1, 2) : null;
  const unfiltered = extraPhoto ? await readChangedParameterCodes(extraPhoto, signal, layout) : null;
  const codes = unfiltered ? changedParameterCodes(primary, alternate, unfiltered) : sequentialParameterCodes(primary, alternate, group);
  if (!codes.some(Boolean)) return [];
  const raw = await readFactorySettings(photo, signal, "chi_sim", layout, group);
  const alternateRaw = await readFactorySettings(alternatePhoto, signal, "chi_sim", alternateLayout, group);
  const english = await readFactorySettings(photo, signal, "eng", layout, group);
  const fine = extraPhoto ? await readFactorySettings(extraPhoto, signal, "eng", layout, group) : [];
  return codes.flatMap((code, index) => {
    const [code1, value1, unit1] = primary[index];
    const [code2, value2, unit2] = alternate[index];
    const unresolved = group === "changed" && code1.visible && code2.visible && value1.visible && value2.visible;
    if (!code && !unresolved) return [];
    const value = selectFactorySetting([value1, value2, raw[index], alternateRaw[index], english[index], fine[index]], group);
    const detected = detectedRows.find(row => row.slot === index && row.code && row.code === code);
    const unit = selectFactoryUnit([unit1, unit2], group, detected?.unitCandidate);
    const candidates = !code && unfiltered ? [...new Set([code1, code2, unfiltered[index]]
      .map(word => normalizeMixedParameterCode(word.text)).filter(Boolean))] : [];
    return [{ code, candidates, slot: index, value, unit, unitNeedsReview: !unit && unit1.visible && unit2.visible }];
  });
}

// Map detected text back to physical slots before comparing any codes, values or units.
function parseDetectedParameterRows(lines, pixels, group) {
  const layout = parameterTableLayout(pixels, group);
  const columns = parameterColumnGroups(group);
  const slots = Array.from({ length: 12 }, () => [[], [], []]);
  for (const line of lines) {
    const x = (line.x + line.width / 2) / layout.scale;
    const y = line.y + line.height / 2 - layout.top;
    const row = Math.floor(y / layout.pitch);
    if (row < 0 || row >= 6 || y - row * layout.pitch > layout.scale * 0.103) continue;
    for (const [side, bands] of columns.entries()) {
      const column = bands.findIndex(([left, right]) => x >= left && x < right);
      if (column >= 0) slots[side * 6 + row][column].push(line);
    }
  }
  function cellReading(parts) {
    // Join only adjacent fragments. Ignore isolated, faint screen noise.
    const ordered = parts.filter(part => part.confidence >= 55 || /^[+\d.,−–-]+$/.test(part.text.trim())).sort((a, b) => a.x - b.x);
    if (!ordered.length || ordered.some((part, i) => i && part.x - ordered[i - 1].x - ordered[i - 1].width > part.height)) return null;
    const text = ordered.map(part => part.text.normalize("NFKC").trim()).join("").replace(/[‐‑–—−]/g, "-");
    return { text, confidence: Math.min(...ordered.map(part => part.confidence)) };
  }
  return slots.flatMap(([codeParts, valueParts, unitParts], slot) => {
    const id = cellReading(codeParts);
    if (!id) return [];
    const literal = id.text.toUpperCase();
    const candidate = group === "changed" ? normalizeMixedParameterCode(literal) : literal.replace(".", "-");
    if (!mixedParameterCode.test(candidate) || (group !== "changed" && !candidate.startsWith(group + "-"))) return [];
    const code = literal === candidate && id.confidence >= 80 ? candidate : null;
    const reading = cellReading(valueParts);
    const text = reading?.text.toUpperCase();
    const value = reading?.confidence >= 80 && validParameterSetting(text, group) ? text : "";
    const unitReading = cellReading(unitParts);
    const unit = unitReading?.confidence >= 80 ? normalizedParameterUnit(unitReading.text) : "";
    const unitCandidate = !unit && unitParts.length === 1 ? normalizedParameterUnit(unitParts[0].text.normalize("NFKC").trim()) : "";
    return [{ code, candidates: code ? [] : [candidate], slot, value, unit, unitCandidate, unitNeedsReview: !unit && Boolean(unitReading || unitCandidate) }];
  });
}

function reconcileParameterRows(primary, secondary, group) {
  const bySlot = new Map(primary.map(row => [row.slot, row]));
  for (const other of secondary) {
    const row = bySlot.get(other.slot);
    if (!row) { bySlot.set(other.slot, other); continue; }
    if (other.code && !row.code && row.candidates.length && !row.candidates.includes(other.code)) {
      bySlot.set(other.slot, other);
      continue;
    }
    if (row.code && !other.code && other.candidates.length && !other.candidates.includes(row.code)) continue;
    const conflict = row.code && other.code && row.code !== other.code;
    const candidates = [...new Set([...row.candidates, ...other.candidates])];
    const confirmed = row.candidates.filter(code => other.candidates.includes(code));
    const code = conflict ? null : row.code ?? other.code ?? (confirmed.length === 1 ? confirmed[0] : null);
    const agreed = (a, b) => a && b && a !== b ? "" : a || b;
    const value = conflict ? "" : agreed(row.value, other.value);
    const unit = conflict ? "" : agreed(row.unit, other.unit);
    bySlot.set(other.slot, { code, candidates: conflict || code ? [] : candidates, slot: other.slot, value, unit,
      unitNeedsReview: !unit && Boolean(row.unit || other.unit || other.unitNeedsReview) });
  }
  return [...bySlot.values()].filter(row => row.code || group === "changed").sort((a, b) => a.slot - b.slot);
}

async function readHmiParameterPhoto(image, signal, group) {
  const cropped = prepareSoftwareVersionPhoto(image);
  const photo = prepareFactoryParameterPhoto(cropped, 3, 2);
  const rows = await readPhotoWithOcr(photo, signal, {
    parse: (lines, pixels) => parseDetectedParameterRows(lines, pixels, group),
    needsReview: rows => rows.length < 12 || rows.some(row => !row.code || !row.value || !row.unit),
    async supplement(primary = []) {
      const secondary = await readSupplementalParameters(cropped, photo, signal, group, primary);
      return reconcileParameterRows(primary, secondary, group);
    }
  });
  if (!rows.some(row => row.code)) return [];
  return rows.filter(row => row.code || group === "changed");
}

function setupHmiParameters(card) {
  const { parameterKey: key, parameterGroup: group } = card.dataset;
  const title = card.querySelector("h2").textContent;
  card.append(document.importNode(byId("parameter-review-template").content, true));
  const upload = card.querySelector(".parameter-photos");
  const rows = card.querySelector("tbody");
  const summary = card.querySelector(".factory-summary");
  const table = card.querySelector(".factory-table-wrap");
  const photoHeading = card.querySelector(".software-photos h3");
  const resultsHeading = card.querySelector(".factory-results h3");
  upload.id = key + "-uploads";
  rows.id = key + "-result-rows";
  summary.id = key + "-summary";
  table.id = key + "-table-wrap";
  photoHeading.id = key + "-photos-heading";
  resultsHeading.id = key + "-results-heading";
  card.querySelector(".software-photos").setAttribute("aria-labelledby", photoHeading.id);
  card.querySelector(".factory-results").setAttribute("aria-labelledby", resultsHeading.id);
  table.setAttribute("aria-labelledby", resultsHeading.id);
  const edits = new Map();
  const correctedCodes = new WeakMap();
  const photoNumbers = new WeakMap();
  let nextPhotoNumber = 0;
  let currentResults = [];
  const displayFields = document.querySelectorAll(`input[data-parameter-code^="${group}-"]`);

  function refreshSummary() {
    for (const field of displayFields) {
      const row = rows.querySelector(`tr[data-code="${field.dataset.parameterCode}"]`);
      const value = row?.querySelector('input[data-property="value"]').value.trim();
      const unit = row?.querySelector('input[data-property="unit"]').value.trim();
      field.value = value ? [value, unit].filter(Boolean).join(" ") : field.defaultValue;
      if (field.dataset.parameterCode === "F1-00") {
        const type = value ? Number(value) : NaN;
        const typeName = { 0: "普通异步电机", 3: "同步电机" }[type];
        if (typeName) field.value = value + "（" + typeName + "）";
        for (const label of byId("motor-info").querySelectorAll("[data-motor-type]")) {
          label.hidden = Boolean(typeName) && Number(label.dataset.motorType) !== type;
        }
      }
    }
    const total = rows.childElementCount;
    const unidentified = rows.querySelectorAll('tr[data-code=""]').length;
    const missing = Array.from(rows.querySelectorAll("input[data-property=value]")).filter(input => !input.value.trim()).length;
    const unitsMissing = Array.from(rows.querySelectorAll("input[data-property=unit][placeholder]")).filter(input => !input.value.trim()).length;
    summary.textContent = !total ? "添加参数照片后显示识别结果。"
      : "已整理 " + total + " 项参数" + (unidentified ? " · " + unidentified + " 个功能码待核对" : "")
        + (missing ? " · " + missing + " 项设定值待核对" : "")
        + (unitsMissing ? " · " + unitsMissing + " 项单位待核对" : "");
  }

  function render(results) {
    currentResults = results;
    const parameters = new Map();
    const confirmed = new Map();
    for (const { photo, result } of results) {
      for (const { code: detectedCode, slot, value, unit } of result) {
        const code = correctedCodes.get(photo)?.get(slot) ?? detectedCode;
        if (!code || !value) continue;
        const matches = confirmed.get(code) ?? [];
        matches.push({ photo, value, unit });
        confirmed.set(code, matches);
      }
    }
    for (const { photo, result } of results) {
      if (!photoNumbers.has(photo)) photoNumbers.set(photo, ++nextPhotoNumber);
      for (const parameter of result) {
        let code = correctedCodes.get(photo)?.get(parameter.slot) ?? parameter.code;
        if (!code && parameter.value) {
          const matchingCodes = parameter.candidates.filter(candidate => confirmed.get(candidate)?.some(match =>
            match.photo !== photo && match.value === parameter.value && (!parameter.unit || !match.unit || match.unit === parameter.unit)));
          if (matchingCodes.length === 1) [code] = matchingCodes;
        }
        const photoRow = "photo-" + photoNumbers.get(photo) + "-row-" + parameter.slot;
        const rowKey = code || photoRow;
        const readings = parameters.get(rowKey) ?? [];
        readings.push({ photo, photoRow, ...parameter, code });
        parameters.set(rowKey, readings);
      }
    }
    const active = document.activeElement;
    const editing = rows.contains(active) && active instanceof HTMLInputElement;
    const caret = editing ? [active.selectionStart, active.selectionEnd] : null;
    let resumeEditing;
    const entries = [...parameters].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
    rows.replaceChildren(...entries.map(([rowKey, readings]) => {
      const { code } = readings[0];
      const row = document.createElement("tr");
      row.dataset.code = code ?? "";
      row.dataset.rowKey = rowKey;
      const codeCell = row.insertCell();
      const editsForCode = Object.assign({}, ...readings.map(reading => edits.get(reading.photoRow)), edits.get(rowKey));
      if (group === "changed") {
        const input = document.createElement("input");
        input.value = code ?? "";
        input.placeholder = "待核对";
        input.setAttribute("aria-label", code ? code + " 功能码" : "待核对的功能码");
        input.spellcheck = false;
        input.autocomplete = "off";
        input.addEventListener("input", () => input.setCustomValidity(""));
        input.addEventListener("change", () => {
          const corrected = input.value.trim().toUpperCase();
          if (!mixedParameterCode.test(corrected)) {
            input.setCustomValidity("请输入完整功能码，例如 A0-05 或 F0-03。");
            input.reportValidity();
            return;
          }
          if (corrected === code) return;
          for (const { photo, slot } of readings) {
            const slots = correctedCodes.get(photo) ?? new Map();
            slots.set(slot, corrected);
            correctedCodes.set(photo, slots);
          }
          if (edits.has(rowKey)) {
            edits.set(corrected, { ...editsForCode, ...edits.get(corrected) });
            edits.delete(rowKey);
          }
          render(currentResults);
        });
        codeCell.append(input);
      } else {
        codeCell.textContent = code;
      }
      const valueSet = new Set(readings.map(reading => reading.value).filter(Boolean));
      const unitSet = new Set(readings.map(reading => reading.unit).filter(Boolean));
      const unitNeedsReview = unitSet.size > 1 || (!unitSet.size && readings.some(reading => reading.unitNeedsReview));
      const updateReview = () => {
        const [value, unit] = row.querySelectorAll("input[data-property]");
        row.classList.toggle("needs-review", !code || !value.value.trim() || (unitNeedsReview && !unit.value.trim()));
      };
      for (const [property, label, choices] of [["value", "设定值", valueSet], ["unit", "单位", unitSet]]) {
        const input = document.createElement("input");
        input.type = "text";
        input.autocomplete = "off";
        input.spellcheck = false;
        input.setAttribute("aria-label", (code ? code + " " : "待核对行 ") + label);
        input.dataset.property = property;
        input.value = editsForCode[property] ?? (choices.size === 1 ? [...choices][0] : "");
        if (property === "value" || unitNeedsReview) input.placeholder = "待核对";
        if (editing && active.closest("tr").dataset.rowKey === rowKey && active.dataset.property === property) resumeEditing = input;
        input.addEventListener("input", () => {
          editsForCode[property] = input.value;
          edits.set(rowKey, editsForCode);
          refreshSummary();
          updateReview();
        });
        row.insertCell().append(input);
      }
      const source = row.insertCell();
      for (const photo of new Set(readings.map(reading => reading.photo))) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "factory-source";
        button.textContent = photo.filename;
        button.addEventListener("click", () => openPhotoPreview(title + " · " + photo.filename, photo.image.src, title + "照片"));
        source.append(button);
      }
      if (!code) {
        const { slot } = readings[0];
        const position = document.createElement("span");
        position.className = "factory-issue";
        position.textContent = (slot < 6 ? "左列" : "右列") + "第 " + (slot % 6 + 1) + " 行";
        source.append(position);
      }
      if (valueSet.size > 1 || unitSet.size > 1) {
        const issue = document.createElement("span");
        issue.className = "factory-issue";
        issue.textContent = "照片读数不一致";
        source.append(issue);
      }
      updateReview();
      return row;
    }));
    table.hidden = !entries.length;
    refreshSummary();
    if (resumeEditing) {
      resumeEditing.focus({ preventScroll: true });
      resumeEditing.setSelectionRange(...caret);
    }
  }

  return setupPhotoRecognition({
    label: "识别" + title,
    readPhoto: (image, signal) => readHmiParameterPhoto(image, signal, group),
    describe: result => {
      const count = result.filter(parameter => parameter.value).length;
      return result.length ? "已读出 " + count + "/" + result.length + " 项设定值" : "未识别到功能码 · 可重试";
    },
    render
  });
}
