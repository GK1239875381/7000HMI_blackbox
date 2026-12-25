"use strict";

async function prepareFactoryParameterPhoto(croppedPhoto, threshold, radius) {
  const screen = await createImageBitmap(await croppedPhoto);
  const canvas = document.createElement("canvas");
  const width = canvas.width = screen.width;
  const height = canvas.height = screen.height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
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
const rectifiedHeight = 800;
const codeColumnDistance = 0.90;
const rowSpacing = 0.1235;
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

function fixedParameterLayout(height) {
  return { scale: height, top: height * 0.100, pitch: height * rowSpacing };
}

function parameterTableLayout(screen, group) {
  const { width, height } = screen;
  const fixed = fixedParameterLayout(height);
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
  return best ? { scale: best.pitch / rowSpacing, top: best.first - best.pitch * 0.372, pitch: best.pitch } : fixed;
}

// Fit x and y as functions of row number. Keep gaps where a code was obscured.
function fitParameterAxis(indexed, pitch) {
  const mean = fn => indexed.reduce((sum, p) => sum + fn(p), 0) / indexed.length;
  const center = mean(p => p.row);
  const variance = mean(p => (p.row - center) ** 2);
  if (!variance) return null;
  const dx = mean(p => (p.row - center) * p.x) / variance;
  const dy = mean(p => (p.row - center) * p.y) / variance;
  const x = mean(p => p.x) - center * dx;
  const y = mean(p => p.y) - center * dy;
  if (Math.abs(dy - pitch) > pitch * 0.22 || indexed.some(p => Math.abs(y + dy * p.row - p.y) > pitch * 0.15)) return null;
  return { x, y, dx, dy };
}

function locateParameterGrid(lines) {
  // Treat uncertain letters and separators as geometry hints only.
  const points = lines.filter(line => /^[A-Z][A-Z0-9][.:‐‑–—−-][A-Z0-9]{2,3}$/i.test(line.text.trim()))
    .map(line => ({ line, x: line.x + line.width / 2, y: line.y + line.height / 2 }))
    .sort((a, b) => a.x - b.x);
  if (points.length < 8) return null;
  let split = 1;
  for (let i = 2; i < points.length; i++) {
    if (points[i].x - points[i - 1].x > points[split].x - points[split - 1].x) split = i;
  }
  const sides = [points.slice(0, split), points.slice(split)];
  const gap = points[split].x - points[split - 1].x;
  if (sides.some(side => side.length < 3 || side.length > 6 || side.at(-1).x - side[0].x > gap * 0.18)) return null;
  const first = Math.min(...points.map(p => p.y));
  const pitch = gap * rowSpacing / codeColumnDistance;
  const anchors = [];
  function fit(side, sideIndex) {
    const sorted = side.sort((a, b) => a.y - b.y);
    let row = Math.round((sorted[0].y - first) / pitch);
    const indexed = [];
    for (const point of sorted) {
      if (indexed.length) {
        const delta = Math.round((point.y - indexed.at(-1).y) / pitch);
        if (delta < 1) return null;
        row += delta;
      }
      if (row > 5) return null;
      indexed.push({ ...point, row });
      anchors[sideIndex * 6 + row] = point.line;
    }
    return fitParameterAxis(indexed, pitch);
  }
  const [left, right] = sides.map(fit);
  if (!left || !right || Math.abs(left.y - right.y) > pitch * 0.45) return null;
  return { left, right, anchors };
}

// Short pages lack a second axis. Measure the horizontal span from the headings
// and the vertical step from actual codes, independent of the cropped image height.
function locateSparseParameterGrid(lines, group) {
  const points = lines.filter(line => line.confidence >= 80).map(line => ({
    line, text: line.text.normalize("NFKC").trim().toUpperCase().replace(/[‐‑–—−]/g, "-"),
    x: line.x + line.width / 2, y: line.y + line.height / 2
  }));
  const codes = points.filter(p => mixedParameterCode.test(p.text) && (group === "changed" || p.text.startsWith(group + "-")));
  // Six plus two is the largest page with too few codes to fit both sides independently.
  if (codes.length < 2 || codes.length > 8 || new Set(codes.map(p => p.text)).size !== codes.length) return null;
  const headings = points.filter(p => p.text === "功能码").sort((a, b) => a.x - b.x);
  const values = points.filter(p => p.text === "设定值");
  if (!headings.length || headings.length > 2 || !values.length) return null;
  const [first, second] = headings;
  // On a single visible panel the two headings are a quarter of a panel apart.
  const neighbor = second ?? values.find(p => p.x > first.x);
  if (!neighbor) return null;
  const span = (neighbor.x - first.x) * (second ? 1 : 4);
  const rise = (neighbor.y - first.y) * (second ? 1 : 4);
  const pitch = span * rowSpacing / codeColumnDistance;
  if (span <= 0 || Math.abs(rise) > pitch * 0.65) return null;
  const anchors = [];
  const sides = headings.map(() => []);
  for (const p of codes) {
    const side = headings.findIndex(h => Math.abs(p.x - h.x) < span * 0.09);
    if (side < 0) return null;
    const header = headings[side];
    const offset = (p.y - header.y) / pitch - 0.8;
    const row = Math.round(offset);
    const slot = side * 6 + row;
    if (row < 0 || row > 5 || Math.abs(offset - row) > 0.35 || anchors[slot]) return null;
    anchors[slot] = { ...p.line, text: p.text };
    sides[side].push({ ...p, row });
  }
  const side = sides[1]?.length > sides[0].length ? 1 : 0;
  const header = headings[side];
  const hasValueHeading = values.some(p => Math.abs(p.x - header.x - span / 4) < span * 0.06
    && Math.abs(p.y - header.y - rise / 4) < pitch * 0.25);
  if (!hasValueHeading || sides[side].length < 2) return null;
  const axis = fitParameterAxis(sides[side], pitch);
  if (!axis || Math.abs(axis.dx) > pitch * 0.25) return null;
  const project = direction => ({ ...axis, x: axis.x + direction * span, y: axis.y + direction * rise });
  const left = project(-side);
  const right = project(1 - side);
  for (const [index, column] of sides.entries()) {
    const base = index ? right : left;
    if (column.some(p => Math.abs(p.y - base.y - p.row * base.dy) > pitch * 0.2
      || Math.abs(p.x - base.x - p.row * base.dx) > span * 0.055)) return null;
  }
  return { left, right, anchors, sparse: true };
}

// Use the two column axes and their pitch ratio to undo perspective on the table plane.
// Sample all six rows from the original photo, including regions outside the brightness crop.
function rectifyParameterGrid(source, { left, right }) {
  const height = rectifiedHeight;
  const gray = source.getContext("2d");
  gray.filter = "grayscale(1)";
  gray.drawImage(source, 0, 0);
  const pixels = gray.getImageData(0, 0, source.width, source.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(height * 1.82);
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  const output = context.createImageData(canvas.width, height);
  output.data.fill(255);
  const { data, width } = pixels;
  for (let x = 0; x < canvas.width; x++) {
    const t = (x / height - 0.122) / codeColumnDistance;
    const u = t / (t + (1 - t) * right.dy / left.dy);
    const interpolate = (a, b) => a + (b - a) * u;
    const baseX = interpolate(left.x, right.x);
    const baseY = interpolate(left.y, right.y);
    const dx = interpolate(left.dx, right.dx);
    const dy = interpolate(left.dy, right.dy);
    for (let y = 0; y < height; y++) {
      const row = (y / height - 0.146) / rowSpacing;
      const sx = baseX + row * dx;
      const sy = baseY + row * dy;
      if (sx < 0 || sy < 0 || sx >= width - 1 || sy >= pixels.height - 1) continue;
      const i = Math.floor(sx);
      const j = Math.floor(sy);
      const a = sx - i;
      const b = sy - j;
      const start = 4 * (j * width + i);
      const next = start + 4 * width;
      const value = (1 - b) * ((1 - a) * data[start] + a * data[start + 4])
        + b * ((1 - a) * data[next] + a * data[next + 4]);
      const offset = 4 * (y * canvas.width + x);
      output.data[offset] = output.data[offset + 1] = output.data[offset + 2] = value;
    }
  }
  context.putImageData(output, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error("Unable to rectify table")), "image/png");
  });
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

