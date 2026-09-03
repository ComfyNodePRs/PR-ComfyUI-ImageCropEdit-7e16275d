import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";

const NODE_CLASS = "ImageCropEdit";
const MIN_CROP = 8;
const MAX_CROP = 8192;
const MIN_SCALE = 0.05;
const MAX_SCALE = 32;
const MIN_ROTATION = -45;
const MAX_ROTATION = 45;
const PX_PER_DEG = 5;
const HANDLE_HIT = 16;
const MAX_HISTORY = 20;
const ANCHOR_COLOR = "#ffd60a";
const ANCHOR_RADIUS = 8;
const ANCHOR_HIT = 16;
const ASPECTS = [
  ["free", "Free"],
  ["original", "Original"],
  ["1:1", "1:1"],
  ["4:3", "4:3"],
  ["3:4", "3:4"],
  ["16:9", "16:9"],
  ["9:16", "9:16"],
];

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function hideWidget(widget) {
  if (!widget) return;
  widget.hidden = true;
  widget.computeSize = () => [0, -4];
}

function hideInternalWidgets(node) {
  hideWidget(getWidget(node, "crop_data"));
  hideWidget(getWidget(node, "fill_color"));
  for (const input of node.inputs || []) {
    if (input?.name === "crop_data" || input?.name === "fill_color") {
      input.hidden = true;
    }
  }
}

function getWidget(node, name) {
  return node.widgets?.find((widget) => widget.name === name);
}

function defaultState() {
  return {
    version: 1,
    rotation: 0,
    rotation90: 0,
    scale: 1,
    panX: 0,
    panY: 0,
    offsetX: 0,
    offsetY: 0,
    cropW: 0,
    cropH: 0,
    anchorX: null,
    anchorY: null,
    aspect: "free",
    userModified: false,
  };
}

function readCropData(node) {
  const widget = getWidget(node, "crop_data");
  let data = {};
  try {
    data = JSON.parse(widget?.value || "{}") || {};
  } catch {
    data = {};
  }
  return { ...defaultState(), ...data };
}

function writeCropData(node, data, markGraph = true) {
  const widget = getWidget(node, "crop_data");
  const payload = {
    version: 1,
    rotation: data.rotation,
    rotation90: data.rotation90,
    scale: data.scale,
    panX: data.panX,
    panY: data.panY,
    offsetX: data.offsetX || 0,
    offsetY: data.offsetY || 0,
    cropW: data.cropW,
    cropH: data.cropH,
    anchorX: data.anchorX ?? null,
    anchorY: data.anchorY ?? null,
    aspect: data.aspect,
    userModified: data.userModified,
  };
  if (widget) widget.value = JSON.stringify(payload);
  Object.assign(node.icState, payload);
  if (markGraph) node.setDirtyCanvas(true, true);
}

function totalRotation(state) {
  return Number(state.rotation || 0) + Number(state.rotation90 || 0);
}

function aspectRatio(aspect, imgW, imgH) {
  if (aspect === "original") {
    if (imgW <= 0 || imgH <= 0) return null;
    return imgW / imgH;
  }
  if (!aspect || aspect === "free" || !aspect.includes(":")) return null;
  const [aw, ah] = aspect.split(":").map(Number);
  if (!aw || !ah) return null;
  return aw / ah;
}

function rotateVec(x, y, deg) {
  const theta = (deg * Math.PI) / 180;
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);
  return [x * cosT - y * sinT, x * sinT + y * cosT];
}

function fitScaleToCanvas(imgW, imgH, rotationDeg) {
  if (imgW <= 0 || imgH <= 0) return 1;
  const theta = (rotationDeg * Math.PI) / 180;
  const cosA = Math.abs(Math.cos(theta));
  const sinA = Math.abs(Math.sin(theta));
  const aabbW = imgW * cosA + imgH * sinA;
  const aabbH = imgW * sinA + imgH * cosA;
  if (aabbW <= 0 || aabbH <= 0) return 1;
  return clamp(Math.min(imgW / aabbW, imgH / aabbH), MIN_SCALE, MAX_SCALE);
}

function resolvedAnchor(state, imgW, imgH) {
  const ax = Number(state.anchorX);
  const ay = Number(state.anchorY);
  return [
    Number.isFinite(ax) ? clamp(ax, 0, imgW) : imgW / 2,
    Number.isFinite(ay) ? clamp(ay, 0, imgH) : imgH / 2,
  ];
}

function offsetForPivot(state, imgW, imgH, nextScale, nextRotation, anchorX, anchorY) {
  const ox = Number(state.offsetX) || 0;
  const oy = Number(state.offsetY) || 0;
  const oldScale = Number(state.scale) || 1;
  const vx = anchorX - imgW / 2 - ox;
  const vy = anchorY - imgH / 2 - oy;
  const [lx, ly] = rotateVec(vx, vy, -totalRotation(state));
  const [nvx, nvy] = rotateVec((lx / oldScale) * nextScale, (ly / oldScale) * nextScale, nextRotation);
  return {
    offsetX: anchorX - imgW / 2 - nvx,
    offsetY: anchorY - imgH / 2 - nvy,
  };
}

function sanitize(state, imgW, imgH) {
  const next = { ...defaultState(), ...state };
  const maxW = imgW || MAX_CROP;
  const maxH = imgH || MAX_CROP;
  next.cropW = clamp(Math.round(next.cropW || imgW || 0), 0, Math.min(MAX_CROP, maxW));
  next.cropH = clamp(Math.round(next.cropH || imgH || 0), 0, Math.min(MAX_CROP, maxH));
  next.scale = clamp(Number(next.scale) || 1, MIN_SCALE, MAX_SCALE);
  next.panX = Number(next.panX) || 0;
  next.panY = Number(next.panY) || 0;
  next.offsetX = Number(next.offsetX) || 0;
  next.offsetY = Number(next.offsetY) || 0;
  next.rotation = clamp(Number(next.rotation) || 0, MIN_ROTATION, MAX_ROTATION);
  next.rotation90 = ((Math.round((Number(next.rotation90) || 0) / 90) * 90) % 360 + 360) % 360;
  next.anchorX = next.anchorX == null || next.anchorX === "" ? null : Number(next.anchorX);
  next.anchorY = next.anchorY == null || next.anchorY === "" ? null : Number(next.anchorY);
  return next;
}

