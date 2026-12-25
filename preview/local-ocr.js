"use strict";

let tesseractAssets;

function loadTesseractAssets() {
  if (window.hmiNameplateOcrAssets) return Promise.resolve(window.hmiNameplateOcrAssets);
  if (!tesseractAssets) {
    tesseractAssets = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "vendor/nameplate-ocr-assets.js";
      script.onload = () => {
        script.remove();
        if (window.hmiNameplateOcrAssets) resolve(window.hmiNameplateOcrAssets);
        else reject(new Error("Missing OCR assets"));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error("Unable to load OCR assets"));
      };
      document.head.append(script);
    }).catch(error => {
      tesseractAssets = null;
      throw error;
    });
  }
  return tesseractAssets;
}

// This runs inside a worker together with the vendored Tesseract core.
function tesseractOcrWorker() {
  async function decompress(encoded) {
    const compressed = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const input = new ReadableStream({
      start(controller) {
        controller.enqueue(compressed);
        controller.close();
      }
    });
    const expanded = input.pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(expanded).arrayBuffer());
  }

  self.onmessage = async ({ data: { wasm, model, language, photo, pageMode, whitelist, regions } }) => {
    try {
      const engine = await TesseractCore({ wasmBinary: await decompress(wasm) });
      engine.FS.writeFile("/" + language + ".traineddata", await decompress(model));
      const api = new engine.TessBaseAPI();
      if (api.Init(null, language, 1) !== 0) throw new Error("OCR initialization failed");
      engine.FS.writeFile("/input", new Uint8Array(photo));
      api.SetVariable("tessedit_pageseg_mode", pageMode);
      if (api.SetImageFile(1, 0) !== 0) throw new Error("OCR failed");
      const recognize = characters => {
        api.SetVariable("tessedit_char_whitelist", characters || "");
        if (api.Recognize(null) !== 0) throw new Error("OCR failed");
        return { text: api.GetUTF8Text(), words: api.GetTSVText() };
      };
      if (regions) {
        self.postMessage({ regions: regions.map(({ x, y, width, height, characters }) => {
          api.SetRectangle(x, y, width, height);
          return recognize(characters);
        }) });
      } else {
        self.postMessage(recognize(whitelist));
      }
    } catch (error) {
      self.postMessage({ error: error.message });
    }
  };
}

async function recognizeSupplementalText(preparedPhoto, signal, { pageMode = "6", whitelist = "", regions, language = "chi_sim" } = {}) {
  // Read the canvas blob in its owning document before transferring it to the worker.
  const [assets, photo] = await Promise.all([
    loadTesseractAssets(),
    Promise.resolve(preparedPhoto).then(blob => blob.arrayBuffer())
  ]);
  const model = language === "eng" ? assets.english : assets.model;
  return runPhotoWorker(assets.core + "\n(" + tesseractOcrWorker.toString() + ")();",
    { wasm: assets.wasm, model, language, photo, pageMode, whitelist, regions }, [photo], signal);
}

async function runPhotoWorker(source, payload, transfers, signal) {
  if (signal.aborted) throw signal.reason;
  const url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
  let worker;
  let onAbort;
  try {
    worker = new Worker(url);
    return await new Promise((resolve, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data);
      worker.onerror = reject;
      worker.postMessage(payload, transfers);
    });
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
    worker?.terminate();
    URL.revokeObjectURL(url);
  }
}

function tesseractWords(tsv) {
  return tsv.split("\n").flatMap(row => {
    const [level, , , , , , x, y, width, height, confidence, text] = row.split("\t");
    return level === "5" && text?.trim()
      ? [{ text: text.normalize("NFKC").trim(), x: +x, y: +y, width: +width, height: +height, confidence: +confidence }]
      : [];
  });
}