async function readFactoryCells(preparedPhoto, signal, group, language = "chi_sim", fixedLayout) {
  const screen = await createImageBitmap(await preparedPhoto);
  const layoutCanvas = document.createElement("canvas");
  layoutCanvas.width = screen.width;
  layoutCanvas.height = screen.height;
  const layoutContext = layoutCanvas.getContext("2d", { willReadFrequently: true });
  if (!fixedLayout && group !== "FF") layoutContext.drawImage(screen, 0, 0);
  const layout = fixedLayout ?? parameterTableLayout(group === "FF" ? screen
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
  const context = canvas.getContext("2d", { willReadFrequently: true });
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
  const context = canvas.getContext("2d", { willReadFrequently: true });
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

const parameterUnits = ["%", "Ω", "kΩ", "MΩ", "°C", "A", "V", "Hz", "ms", "s", "rpm", "kW", "kV", "mA", "W"];

function selectFactoryUnit(readings, group, detectedUnit) {
  const units = readings.filter(word => word.confidence >= 60)
    .map(word => normalizedParameterUnit(word.text)).filter(Boolean);
  if (new Set(units).size === 1) return units[0];
  const choices = parameterUnits;
  const shapes = readings.map(reading => reading.shape);
  const match = chooseFactoryGlyph(choices, shapes, group === "F1" ? { limit: 0.53, gap: 0.06, agreement: 0.03 } : undefined);
  if (match || units.length || !detectedUnit) return match;
  // A faint detected unit needs the same unique glyph in both independent threshold images.
  return shapes.every(shape => shape && chooseFactoryGlyph(choices, [shape], { limit: 0.50, gap: 0.05 }) === detectedUnit)
    ? detectedUnit : "";
}

// Work on the enlarged, rectified grayscale image. A small degree mark or a
// percent slash can disappear during the full-page background subtraction.
function smallUnitShapes(context, mask, slot) {
  const center = slot < 6 ? 0.842 : 0.842 + codeColumnDistance;
  const row = 0.146 + (slot % 6) * rowSpacing;
  const { width, height } = mask.canvas;
  const pixels = context.getImageData(Math.round(center * rectifiedHeight) - width / 2,
    Math.round(row * rectifiedHeight) - height / 2, width, height).data;
  const shades = pixels.filter((_, i) => i % 4 === 0).sort();
  const background = shades[Math.floor(shades.length * 0.7)];
  const contrast = background - shades[25];
  if (contrast < 15) return [];
  const region = { x: 0, y: 0, width, height };
  return [0.48, 0.60].map(fraction => {
    const binary = mask.createImageData(width, height);
    binary.data.fill(255);
    const threshold = background - contrast * fraction;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i] < threshold) binary.data.fill(0, i, i + 3);
    }
    mask.putImageData(binary, 0, 0);
    return cleanFactoryCell(mask, region) ? describeFactoryGlyph(mask, region) : null;
  });
}