function viewUrl(filename, type = "input", subfolder = "") {
  const params = new URLSearchParams({
    filename,
    type,
    subfolder: subfolder || "",
    rand: String(Math.random()),
  });
  return api.apiURL(`/view?${params.toString()}`);
}

function loadImageUrl(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = reject;
    image.src = url;
  });
}

function usableHtmlImage(image) {
  if (!(image instanceof HTMLImageElement)) return null;
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  return width > 0 && height > 0 ? image : null;
}

async function imageFromRef(ref, fallbackType = "temp") {
  if (!ref) return null;
  const html = usableHtmlImage(ref);
  if (html) return html;
  if (typeof ref === "string") {
    if (ref.startsWith("blob:") || ref.startsWith("data:") || ref.startsWith("http") || ref.startsWith("/")) {
      try {
        return await loadImageUrl(ref);
      } catch {
        return null;
      }
    }
    try {
      return await loadImageUrl(viewUrl(ref, fallbackType, ""));
    } catch {
      return null;
    }
  }
  const filename = ref.filename || ref.name || "";
  if (!filename) return null;
  const type = ref.type || fallbackType;
  const subfolder = ref.subfolder || "";
  try {
    return await loadImageUrl(viewUrl(filename, type, subfolder));
  } catch {
    return null;
  }
}

function firstOutputImageRef(outputs) {
  if (!outputs || typeof outputs !== "object") return null;
  for (const key of ["images", "gifs", "source", "source_images"]) {
    const list = outputs[key];
    const first = Array.isArray(list) ? list[0] : list;
    if (first) return first;
  }
  return null;
}

async function imagesFromOutputs(outputs) {
  const first = firstOutputImageRef(outputs);
  if (!first) return null;
  return imageFromRef(first, first?.type || "temp");
}

async function loadFromPreviewBag(previewBag) {
  if (!previewBag) return null;
  const items = Array.isArray(previewBag) ? previewBag : [previewBag];
  for (const item of items) {
    const loaded = await imageFromRef(item, "temp");
    if (loaded) return loaded;
  }
  return null;
}

async function loadFromImageWidget(origin) {
  const imageWidget = origin?.widgets?.find((widget) => widget.name === "image");
  if (!imageWidget?.value) return null;
  let filename = imageWidget.value;
  let subfolder = "";
  if (typeof filename === "object") {
    subfolder = filename.subfolder || "";
    filename = filename.filename || filename.name || "";
  }
  if (typeof filename === "string" && filename.includes("/")) {
    const parts = filename.split("/");
    filename = parts.pop();
    subfolder = subfolder || parts.join("/");
  }
  if (!filename) return null;
  for (const type of ["temp", "output", "input"]) {
    try {
      return await loadImageUrl(viewUrl(filename, type, subfolder));
    } catch {
      /* try next */
    }
  }
  return null;
}

function isFileImageNode(origin) {
  const widget = origin?.widgets?.find((item) => item.name === "image");
  return Boolean(widget?.value);
}

async function resolveOriginImage(origin) {
  if (!origin) return null;

  const fromOutputs = await imagesFromOutputs(app.nodeOutputs?.[origin.id]);
  if (fromOutputs) return fromOutputs;

  const fromPreview = await loadFromPreviewBag(app.nodePreviewImages?.[origin.id]);
  if (fromPreview) return fromPreview;

  if (!isFileImageNode(origin)) return null;

  const fromImgs = usableHtmlImage(origin.imgs?.[origin.imageIndex || 0]) || usableHtmlImage(origin.imgs?.[0]);
  if (fromImgs) return fromImgs;

  return loadFromImageWidget(origin);
}

function connectedOrigin(node) {
  const input = node.inputs?.find((item) => item.name === "image") || node.inputs?.[0];
  if (!input || input.link == null) return null;
  const graph = node.graph || app.graph;
  if (!graph) return null;
  const link = graph.links?.[input.link];
  const originId = link?.origin_id ?? link?.fromId;
  if (originId == null) return null;
  return graph.getNodeById?.(originId) || null;
}

function upstreamNodeIds(node) {
  const ids = new Set([String(node.id)]);
  const graph = node.graph || app.graph;
  if (!graph) return ids;
  const queue = [node];
  while (queue.length) {
    const current = queue.shift();
    for (const input of current?.inputs || []) {
      if (input?.link == null) continue;
      const link = graph.links?.[input.link];
      const originId = link?.origin_id ?? link?.fromId;
      if (originId == null || ids.has(String(originId))) continue;
      ids.add(String(originId));
      const origin = graph.getNodeById?.(originId);
      if (origin) queue.push(origin);
    }
  }
  return ids;
}

function injectStyles() {
  if (document.getElementById("image-crop-edit-css")) return;
  const link = document.createElement("link");
  link.id = "image-crop-edit-css";
  link.rel = "stylesheet";
  link.href = new URL("./image_crop_edit.css", import.meta.url).href;
  document.head.appendChild(link);
}

function imageSize(image) {
  if (!image) return [0, 0];
  return [image.naturalWidth || image.width, image.naturalHeight || image.height];
}