// This worker runs the PP-OCR detector and recognizer entirely from the HTML attachment.
function paddleOcrWorker() {
  async function inflate(encoded) {
    const bytes = Uint8Array.from(atob(encoded), ch => ch.charCodeAt(0));
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  self.onmessage = async ({ data: { assets, image } }) => {
    const urls = [];
    function assetUrl(source, type = "text/javascript") {
      const url = URL.createObjectURL(new Blob([source], { type }));
      urls.push(url);
      return url;
    }
    try {
      const [ort, ocr, wasm, det, rec] = await Promise.all([
        import(assetUrl(assets.ort)), import(assetUrl(assets.esearch)),
        inflate(assets.wasm), inflate(assets.det), inflate(assets.rec)
      ]);
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = { mjs: assetUrl(assets.loader), wasm: assetUrl(wasm, "application/wasm") };
      ort.env.wasm.initTimeout = 20000;
      const engine = await ocr.init({
        ort, ortOption: { executionProviders: ["wasm"] },
        // The detector resizes the page and the recognizer resamples each box.
        // Set the readback hint on the first 2D context request, as on the page.
        canvas(width, height) {
          const canvas = new OffscreenCanvas(width, height);
          canvas.getContext("2d", { willReadFrequently: true });
          return canvas;
        },
        det: { input: det.buffer, ratio: Math.min(1, 960 / Math.max(image.width, image.height)) },
        rec: { input: rec.buffer, decodeDic: assets.keys, optimize: { space: false } }
      });
      const boxes = await engine.det(image);
      const lines = await engine.recRaw(boxes, { topK: 1 });
      self.postMessage(lines.map(({ text, box }) => {
        const chars = text.map(candidates => candidates[0]).filter(ch => ch.t);
        return { text: chars.map(ch => ch.t).join(""), scores: chars.map(ch => ch.mean), box };
      }));
    } catch (error) {
      self.postMessage({ error: String(error.message || error) });
    } finally {
      for (const url of urls) URL.revokeObjectURL(url);
    }
  };
}

let paddleAssets;
let paddleQueue = Promise.resolve();

async function detectPhotoText(image, signal) {
  signal.throwIfAborted();
  let pixels = image;
  if (!(image instanceof ImageData)) {
    const bitmap = await createImageBitmap(image);
    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 2300 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      pixels = context.getImageData(0, 0, canvas.width, canvas.height);
    } finally {
      bitmap.close();
    }
  }
  paddleAssets ??= JSON.parse(document.getElementById("paddle-ocr-assets").textContent);
  const detections = await runPhotoWorker("(" + paddleOcrWorker.toString() + ")();",
    { assets: paddleAssets, image: pixels }, [], signal);
  const lines = detections.filter(line => line.text.trim() && line.scores.length).map(line => {
    const xs = line.box.map(point => point[0]);
    const ys = line.box.map(point => point[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { ...line, x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y,
      confidence: Math.min(...line.scores) * 100 };
  });
  return { lines, pixels };
}

// All photo readers enter here. Serialize neural inference across upload areas to bound WASM memory.
async function readPhotoWithOcr(source, signal, { parse, needsReview, supplement }) {
  let primary;
  try {
    const prepared = await source;
    signal.throwIfAborted();
    const job = paddleQueue.then(() => detectPhotoText(prepared, signal));
    paddleQueue = job.then(() => {}, () => {});
    const { lines, pixels } = await job;
    signal.throwIfAborted();
    primary = parse(lines, pixels);
  } catch (error) {
    signal.throwIfAborted();
    if (!supplement) throw error;
  }
  if (!supplement || (primary !== undefined && !needsReview(primary))) return primary;
  try {
    const result = await supplement(primary);
    signal.throwIfAborted();
    return result;
  } catch (error) {
    signal.throwIfAborted();
    if (primary === undefined) throw error;
    return primary;
  }
}

function setupPhotoRecognition({ label, readPhoto, describe, render }) {
  const photos = new Map();
  let queue = Promise.resolve();
  const update = () => render([...photos].flatMap(([photo, entry]) => entry.result ? [{ photo, result: entry.result }] : []));

  function enqueue(photo) {
    const entry = photos.get(photo);
    if (entry.job) return;
    const job = new AbortController();
    entry.job = job;
    entry.status.textContent = "等待识别";
    queue = queue.then(async () => {
      if (job.signal.aborted) return;
      entry.status.textContent = "正在识别";
      try {
        const result = await readPhoto(photo.image, job.signal);
        if (job.signal.aborted) return;
        entry.result = result;
        entry.status.textContent = describe(result);
        update();
      } catch {
        if (!job.signal.aborted) entry.status.textContent = "识别失败 · 可重试";
      } finally {
        entry.job = null;
      }
    });
  }

  return {
    label,
    added: added => {
      for (const photo of added) {
        const status = document.createElement("span");
        status.className = "photo-reading";
        status.setAttribute("role", "status");
        photo.item.querySelector(".photo-name").after(status);
        photos.set(photo, { status });
        enqueue(photo);
      }
    },
    removed: photo => {
      photos.get(photo)?.job?.abort();
      photos.delete(photo);
      update();
    },
    recognize: enqueue
  };
}