function confirmUnitShape(shapes, candidate, peers) {
  if (shapes.length !== 2 || !shapes.every(Boolean)) return "";
  const [a, b] = shapes.map(shape => chooseFactoryGlyph(parameterUnits, [shape], { limit: 0.50 }));
  if (!a || a !== b || (candidate && candidate !== a)) return "";
  // Compare only with already confirmed readings, never other proposed repairs.
  const matches = new Set(peers.filter(peer => peer.shapes.length === 2 && peer.shapes.every((sample, i) =>
    sample && factoryShapeDistance(shapes[i], sample) < 0.30)).map(peer => peer.unit));
  if (matches.size) return matches.size === 1 && matches.has(a) ? a : "";
  return candidate === a ? a : "";
}

async function confirmSmallUnits(cropped, primary, secondary, signal) {
  const paired = secondary.flatMap(row => {
    const first = primary.find(p => p.slot === row.slot && p.code && p.code === row.code);
    if (!first || (first.unit && row.unit && first.unit !== row.unit)) return [];
    return [{ row, first, unit: first.unit || row.unit }];
  });
  const pending = paired.filter(p => !p.unit && (p.row.unitNeedsReview || p.first.unitNeedsReview));
  if (!pending.length) return;
  const bitmap = await createImageBitmap(await cropped);
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  try {
    signal.throwIfAborted();
    context.canvas.width = bitmap.width;
    context.canvas.height = bitmap.height;
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }
  const mask = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  mask.canvas.width = 78;
  mask.canvas.height = 58;
  const peers = paired.filter(p => p.unit).map(p => ({ unit: p.unit, shapes: smallUnitShapes(context, mask, p.row.slot) }));
  for (const { row, first } of pending) {
    const unit = confirmUnitShape(smallUnitShapes(context, mask, row.slot), first.unitCandidate, peers);
    if (unit) {
      row.unit = unit;
      row.unitNeedsReview = false;
    }
  }
}