function applyAspectToRect(left, top, right, bottom, handle, ratio) {
  if (!ratio) return [left, top, right, bottom];
  let width = right - left;
  let height = bottom - top;
  const vertical = handle === "n" || handle === "s";
  const horizontal = handle === "e" || handle === "w";
  if (vertical) {
    width = height * ratio;
    const cx = (left + right) / 2;
    left = cx - width / 2;
    right = cx + width / 2;
  } else if (horizontal) {
    height = width / ratio;
    const cy = (top + bottom) / 2;
    top = cy - height / 2;
    bottom = cy + height / 2;
  } else {
    if (width / height > ratio) width = height * ratio;
    else height = width / ratio;
    if (handle.includes("w")) left = right - width;
    else right = left + width;
    if (handle.includes("n")) top = bottom - height;
    else bottom = top + height;
  }
  return [left, top, right, bottom];
}

function createEditor(node) {
  const root = document.createElement("div");
  root.className = "ic-root";
  root.dataset.captureWheel = "true";
  root.innerHTML = `
    <div class="ic-header">
      <div class="ic-title">Image Crop Edit</div>
      <div class="ic-size">
        <input type="number" class="ic-width" min="8" max="8192" step="1" />
        <span>×</span>
        <input type="number" class="ic-height" min="8" max="8192" step="1" />
        <input type="color" class="ic-fill" title="fill" />
      </div>
    </div>
    <div class="ic-stage">
      <canvas class="ic-preview"></canvas>
      <div class="ic-empty">Connect an image to crop. A Load Image node appears immediately. If the image comes from Resize or another process, press play on this node.</div>
    </div>
    <div class="ic-aspects"></div>
    <div class="ic-dial-wrap">
      <div class="ic-angle">0.0°</div>
      <div class="ic-dial">
        <canvas></canvas>
        <div class="ic-dial-needle"></div>
      </div>
    </div>
    <div class="ic-actions">
      <button data-act="reset">Reset</button>
      <button data-act="undo" disabled>Undo</button>
      <button data-act="rot90">Rotate 90°</button>
    </div>
    <div class="ic-status"></div>
  `;

  const canvas = root.querySelector(".ic-preview");
  const emptyEl = root.querySelector(".ic-empty");
  const statusEl = root.querySelector(".ic-status");
  const widthInput = root.querySelector(".ic-width");
  const heightInput = root.querySelector(".ic-height");
  const fillInput = root.querySelector(".ic-fill");
  const angleEl = root.querySelector(".ic-angle");
  const aspectsEl = root.querySelector(".ic-aspects");
  const dial = root.querySelector(".ic-dial");
  const dialCanvas = dial.querySelector("canvas");
  const ctx = canvas.getContext("2d");
  const dialCtx = dialCanvas.getContext("2d");

  let image = null;
  let lastInputW = 0;
  let lastInputH = 0;
  const history = [];
  let wheelHistoryArmed = true;
  let wheelHistoryTimer = 0;
  const drag = {
    active: false,
    mode: null,
    handle: null,
    startX: 0,
    startY: 0,
    startState: null,
    startCrop: null,
    pointerId: null,
  };

  for (const [id, label] of ASPECTS) {
    const button = document.createElement("button");
    button.className = "ic-aspect";
    button.dataset.aspect = id;
    button.textContent = label;
    button.addEventListener("click", () => setAspect(id));
    aspectsEl.appendChild(button);
  }

  const stopGraph = (event) => event.stopPropagation();
  for (const type of ["pointerdown", "pointermove", "pointerup", "wheel", "dblclick", "contextmenu"]) {
    root.addEventListener(type, stopGraph);
  }

  function imgSize() {
    return imageSize(image);
  }

  function hasImage() {
    const [imgW, imgH] = imgSize();
    return Boolean(image && imgW > 0 && imgH > 0);
  }

  function current() {
    const [imgW, imgH] = imgSize();
    if (!imgW || !imgH) {
      return { ...defaultState(), ...node.icState, cropW: 0, cropH: 0 };
    }
    return clampStateToCanvas(sanitize(node.icState, imgW, imgH), imgW, imgH);
  }

  function historySnapshot() {
    const { version, rotation, rotation90, scale, panX, panY, offsetX, offsetY, cropW, cropH, anchorX, anchorY, aspect, userModified } = node.icState;
    return JSON.stringify({ version, rotation, rotation90, scale, panX, panY, offsetX, offsetY, cropW, cropH, anchorX, anchorY, aspect, userModified });
  }

  function updateUndoButton() {
    const button = root.querySelector('[data-act="undo"]');
    if (button) button.disabled = history.length === 0;
  }

  function pushHistory() {
    const snap = historySnapshot();
    if (history[history.length - 1] === snap) return;
    history.push(snap);
    if (history.length > MAX_HISTORY) history.shift();
    updateUndoButton();
  }

  function undoLast() {
    if (!history.length || !hasImage()) return;
    const prev = JSON.parse(history.pop());
    writeCropData(node, { ...defaultState(), ...prev }, true);
    updateUndoButton();
    render();
  }

  function commit(partial, markGraph = false, recordHistory = markGraph) {
    const [imgW, imgH] = imgSize();
    if (!imgW || !imgH) return;
    if (recordHistory) pushHistory();
    let next = sanitize({ ...node.icState, ...partial, userModified: true }, imgW, imgH);
    next = clampStateToCanvas(next, imgW, imgH);
    writeCropData(node, next, markGraph);
    render();
  }

  function commitAroundAnchor(partial, markGraph = false, recordHistory = markGraph) {
    const [imgW, imgH] = imgSize();
    if (!imgW || !imgH) return;
    const state = current();
    const nextScale = partial.scale != null ? partial.scale : state.scale;
    const nextRotation = (partial.rotation != null ? partial.rotation : state.rotation)
      + (partial.rotation90 != null ? partial.rotation90 : state.rotation90);
    const [ax, ay] = resolvedAnchor(state, imgW, imgH);
    const pivoted = offsetForPivot(state, imgW, imgH, nextScale, nextRotation, ax, ay);
    const crop = cropCanvasRect(state, imgW, imgH);
    commit({
      ...partial,
      offsetX: pivoted.offsetX,
      offsetY: pivoted.offsetY,
      panX: imgW / 2 + pivoted.offsetX - (crop.x + crop.w / 2),
      panY: imgH / 2 + pivoted.offsetY - (crop.y + crop.h / 2),
    }, markGraph, recordHistory);
  }

  function clampStateToCanvas(state, imgW, imgH) {
    const offsetX = Number(state.offsetX) || 0;
    const offsetY = Number(state.offsetY) || 0;
    const cropW = clamp(Math.round(state.cropW || imgW), MIN_CROP, imgW);
    const cropH = clamp(Math.round(state.cropH || imgH), MIN_CROP, imgH);
    const crop = cropCanvasRect({ ...state, cropW, cropH, offsetX, offsetY }, imgW, imgH);
    const left = clamp(crop.x, 0, imgW - cropW);
    const top = clamp(crop.y, 0, imgH - cropH);
    const [anchorX, anchorY] = resolvedAnchor(state, imgW, imgH);
    return {
      ...state,
      offsetX,
      offsetY,
      cropW,
      cropH,
      anchorX,
      anchorY,
      panX: imgW / 2 + offsetX - (left + cropW / 2),
      panY: imgH / 2 + offsetY - (top + cropH / 2),
    };
  }

  function cropCanvasRect(state, imgW, imgH) {
    const width = imgW || imgSize()[0];
    const height = imgH || imgSize()[1];
    if (!width || !height || !state.cropW || !state.cropH) {
      return { x: 0, y: 0, w: 0, h: 0 };
    }
    const offsetX = Number(state.offsetX) || 0;
    const offsetY = Number(state.offsetY) || 0;
    const cx = width / 2 + offsetX - state.panX;
    const cy = height / 2 + offsetY - state.panY;
    return {
      x: cx - state.cropW / 2,
      y: cy - state.cropH / 2,
      w: state.cropW,
      h: state.cropH,
    };
  }

  function viewTransform() {
    const [imgW, imgH] = imgSize();
    const viewW = Math.max(1, canvas.clientWidth || 1);
    const viewH = Math.max(1, canvas.clientHeight || 1);
    const canvasW = imgW || 1;
    const canvasH = imgH || 1;
    const scale = Math.min(viewW / (canvasW * 1.06), viewH / (canvasH * 1.06));
    return {
      scale,
      ox: (viewW - canvasW * scale) / 2,
      oy: (viewH - canvasH * scale) / 2,
      viewW,
      viewH,
      canvasW,
      canvasH,
    };
  }

  function clientToLocal(el, clientX, clientY) {
    const rect = el.getBoundingClientRect();
    const [cssW, cssH] = cssSize(el);
    return {
      x: rect.width ? ((clientX - rect.left) * cssW) / rect.width : 0,
      y: rect.height ? ((clientY - rect.top) * cssH) / rect.height : 0,
    };
  }

  function eventToWorld(event) {
    const local = clientToLocal(canvas, event.clientX, event.clientY);
    const view = viewTransform();
    return {
      x: (local.x - view.ox) / view.scale,
      y: (local.y - view.oy) / view.scale,
    };
  }

  function cropRectView() {
    if (!hasImage()) return { x: 0, y: 0, w: 0, h: 0 };
    const view = viewTransform();
    const [imgW, imgH] = imgSize();
    const crop = cropCanvasRect(current(), imgW, imgH);
    if (crop.w <= 0 || crop.h <= 0) return { x: 0, y: 0, w: 0, h: 0 };
    return {
      x: view.ox + crop.x * view.scale,
      y: view.oy + crop.y * view.scale,
      w: crop.w * view.scale,
      h: crop.h * view.scale,
    };
  }

  function canvasRectView() {
    const view = viewTransform();
    return {
      x: view.ox,
      y: view.oy,
      w: view.canvasW * view.scale,
      h: view.canvasH * view.scale,
    };
  }

  function pointerOnCanvas(clientX, clientY) {
    return clientToLocal(canvas, clientX, clientY);
  }

  function anchorViewPos() {
    const [imgW, imgH] = imgSize();
    if (!imgW || !imgH) return null;
    const view = viewTransform();
    const [ax, ay] = resolvedAnchor(current(), imgW, imgH);
    return { x: view.ox + ax * view.scale, y: view.oy + ay * view.scale };
  }

  function hitAnchor(clientX, clientY) {
    if (!hasImage()) return false;
    const point = anchorViewPos();
    if (!point) return false;
    const { x, y } = pointerOnCanvas(clientX, clientY);
    const dx = x - point.x;
    const dy = y - point.y;
    return dx * dx + dy * dy <= ANCHOR_HIT * ANCHOR_HIT;
  }

  function hitHandle(clientX, clientY) {
    if (!hasImage()) return null;
    const { x, y } = pointerOnCanvas(clientX, clientY);
    const box = cropRectView();
    if (box.w <= 1 || box.h <= 1) return null;
    const points = {
      nw: [box.x, box.y],
      ne: [box.x + box.w, box.y],
      sw: [box.x, box.y + box.h],
      se: [box.x + box.w, box.y + box.h],
      n: [box.x + box.w / 2, box.y],
      s: [box.x + box.w / 2, box.y + box.h],
      w: [box.x, box.y + box.h / 2],
      e: [box.x + box.w, box.y + box.h / 2],
    };
    for (const name of ["nw", "ne", "sw", "se", "n", "s", "w", "e"]) {
      const [hx, hy] = points[name];
      if (Math.abs(x - hx) <= HANDLE_HIT && Math.abs(y - hy) <= HANDLE_HIT) return name;
    }
    return null;
  }

  function hitCropInterior(clientX, clientY) {
    if (!hasImage()) return false;
    const { x, y } = pointerOnCanvas(clientX, clientY);
    const box = cropRectView();
    if (box.w <= 1 || box.h <= 1) return false;
    return x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
  }

  function drawImage(view, state, alpha) {
    const [imgW, imgH] = imgSize();
    if (!image || !imgW || !imgH) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(view.ox, view.oy);
    ctx.scale(view.scale, view.scale);
    ctx.translate(imgW / 2 + (Number(state.offsetX) || 0), imgH / 2 + (Number(state.offsetY) || 0));
    ctx.rotate((totalRotation(state) * Math.PI) / 180);
    ctx.scale(state.scale, state.scale);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, -imgW / 2, -imgH / 2);
    ctx.restore();
  }

  function drawHandles(box) {
    const t = 3;
    const len = Math.max(14, Math.min(28, box.w / 5, box.h / 5));
    ctx.strokeStyle = "#fff";
    ctx.fillStyle = "#fff";
    ctx.lineWidth = t;
    ctx.lineCap = "square";
    const corners = [
      [box.x, box.y, 1, 1],
      [box.x + box.w, box.y, -1, 1],
      [box.x, box.y + box.h, 1, -1],
      [box.x + box.w, box.y + box.h, -1, -1],
    ];
    for (const [x, y, sx, sy] of corners) {
      ctx.beginPath();
      ctx.moveTo(x, y + sy * len);
      ctx.lineTo(x, y);
      ctx.lineTo(x + sx * len, y);
      ctx.stroke();
    }
    ctx.lineWidth = 2;
    const mids = [
      [box.x + box.w / 2 - len / 2, box.y, len, 0],
      [box.x + box.w / 2 - len / 2, box.y + box.h, len, 0],
      [box.x, box.y + box.h / 2 - len / 2, 0, len],
      [box.x + box.w, box.y + box.h / 2 - len / 2, 0, len],
    ];
    for (const [x, y, dx, dy] of mids) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + dx, y + dy);
      ctx.stroke();
    }
  }

  function cssSize(el) {
    return [Math.round(el.clientWidth || 0), Math.round(el.clientHeight || 0)];
  }

  function fitCanvas(target, context) {
    const ratio = window.devicePixelRatio || 1;
    const [cssW, cssH] = cssSize(target.parentElement || target);
    if (cssW < 8 || cssH < 8) return null;
    const pixelW = Math.max(1, Math.floor(cssW * ratio));
    const pixelH = Math.max(1, Math.floor(cssH * ratio));
    if (target.width !== pixelW || target.height !== pixelH) {
      target.width = pixelW;
      target.height = pixelH;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    return { width: cssW, height: cssH, ratio };
  }

  function drawPreview() {
    const rect = fitCanvas(canvas, ctx);
    if (!rect) return;
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, rect.width, rect.height);

    const state = current();
    const view = viewTransform();
    const board = canvasRectView();
    ctx.fillStyle = "#0a0a0a";
    ctx.fillRect(0, 0, rect.width, rect.height);

    if (!hasImage()) return;

    ctx.save();
    ctx.beginPath();
    ctx.rect(board.x, board.y, board.w, board.h);
    ctx.clip();
    ctx.fillStyle = "#000";
    ctx.fillRect(board.x, board.y, board.w, board.h);
    drawImage(view, state, 0.38);
    ctx.fillStyle = "rgba(0,0,0,0.45)";
    ctx.fillRect(board.x, board.y, board.w, board.h);

    const box = cropRectView();
    if (box.w > 1 && box.h > 1) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      ctx.fillStyle = "#000";
      ctx.fillRect(box.x, box.y, box.w, box.h);
      drawImage(view, state, 1);
      ctx.restore();
    }
    ctx.restore();

    ctx.strokeStyle = "rgba(255,255,255,0.35)";
    ctx.lineWidth = 1;
    ctx.strokeRect(board.x + 0.5, board.y + 0.5, board.w - 1, board.h - 1);

    if (box.w > 1 && box.h > 1) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(board.x, board.y, board.w, board.h);
      ctx.clip();
      ctx.strokeStyle = "rgba(255,255,255,0.92)";
      ctx.lineWidth = 1;
      ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
      ctx.strokeStyle = "rgba(255,255,255,0.28)";
      for (let i = 1; i <= 2; i++) {
        const gx = box.x + (box.w * i) / 3;
        const gy = box.y + (box.h * i) / 3;
        ctx.beginPath();
        ctx.moveTo(gx, box.y);
        ctx.lineTo(gx, box.y + box.h);
        ctx.moveTo(box.x, gy);
        ctx.lineTo(box.x + box.w, gy);
        ctx.stroke();
      }
      drawHandles(box);
      ctx.restore();
    }
    drawAnchor(view, state);
  }

  function drawAnchor(view, state) {
    const [imgW, imgH] = imgSize();
    if (!imgW || !imgH) return;
    const [ax, ay] = resolvedAnchor(state, imgW, imgH);
    const x = view.ox + ax * view.scale;
    const y = view.oy + ay * view.scale;
    const r = ANCHOR_RADIUS;
    const arm = r + 6;
    ctx.save();
    ctx.strokeStyle = ANCHOR_COLOR;
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - arm, y);
    ctx.lineTo(x - r, y);
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + arm, y);
    ctx.moveTo(x, y - arm);
    ctx.lineTo(x, y - r);
    ctx.moveTo(x, y + r);
    ctx.lineTo(x, y + arm);
    ctx.stroke();
    ctx.restore();
  }

  function drawDial() {
    const rect = fitCanvas(dialCanvas, dialCtx);
    if (!rect) return;
    dialCtx.clearRect(0, 0, rect.width, rect.height);
    const rotation = Number(node.icState.rotation) || 0;
    const midX = rect.width / 2;
    const midY = rect.height / 2;
    for (let deg = -45; deg <= 45; deg++) {
      const x = midX + (deg - rotation) * PX_PER_DEG;
      if (x < -8 || x > rect.width + 8) continue;
      const major = deg % 15 === 0;
      const mid = deg % 5 === 0;
      const h = major ? 18 : mid ? 12 : 7;
      dialCtx.strokeStyle = deg === 0 ? "#ffd60a" : major ? "#e4e4e7" : "#71717a";
      dialCtx.lineWidth = major ? 2 : 1;
      dialCtx.lineCap = "round";
      dialCtx.beginPath();
      dialCtx.moveTo(x, midY - h / 2);
      dialCtx.lineTo(x, midY + h / 2);
      dialCtx.stroke();
    }
  }

  function renderChrome() {
    const state = current();
    const ready = hasImage();
    widthInput.value = ready ? String(state.cropW) : "";
    heightInput.value = ready ? String(state.cropH) : "";
    widthInput.disabled = !ready;
    heightInput.disabled = !ready;
    const fill = getWidget(node, "fill_color")?.value || "#000000";
    fillInput.value = fill.length >= 7 ? fill.slice(0, 7) : "#000000";
    const angle = Number(state.rotation) || 0;
    angleEl.textContent = `${angle.toFixed(1)}°`;
    angleEl.classList.toggle("is-on", Math.abs(angle) > 0.05);
    aspectsEl.querySelectorAll(".ic-aspect").forEach((button) => {
      button.classList.toggle("active", button.dataset.aspect === state.aspect);
    });
    const [imgW, imgH] = imgSize();
    emptyEl.style.display = image ? "none" : "flex";
    statusEl.textContent = image
      ? `${imgW}×${imgH}  →  ${state.cropW}×${state.cropH}   ${totalRotation(state).toFixed(1)}°   ${state.scale.toFixed(2)}×`
      : connectedOrigin(node)
        ? (isFileImageNode(connectedOrigin(node))
          ? "Could not read the connected image."
          : "Connected. Press play on this node to fetch the processed input.")
        : "";
  }

  function render() {
    renderChrome();
    drawPreview();
    drawDial();
  }

  function setAspect(aspect) {
    if (!hasImage()) return;
    const [imgW, imgH] = imgSize();
    const state = current();
    if (aspect === "original") {
      commit({
        aspect,
        cropW: imgW || state.cropW,
        cropH: imgH || state.cropH,
        scale: 1,
        panX: 0,
        panY: 0,
        offsetX: 0,
        offsetY: 0,
      }, true);
      return;
    }
    const ratio = aspectRatio(aspect, imgW, imgH);
    let cropW = state.cropW;
    let cropH = state.cropH;
    if (ratio) {
      if (cropW / cropH > ratio) cropW = cropH * ratio;
      else cropH = cropW / ratio;
    }
    commit({ aspect, cropW, cropH }, true);
  }

  function resetTransform() {
    if (!hasImage()) return;
    const [imgW, imgH] = imgSize();
    pushHistory();
    writeCropData(node, {
      ...defaultState(),
      cropW: imgW || 0,
      cropH: imgH || 0,
      anchorX: imgW / 2,
      anchorY: imgH / 2,
      userModified: false,
    }, true);
    render();
  }

  function rotate90Fit() {
    if (!hasImage()) return;
    const [imgW, imgH] = imgSize();
    const state = current();
    const rotation90 = (state.rotation90 + 90) % 360;
    const nextScale = fitScaleToCanvas(imgW, imgH, state.rotation + rotation90);
    commitAroundAnchor({ rotation90, scale: nextScale }, true);
  }

  function setAnchorFromEvent(event) {
    if (!hasImage()) return;
    const [imgW, imgH] = imgSize();
    const world = eventToWorld(event);
    commit({
      anchorX: clamp(world.x, 0, imgW),
      anchorY: clamp(world.y, 0, imgH),
    }, true);
  }

  widthInput.addEventListener("change", () => {
    const [imgW, imgH] = imgSize();
    let cropW = Number(widthInput.value) || current().cropW;
    let cropH = current().cropH;
    const ratio = aspectRatio(node.icState.aspect, imgW, imgH);
    if (ratio) cropH = cropW / ratio;
    commit({ cropW, cropH }, true);
  });
  heightInput.addEventListener("change", () => {
    const [imgW, imgH] = imgSize();
    let cropH = Number(heightInput.value) || current().cropH;
    let cropW = current().cropW;
    const ratio = aspectRatio(node.icState.aspect, imgW, imgH);
    if (ratio) cropW = cropH * ratio;
    commit({ cropW, cropH }, true);
  });
  fillInput.addEventListener("input", () => {
    const widget = getWidget(node, "fill_color");
    if (widget) {
      widget.value = fillInput.value;
      widget.callback?.(fillInput.value);
    }
    render();
  });
  root.querySelector('[data-act="reset"]').addEventListener("click", resetTransform);
  root.querySelector('[data-act="undo"]').addEventListener("click", undoLast);
  root.querySelector('[data-act="rot90"]').addEventListener("click", rotate90Fit);

  function applyCropWorld(left, top, right, bottom) {
    const [imgW, imgH] = imgSize();
    if (right - left < MIN_CROP) {
      if (drag.handle?.includes("w")) left = right - MIN_CROP;
      else right = left + MIN_CROP;
    }
    if (bottom - top < MIN_CROP) {
      if (drag.handle?.includes("n")) top = bottom - MIN_CROP;
      else bottom = top + MIN_CROP;
    }
    const offsetX = Number(drag.startState?.offsetX ?? node.icState.offsetX) || 0;
    const offsetY = Number(drag.startState?.offsetY ?? node.icState.offsetY) || 0;
    commit({
      cropW: right - left,
      cropH: bottom - top,
      offsetX,
      offsetY,
      panX: imgW / 2 + offsetX - (left + right) / 2,
      panY: imgH / 2 + offsetY - (top + bottom) / 2,
    });
  }

  canvas.addEventListener("pointerdown", (event) => {
    if (!hasImage()) return;
    pushHistory();
    const onAnchor = hitAnchor(event.clientX, event.clientY);
    const handle = onAnchor ? null : hitHandle(event.clientX, event.clientY);
    const inside = !onAnchor && !handle && hitCropInterior(event.clientX, event.clientY);
    drag.active = true;
    drag.mode = onAnchor || (!handle && !inside) ? "pan" : handle ? "resize" : "move-crop";
    drag.handle = handle;
    drag.startX = event.clientX;
    drag.startY = event.clientY;
    drag.startState = { ...current() };
    drag.startCrop = cropCanvasRect(drag.startState);
    drag.pointerId = event.pointerId;
    canvas.classList.add(handle ? "resizing" : "dragging");
    canvas.setPointerCapture(event.pointerId);
  });

  canvas.addEventListener("pointermove", (event) => {
    if (!hasImage()) {
      canvas.className = "ic-preview";
      return;
    }
    if (!drag.active) {
      const onAnchor = hitAnchor(event.clientX, event.clientY);
      const handle = onAnchor ? null : hitHandle(event.clientX, event.clientY);
      const inside = !onAnchor && !handle && hitCropInterior(event.clientX, event.clientY);
      canvas.className = "ic-preview" + (onAnchor ? " hit-anchor" : handle ? ` hit-${handle}` : inside ? " hit-move" : "");
      return;
    }
    const view = viewTransform();
    const origin = clientToLocal(canvas, drag.startX, drag.startY);
    const now = clientToLocal(canvas, event.clientX, event.clientY);
    const dx = (now.x - origin.x) / view.scale;
    const dy = (now.y - origin.y) / view.scale;
    if (drag.mode === "pan") {
      const [imgW, imgH] = imgSize();
      const [ax, ay] = resolvedAnchor(drag.startState, imgW, imgH);
      commit({
        offsetX: (drag.startState.offsetX || 0) + dx,
        offsetY: (drag.startState.offsetY || 0) + dy,
        panX: drag.startState.panX + dx,
        panY: drag.startState.panY + dy,
        anchorX: clamp(ax + dx, 0, imgW),
        anchorY: clamp(ay + dy, 0, imgH),
      });
      return;
    }
    const start = drag.startCrop;
    if (drag.mode === "move-crop") {
      applyCropWorld(start.x + dx, start.y + dy, start.x + start.w + dx, start.y + start.h + dy);
      return;
    }
    let left = start.x;
    let top = start.y;
    let right = start.x + start.w;
    let bottom = start.y + start.h;
    const handle = drag.handle;
    if (handle?.includes("w")) left += dx;
    if (handle?.includes("e")) right += dx;
    if (handle?.includes("n")) top += dy;
    if (handle?.includes("s")) bottom += dy;
    const [imgW, imgH] = imgSize();
    const ratio = aspectRatio(drag.startState.aspect, imgW, imgH);
    [left, top, right, bottom] = applyAspectToRect(left, top, right, bottom, handle, ratio);
    applyCropWorld(left, top, right, bottom);
  });

  const endDrag = () => {
    if (drag.pointerId != null && canvas.hasPointerCapture?.(drag.pointerId)) {
      canvas.releasePointerCapture(drag.pointerId);
    }
    const wasActive = drag.active;
    drag.active = false;
    drag.mode = null;
    drag.handle = null;
    drag.pointerId = null;
    canvas.classList.remove("dragging", "resizing");
    if (wasActive) writeCropData(node, current(), true);
  };
  canvas.addEventListener("pointerup", endDrag);
  canvas.addEventListener("pointercancel", endDrag);

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    if (!hasImage()) return;
    const state = current();
    const factor = event.deltaY > 0 ? 0.94 : 1.06;
    const record = wheelHistoryArmed;
    wheelHistoryArmed = false;
    clearTimeout(wheelHistoryTimer);
    wheelHistoryTimer = setTimeout(() => {
      wheelHistoryArmed = true;
    }, 400);
    commitAroundAnchor({ scale: clamp(state.scale * factor, MIN_SCALE, MAX_SCALE) }, false, record);
  }, { passive: false });

  canvas.addEventListener("dblclick", (event) => {
    setAnchorFromEvent(event);
  });

  dial.addEventListener("pointerdown", (event) => {
    if (!hasImage()) return;
    pushHistory();
    drag.active = true;
    drag.mode = "rotate";
    drag.startX = event.clientX;
    drag.startState = { ...current() };
    drag.pointerId = event.pointerId;
    dial.setPointerCapture(event.pointerId);
  });
  dial.addEventListener("pointermove", (event) => {
    if (!drag.active || drag.mode !== "rotate") return;
    const start = clientToLocal(dial, drag.startX, 0);
    const now = clientToLocal(dial, event.clientX, 0);
    const next = clamp(
      drag.startState.rotation - (now.x - start.x) / PX_PER_DEG,
      MIN_ROTATION,
      MAX_ROTATION
    );
    commitAroundAnchor({ rotation: next });
  });
  const endDial = () => {
    if (drag.mode === "rotate") {
      if (drag.pointerId != null && dial.hasPointerCapture?.(drag.pointerId)) {
        dial.releasePointerCapture(drag.pointerId);
      }
      drag.active = false;
      drag.mode = null;
      drag.pointerId = null;
      writeCropData(node, current(), true);
    }
  };
  dial.addEventListener("pointerup", endDial);
  dial.addEventListener("pointercancel", endDial);

  function cropNeedsReset(state, imgW, imgH) {
    const cropW = Number(state.cropW) || 0;
    const cropH = Number(state.cropH) || 0;
    if (lastInputW && lastInputH && (lastInputW !== imgW || lastInputH !== imgH)) return true;
    if (!state.userModified || cropW < MIN_CROP || cropH < MIN_CROP) return true;
    if (cropW > imgW || cropH > imgH) return true;
    const crop = cropCanvasRect(state, imgW, imgH);
    return crop.x + crop.w <= 0 || crop.y + crop.h <= 0 || crop.x >= imgW || crop.y >= imgH;
  }

  function applyLoadedImage(next) {
    if (!next) return false;
    const [imgW, imgH] = imageSize(next);
    if (!imgW || !imgH) return false;
    image = next;
    const sizeChanged = lastInputW && lastInputH && (lastInputW !== imgW || lastInputH !== imgH);
    lastInputW = imgW;
    lastInputH = imgH;
    if (sizeChanged || cropNeedsReset(node.icState, imgW, imgH)) {
      writeCropData(node, {
        ...defaultState(),
        cropW: imgW,
        cropH: imgH,
        anchorX: imgW / 2,
        anchorY: imgH / 2,
        aspect: node.icState.aspect || "free",
        userModified: false,
      }, false);
    } else {
      writeCropData(node, clampStateToCanvas(sanitize(node.icState, imgW, imgH), imgW, imgH), false);
    }
    return true;
  }

  async function loadImage(message) {
    const own = app.nodeOutputs?.[node.id];
    const refs = [
      message?.source?.[0],
      message?.source_images?.[0],
      own?.source?.[0],
      own?.source_images?.[0],
      message?.images?.[0],
    ];
    for (const sourceRef of refs) {
      if (!sourceRef) continue;
      const fromMessage = await imageFromRef(sourceRef, sourceRef.type || "temp");
      if (applyLoadedImage(fromMessage)) return;
    }
    const origin = connectedOrigin(node);
    const next = await resolveOriginImage(origin);
    applyLoadedImage(next);
  }

  async function refresh(message) {
    await loadImage(message);
    render();
  }

  const onExecuted = (event) => {
    const detail = event?.detail;
    const nodeId = detail?.node ?? detail?.node_id;
    if (nodeId != null && !upstreamNodeIds(node).has(String(nodeId))) {
      return;
    }
    const output = String(nodeId) === String(node.id) ? (detail?.output || detail) : null;
    refresh(output);
  };
  api.addEventListener("executed", onExecuted);
  const onSuccess = () => refresh();
  api.addEventListener("execution_success", onSuccess);
  let resizeRaf = 0;
  const resizeObserver = new ResizeObserver(() => {
    if (resizeRaf) return;
    resizeRaf = requestAnimationFrame(() => {
      resizeRaf = 0;
      render();
    });
  });
  resizeObserver.observe(root);
  resizeObserver.observe(root.querySelector(".ic-stage"));
  resizeObserver.observe(dial);

  node.icUI = {
    root,
    refresh,
    render,
    applyExecuted(message) {
      refresh(message);
    },
    dispose() {
      api.removeEventListener("executed", onExecuted);
      api.removeEventListener("execution_success", onSuccess);
      resizeObserver.disconnect();
    },
  };

  refresh();
  updateUndoButton();
  return root;
}