function hasUnitInk(reading) {
  // A narrow vertical rule can span almost the entire unit crop after rectification.
  const shape = reading.shape;
  return reading.visible && !(shape && shape.bottom - shape.top > factoryRowHeight * 0.7 && shape.ratio < 0.25);
}

async function readSupplementalParameters(cropped, photo, signal, group, detectedRows, fixedLayout, references) {
  const alternatePhoto = prepareFactoryParameterPhoto(cropped, 4, 3);
  const { layout, cells: primary } = await readFactoryCells(photo, signal, group, "chi_sim", fixedLayout);
  const { layout: alternateLayout, cells: alternate } = await readFactoryCells(alternatePhoto, signal, group, group === "changed" ? "eng" : "chi_sim", fixedLayout);
  const extraPhoto = group === "changed" ? prepareFactoryParameterPhoto(cropped, 1, 2) : null;
  const unfiltered = extraPhoto ? await readChangedParameterCodes(extraPhoto, signal, layout) : null;
  const codes = unfiltered ? changedParameterCodes(primary, alternate, unfiltered) : sequentialParameterCodes(primary, alternate, group);
  if (!codes.some(Boolean) && !(fixedLayout && detectedRows.some(row => row.code))) return [];
  const raw = await readFactorySettings(photo, signal, "chi_sim", layout, group);
  const alternateRaw = await readFactorySettings(alternatePhoto, signal, "chi_sim", alternateLayout, group);
  const english = await readFactorySettings(photo, signal, "eng", layout, group);
  const fine = extraPhoto ? await readFactorySettings(extraPhoto, signal, "eng", layout, group) : [];
  return codes.flatMap((code, index) => {
    const [code1, value1, unit1] = primary[index];
    const [code2, value2, unit2] = alternate[index];
    const anchor = fixedLayout && detectedRows.find(row => row.slot === index && row.code);
    if (anchor && !code) code = anchor.code;
    const unresolved = group === "changed" && code1.visible && code2.visible && value1.visible && value2.visible;
    if (!code && !unresolved) return [];
    const readings = [value1, value2, raw[index], alternateRaw[index], english[index], fine[index]];
    const value = selectFactorySetting(readings, group);
    const detected = detectedRows.find(row => row.slot === index && row.code && row.code === code);
    let unit = selectFactoryUnit([unit1, unit2], group, detected?.unitCandidate);
    if (fixedLayout && !unit && detected?.unitCandidate && [unit1, unit2].some(word =>
      word.confidence >= 40 && normalizedParameterUnit(word.text) === detected.unitCandidate)) {
      unit = detected.unitCandidate;
    }
    const candidates = !code && unfiltered ? [...new Set([code1, code2, unfiltered[index]]
      .map(word => normalizeMixedParameterCode(word.text)).filter(Boolean))] : [];
    const row = { code, candidates, slot: index, value, unit, unitNeedsReview: !unit && hasUnitInk(unit1) && hasUnitInk(unit2) };
    const reference = references?.get(code);
    if (reference && detected && detected.value !== value) {
      row.support = readings.filter(word => word?.text === reference && word.confidence > 0).length;
    }
    return [row];
  });
}

// Only the O/0 ambiguity and the separator may be weak in a corroborating code.
function corroboratesParameterCode(line, candidate) {
  if (!line || line.confidence < 40) return false;
  const text = line.text.toUpperCase().replace(/[.:]/, "-");
  if (!/^[A-Z][0-9A-FO]-\d{2,3}$/.test(text) || text[0] + text.slice(1).replace("O", "0") !== candidate) return false;
  return line.scores.every((score, i) => score >= 0.8 || i === 2 || (i === 1 && candidate[i] === "0"));
}

// Map detected text back to physical slots before comparing any codes, values or units.
function parseDetectedParameterRows(lines, pixels, group, grid) {
  const layout = grid ? fixedParameterLayout(pixels.height) : parameterTableLayout(pixels, group);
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
  function cellReading(parts, minimum = 55) {
    // Join only adjacent fragments. Ignore isolated, faint screen noise.
    const ordered = parts.filter(part => part.confidence >= minimum || /^[+\d.,−–-]+$/.test(part.text.trim())).sort((a, b) => a.x - b.x);
    if (!ordered.length || ordered.some((part, i) => i && part.x - ordered[i - 1].x - ordered[i - 1].width > part.height)) return null;
    const text = ordered.map(part => part.text.normalize("NFKC").trim()).join("").replace(/[‐‑–—−]/g, "-");
    return { text, confidence: Math.min(...ordered.map(part => part.confidence)) };
  }
  return slots.flatMap(([codeParts, valueParts, unitParts], slot) => {
    const id = cellReading(codeParts, grid ? 40 : 55);
    if (!id) return [];
    const literal = id.text.toUpperCase();
    const candidate = group === "changed" ? normalizeMixedParameterCode(literal.replace(":", ".")) : literal.replace(".", "-");
    if (!mixedParameterCode.test(candidate) || (group !== "changed" && !candidate.startsWith(group + "-"))) return [];
    const matched = grid && codeParts.length === 1 && corroboratesParameterCode(grid.anchors[slot], candidate)
      && corroboratesParameterCode(codeParts[0], candidate);
    const code = (literal === candidate && id.confidence >= 80) || matched ? candidate : null;
    const reading = cellReading(valueParts);
    const text = reading?.text.toUpperCase();
    const value = reading?.confidence >= 80 && validParameterSetting(text, group) ? text : "";
    const unitReading = cellReading(unitParts);
    const unit = unitReading?.confidence >= 80 ? normalizedParameterUnit(unitReading.text) : "";
    const unitCandidate = !unit && unitParts.length === 1 ? normalizedParameterUnit(unitParts[0].text.normalize("NFKC").trim()) : "";
    return [{ code, candidates: code ? [] : [candidate], slot, value, unit, unitCandidate, unitNeedsReview: !unit && Boolean(unitReading || unitCandidate) }];
  });
}

// The original and its grayscale crop share pixels. Use them to check the
// position and spelling of a disputed value, not as two independent votes.
function nativeParameterValues(lines, grid, group) {
  const values = new Map();
  if (!grid) return values;
  const span = grid.right.x - grid.left.x;
  for (const [slot, line] of grid.anchors.entries()) {
    if (!line || line.confidence < 80) continue;
    const code = line.text.trim().toUpperCase();
    if (!mixedParameterCode.test(code) || (group !== "changed" && !code.startsWith(group + "-"))) continue;
    const x = line.x + line.width / 2;
    const y = line.y + line.height / 2;
    const pitch = slot < 6 ? grid.left.dy : grid.right.dy;
    const parts = lines.filter(part => {
      const dx = (part.x + part.width / 2 - x) / span;
      return dx > 0.12 && dx < 0.39 && Math.abs(part.y + part.height / 2 - y) < pitch * 0.32;
    });
    // A detached sign, point or digit requires manual review.
    if (parts.length !== 1 || parts[0].confidence < 90) continue;
    const value = parts[0].text.normalize("NFKC").trim().replace(/[−–]/g, "-");
    if (validParameterSetting(value, group)) values.set(code, values.has(code) ? "" : value);
  }
  return values;
}

function confirmedParameterValue(a, b, reference, support = 0) {
  if (!a || !b || a === b) {
    const value = a || b;
    return reference && reference !== value ? "" : value;
  }
  if (reference !== a && reference !== b) return "";
  const other = reference === a ? b : a;
  // Two separate supplemental readings must also contain the exact string.
  if (support < 2 || !validParameterSetting(reference) || !validParameterSetting(other)) return "";
  // A missing mark must not win against a visible sign or decimal point.
  const sign = text => text.match(/^[+-]/)?.[0] ?? "";
  if (sign(other) && sign(reference) !== sign(other)) return "";
  if (other.includes(".") && (!reference.includes(".") ||
      other.split(".")[1].length !== reference.split(".")[1].length)) return "";
  return reference;
}

function reconcileParameterRows(primary, secondary, group, references) {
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
    const reference = row.code && row.code === other.code ? references?.get(row.code) : undefined;
    const value = conflict ? "" : confirmedParameterValue(row.value, other.value, reference, other.support);
    const unit = conflict ? "" : agreed(row.unit, other.unit);
    bySlot.set(other.slot, { code, candidates: conflict || code ? [] : candidates, slot: other.slot, value, unit,
      unitNeedsReview: !unit && Boolean(row.unit || other.unit || other.unitNeedsReview) });
  }
  return [...bySlot.values()].filter(row => row.code || group === "changed").sort((a, b) => a.slot - b.slot);
}