function setupNode(node) {
  if (node.icState) return;
  node.icState = defaultState();
  hideInternalWidgets(node);

  const saved = readCropData(node);
  Object.assign(node.icState, saved);

  const root = createEditor(node);
  const widget = node.addDOMWidget("image_crop_edit_editor", "IMAGE_CROP_EDIT", root, {
    hideOnZoom: false,
    getMinHeight: () => 520,
    getValue: () => "",
    setValue: () => {},
  });
  widget.serialize = false;

  const paintAfterLayout = () => node.icUI?.render?.();
  requestAnimationFrame(paintAfterLayout);
  [32, 80, 200, 480].forEach((ms) => setTimeout(paintAfterLayout, ms));

  if (!node.size || node.size[0] < 380) {
    node.setSize?.([400, Math.max(node.size?.[1] || 0, 640)]);
    if (!node.setSize) node.size = [400, 640];
  }

  const originalResize = node.onResize;
  node.onResize = function (size) {
    if (size) {
      size[0] = Math.max(size[0], 360);
      size[1] = Math.max(size[1], 580);
    }
    originalResize?.apply(this, arguments);
    requestAnimationFrame(() => node.icUI?.render?.());
  };

  const originalRemoved = node.onRemoved;
  node.onRemoved = function () {
    node.icUI?.dispose();
    originalRemoved?.apply(this, arguments);
  };

  const originalConnections = node.onConnectionsChange;
  node.onConnectionsChange = function () {
    originalConnections?.apply(this, arguments);
    node.icUI?.refresh();
    [80, 250, 800, 2000].forEach((ms) => setTimeout(() => node.icUI?.refresh(), ms));
  };

  const originalExecuted = node.onExecuted;
  node.onExecuted = function (message) {
    const payload = message && typeof message === "object" ? { ...message } : message;
    node.icUI?.applyExecuted?.(payload);
    if (message && typeof message === "object") {
      delete message.images;
    }
    this.imgs = [];
    originalExecuted?.apply(this, arguments);
    this.imgs = [];
  };
}

app.registerExtension({
  name: "frankie.ImageCropEdit",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData?.name !== NODE_CLASS) return;

    const originalCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      originalCreated?.apply(this, arguments);
      injectStyles();
      setupNode(this);
      this.icUI?.refresh();
    };

    const originalConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function (info) {
      originalConfigure?.apply(this, arguments);
      if (!this.icState) setupNode(this);
      Object.assign(this.icState, readCropData(this));
      this.icUI?.refresh();
    };
  },
});