function confirmSequentialCandidates(rows) {
  for (const start of [0, 6]) {
    const column = rows.filter(row => row.slot >= start && row.slot < start + 6);
    const confirmed = column.filter(row => row.code);
    if (confirmed.length < 4) continue;
    const offsets = new Set(confirmed.map(row => Number(row.code.split("-")[1]) - row.slot));
    if (offsets.size !== 1) continue;
    const [offset] = offsets;
    for (const row of column) {
      if (!row.code && row.candidates.length === 1 && Number(row.candidates[0].split("-")[1]) === offset + row.slot) {
        row.code = row.candidates[0];
        row.candidates = [];
      }
    }
  }
}

async function readParameterTable(cropped, signal, group, grid) {
  const photo = grid ? null : prepareFactoryParameterPhoto(cropped, 3, 2);
  const layout = grid ? fixedParameterLayout(rectifiedHeight) : undefined;
  return readPhotoWithOcr(grid ? cropped : photo, signal, {
    parse(lines, pixels) {
      const rows = parseDetectedParameterRows(lines, pixels, group, grid);
      if (grid && group !== "changed") confirmSequentialCandidates(rows);
      return rows;
    },
    needsReview: rows => rows.length < 12 || rows.some(row => !row.code || !row.value || !row.unit),
    async supplement(primary = []) {
      const enhanced = photo ?? prepareFactoryParameterPhoto(cropped, 3, 2);
      const secondary = await readSupplementalParameters(cropped, enhanced, signal, group, primary, layout, grid?.nativeValues);
      if (grid?.nativeValues) await confirmSmallUnits(cropped, primary, secondary, signal);
      return reconcileParameterRows(primary, secondary, group, grid?.nativeValues);
    }
  });
}

function parameterCoverage(rows) {
  const complete = rows.filter(row => row.code && row.value);
  return new Set(complete.map(row => row.code)).size;
}

function selectParameterPage(first, corrected, grid) {
  if (grid?.sparse) {
    // A projected column is a sampling aid only. Blank slots or a different
    // identifier on the second pass must never create rows or displace a read.
    corrected = corrected.filter(row => row.code && grid.anchors[row.slot]?.text === row.code);
    if (first.some(row => !row.code || !corrected.some(other => other.code === row.code))) return first;
  }
  const gain = parameterCoverage(corrected) - parameterCoverage(first);
  const units = rows => rows.filter(row => row.code && row.value && row.unit).length;
  if (gain < 0 || (!gain && units(corrected) <= units(first))) return first;
  // The two crops may number rows differently. Only compare fields by unique code.
  return corrected.map(row => {
    if (!row.code) return row;
    const matches = first.filter(other => other.code === row.code);
    if (matches.length !== 1) return row;
    const [previous] = matches;
    const value = row.value && previous.value && row.value !== previous.value ? "" : row.value || previous.value;
    const conflict = row.unit && previous.unit && row.unit !== previous.unit;
    const unit = conflict ? "" : row.unit || previous.unit;
    return { ...row, value, unit, unitNeedsReview: !unit && Boolean(conflict || row.unitNeedsReview) };
  });
}

async function readHmiParameterPhoto(image, signal, group) {
  const cropped = prepareSoftwareVersionPhoto(image);
  let native;
  // At the detector's native resolution the fixed smoothing kernel can be
  // wider than a stroke. Try an unfiltered crop before the enhanced fallback.
  if (Math.max(image.naturalWidth, image.naturalHeight) <= 960) {
    try {
      native = await readPhotoWithOcr(cropped, signal, {
        parse(lines) {
          const grid = locateParameterGrid(lines);
          if (!grid) return null;
          return { values: nativeParameterValues(lines, grid, group), count: grid.anchors.filter(Boolean).length };
        }
      });
    } catch {
      signal.throwIfAborted();
    }
  }
  const useGray = native?.values.size >= 2;
  let rows = useGray ? [] : await readParameterTable(cropped, signal, group);
  let references;
  if (parameterCoverage(rows) < 12 || rows.some(row => row.unitNeedsReview)) {
    try {
      const canvas = hmiPhotoCanvas(image);
      const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
      const grid = await readPhotoWithOcr(pixels, signal, {
        parse(lines) {
          const grid = locateParameterGrid(lines) ?? locateSparseParameterGrid(lines, group);
          if (grid && useGray) {
            const raw = nativeParameterValues(lines, grid, group);
            grid.nativeValues = new Map([...raw].filter(([code, value]) => value && native.values.get(code) === value));
          }
          return grid;
        }
      });
      if (grid) {
        references = grid.nativeValues;
        const corrected = await readParameterTable(await rectifyParameterGrid(canvas, grid), signal, group, grid);
        rows = selectParameterPage(rows, corrected, grid);
      }
    } catch {
      signal.throwIfAborted();
    }
  }
  if (useGray && (parameterCoverage(rows) < native.count || rows.some(row => row.unitNeedsReview))) {
    // Retain the older enhanced pass as a fallback if grayscale left holes.
    try {
      const enhanced = await readParameterTable(cropped, signal, group);
      // Do not let fallback overwrite a signed or decimal reading with a conflicting one.
      const consistent = enhanced.filter(row => !references?.get(row.code) || references.get(row.code) === row.value);
      if (rows.every(row => row.code && consistent.some(other => other.code === row.code))) {
        rows = selectParameterPage(rows, consistent);
      }
    } catch (error) {
      signal.throwIfAborted();
      if (!rows.length) throw error;
    }
  }
  if (!rows.some(row => row.code)) return [];
  return rows.filter(row => row.code || group === "changed");
}

function describeParameterPhoto(rows) {
  if (!rows.length) return "未识别到功能码 · 可重试";
  const codes = rows.filter(row => row.code).length;
  const values = rows.filter(row => row.value).length;
  const units = rows.filter(row => row.unit).length;
  const confirmed = parameterCoverage(rows.filter(row => !row.unitNeedsReview));
  const review = rows.length - confirmed;
  return "功能码 " + codes + " · 设定值 " + values + " · 单位 " + units + " · 待核对 " + review + " 行";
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
  const resultsHeading = card.querySelector(".factory-results > h3");
  const form = card.querySelector(".parameter-entry form");
  const feedback = card.querySelector(".parameter-feedback");
  const { code: codeField, value: valueField, unit: unitField } = form.elements;
  const prefix = group === "changed" ? "" : group + "-";
  form.querySelector(".parameter-prefix").textContent = prefix;
  codeField.placeholder = prefix ? "00" : "A0-05";
  if (prefix) codeField.inputMode = "numeric";
  form.setAttribute("aria-label", "手动添加 · " + title);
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
  const manual = new Map();
  const correctedCodes = new WeakMap();
  const photoNumbers = new WeakMap();
  let nextPhotoNumber = 0;
  let currentResults = [];
  const displayFields = document.querySelectorAll(`input[data-parameter-code^="${group}-"]`);

  function notify(message, error = false) {
    feedback.classList.toggle("is-error", error);
    feedback.textContent = message;
  }

  function findConflict(row, value, unit) {
    if (!row) return;
    const existingValue = row.querySelector('[data-property="value"]').value.trim();
    const existingUnit = row.querySelector('[data-property="unit"]').value.trim();
    if (existingValue && value && existingValue !== value) {
      return { field: valueField, message: "设定值不一致（已有 " + existingValue + "，新输入 " + value + "），请核对。" };
    }
    if (existingUnit && unit && existingUnit !== unit) {
      return { field: unitField, message: "单位不一致（已有 " + existingUnit + "，新输入 " + unit + "），请核对。" };
    }
    if (row.querySelector(".factory-issue") && row.classList.contains("needs-review")) {
      return { field: valueField, message: "已有多条不同读数，请先在明细中核对。" };
    }
  }

  form.addEventListener("input", () => notify(""));
  form.addEventListener("submit", event => {
    event.preventDefault();
    const enteredCode = codeField.value.trim().toUpperCase();
    const code = prefix && /^\d$/.test(enteredCode) ? prefix + "0" + enteredCode : prefix + enteredCode;
    const value = valueField.value.trim();
    const unit = unitField.value.trim();
    if (!mixedParameterCode.test(code)) {
      notify(prefix ? "功能码只需输入 1 至 3 位数字，例如 07。" : "请输入完整功能码，例如 A0-05。", true);
      codeField.select();
      return;
    }
    if (!value) {
      notify("请输入设定值。", true);
      valueField.focus();
      return;
    }
    const existing = rows.querySelector(`tr[data-code="${code}"]`);
    const conflict = findConflict(existing, value, unit);
    if (conflict) {
      notify(code + " " + conflict.message, true);
      conflict.field.select();
      return;
    }
    const previous = manual.get(code);
    manual.set(code, { code, value, unit: unit || previous?.unit || "" });
    const edit = edits.get(code);
    if (edit && !edit.value?.trim()) delete edit.value;
    if (edit && unit && !edit.unit?.trim()) delete edit.unit;
    render(currentResults);
    notify(code + (existing ? " 已合并。" : " 已添加。"));
    form.reset();
    codeField.focus();
  });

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
    summary.textContent = !total ? "暂无参数。"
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
    // Drop photo overrides when their last source disappears, even if a manual entry remains.
    for (const code of edits.keys()) {
      if (mixedParameterCode.test(code) && !parameters.has(code)) edits.delete(code);
    }
    for (const [code, entry] of manual) {
      const readings = parameters.get(code) ?? [];
      readings.push(entry);
      parameters.set(code, readings);
    }
    const active = document.activeElement;
    const editing = rows.contains(active) && active instanceof HTMLInputElement;
    const caret = editing ? [active.selectionStart, active.selectionEnd] : null;
    let resumeEditing;
    const entries = [...parameters].sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
    rows.replaceChildren(...entries.map(([rowKey, readings]) => {
      const { code } = readings[0];
      const manualEntry = manual.get(code);
      const photos = readings.filter(reading => reading.photo);
      const row = document.createElement("tr");
      row.dataset.code = code ?? "";
      row.dataset.rowKey = rowKey;
      const codeCell = row.insertCell();
      const editsForCode = Object.assign({}, ...photos.map(reading => edits.get(reading.photoRow)), edits.get(rowKey));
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
          input.value = corrected;
          if (corrected === code) return;
          const destination = rows.querySelector(`tr[data-code="${corrected}"]`);
          const value = row.querySelector('[data-property="value"]').value.trim();
          const unit = row.querySelector('[data-property="unit"]').value.trim();
          const conflict = findConflict(destination, value, unit);
          if (conflict) {
            input.value = code ?? "";
            notify(corrected + " " + conflict.message, true);
            return;
          }
          if (manualEntry) {
            manual.delete(code);
            const target = manual.get(corrected);
            manual.set(corrected, { code: corrected, value: value || target?.value || manualEntry.value,
              unit: unit || target?.unit || manualEntry.unit });
          }
          for (const { photo, slot } of photos) {
            const slots = correctedCodes.get(photo) ?? new Map();
            slots.set(slot, corrected);
            correctedCodes.set(photo, slots);
          }
          if (edits.has(rowKey)) {
            edits.set(corrected, { ...editsForCode, ...edits.get(corrected) });
            edits.delete(rowKey);
          }
          notify(destination ? corrected + " 已合并。" : "");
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
          if (manualEntry) manualEntry[property] = input.value.trim();
          if (photos.length) {
            editsForCode[property] = input.value;
            edits.set(rowKey, editsForCode);
          }
          notify("");
          refreshSummary();
          updateReview();
        });
        row.insertCell().append(input);
      }
      const source = row.insertCell();
      if (manualEntry) {
        const label = document.createElement("span");
        label.className = "manual-source";
        const remove = document.createElement("button");
        remove.type = "button";
        remove.textContent = "移除";
        remove.setAttribute("aria-label", "移除手动录入的 " + code);
        remove.addEventListener("click", () => {
          manual.delete(code);
          render(currentResults);
          notify("已移除 " + code + " 的手动录入。");
        });
        label.append("手动录入", remove);
        source.append(label);
      }
      for (const photo of new Set(photos.map(reading => reading.photo))) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "factory-source";
        button.textContent = photo.filename;
        button.addEventListener("click", () => openPhotoPreview(title, photo.image));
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
        const differences = [];
        if (valueSet.size > 1) differences.push("设定值 " + [...valueSet].join(" / "));
        if (unitSet.size > 1) differences.push("单位 " + [...unitSet].join(" / "));
        issue.textContent = (manualEntry ? "手动录入与照片读数不一致" : "照片读数不一致") + "（" + differences.join("，") + "）";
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
    describe: describeParameterPhoto,
    render
  });
}
