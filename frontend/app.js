import * as pdfjsLib from './vendor/pdf.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;

const api = window.previewAPI;
const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];
const SVG_NS = 'http://www.w3.org/2000/svg';

const fileName = (filePath) => String(filePath || '').split(/[\\/]/).pop();
const shortenPath = (filePath) => String(filePath || '').replace(/^.*[\\/]([^\\/]+[\\/][^\\/]+)$/, '…/$1');

document.documentElement.dataset.platform = /Mac/i.test(navigator.platform) ? 'mac' : 'other';

const CONTENT_PADDING = 60;

const state = {
  doc: null,
  originalBytes: null,
  pdf: null,
  image: null,
  imageUrl: null,
  views: [],
  viewByIndex: new Map(),
  viewById: new Map(),
  scale: 1,
  fitMode: 'width',
  rotations: new Map(), // page index -> extra rotation offset
  flips: new Map(), // page index -> { h, v }
  deleted: new Set(),
  annotations: [],
  selectedId: null,
  tool: 'select',
  color: '#1c1c1e',
  strokeWidth: 0.003,
  history: [],
  redo: [],
  pending: null,
  interaction: null,
  sidebarVisible: true,
  markupVisible: false,
  dirty: false,
  currentId: null,
  selectedPageId: null,
  selectedPageIds: new Set(),
  sidebarFocused: false,
  insertedUrls: [],
  nextSyntheticIndex: 100000,
  search: { query: '', matches: [], cursor: -1, total: 0 },
  saving: false,
  printing: false,
  loadToken: 0,
  fontSize: 0.02,
  dragging: null,
  dragPrep: new Map(),
  dragSource: null,
  dropThumb: null,
  activeThumb: null,
  thumbById: new Map(),
};

const els = {
  pages: $('#pages'),
  content: $('#content'),
  welcome: $('#welcome'),
  welcomeRecents: $('#welcomeRecents'),
  thumbList: $('#thumbList'),
  thumbHint: $('#thumbHint'),
  sidebarInsertBar: $('#sidebarInsertBar'),
  sidebarPrintBar: $('#sidebarPrintBar'),
  btnPrintSelected: $('#btnPrintSelected'),
  btnPrintSelectedLabel: $('#btnPrintSelectedLabel'),
  thumbTrash: $('#thumbTrash'),
  annotList: $('#annotList'),
  sidebarInfo: $('#sidebarInfo'),
  sidebar: $('#sidebar'),
  toolbar: $('#toolbar'),
  markupbar: $('#markupbar'),
  docTitle: $('#docTitle'),
  docSub: $('#docSub'),
  pageNav: $('#pageNav'),
  pageCurrent: $('#pageCurrent'),
  pageTotal: $('#pageTotal'),
  statusPath: $('#statusPath'),
  statusAnnots: $('#statusAnnots'),
  statusZoom: $('#statusZoom'),
  toast: $('#toast'),
  searchbar: $('#searchbar'),
  searchInput: $('#searchInput'),
  searchCount: $('#searchCount'),
  zoomMenu: $('#zoomMenu'),
  pageMenu: $('#pageMenu'),
  gotoDialog: $('#gotoDialog'),
  gotoInput: $('#gotoInput'),
  urlImageDialog: $('#urlImageDialog'),
  urlImageInput: $('#urlImageInput'),
  printScopeDialog: $('#printScopeDialog'),
  closeConfirmDialog: $('#closeConfirmDialog'),
  dropOverlay: $('#dropOverlay'),
};

/* ------------------------------------------------------------------ */
/* 유틸                                                                */
/* ------------------------------------------------------------------ */

const clamp = (n, min = 0, max = 1) => Math.min(max, Math.max(min, n));
const clamp01 = (n) => clamp(Number.isFinite(n) ? n : 0);

function debounce(fn, wait) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), wait);
  };
}

function mimeFor(filePath) {
  const ext = String(filePath).split('.').pop().toLowerCase();
  const map = {
    png: 'image/png',
    apng: 'image/apng',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    jpe: 'image/jpeg',
    jfif: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    avif: 'image/avif',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    cur: 'image/x-icon',
    tif: 'image/tiff',
    tiff: 'image/tiff',
    heic: 'image/heic',
    heif: 'image/heif',
    hif: 'image/heif',
    jxl: 'image/jxl',
  };
  return map[ext] || 'application/octet-stream';
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function notify(message, duration = 2300) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(notify._timer);
  notify._timer = setTimeout(() => els.toast.classList.remove('show'), duration);
}

function uid() {
  state._counter = (state._counter || 0) + 1;
  return `a${Date.now().toString(36)}${state._counter}`;
}

function nextViewId() {
  state._viewCounter = (state._viewCounter || 0) + 1;
  return `v${Date.now().toString(36)}${state._viewCounter}`;
}

function svgEl(tag, attrs = {}) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== undefined && value !== null) node.setAttribute(key, value);
  }
  return node;
}

/* ------------------------------------------------------------------ */
/* 문서 열기                                                           */
/* ------------------------------------------------------------------ */

async function loadPath(filePath) {
  try {
    const doc = await api.loadFile(filePath);
    await openDocument(doc);
  } catch (error) {
    console.error(error);
    notify(error.message || '파일을 열 수 없습니다.', 4200);
  }
}

function resetDocument() {
  state.loadToken += 1;
  state.annotations = [];
  state.history = [];
  state.redo = [];
  state.selectedId = null;
  state.pending = null;
  state.interaction = null;
  state.rotations.clear();
  state.flips.clear();
  state.deleted.clear();
  state.dragPrep.clear();
  state.dragging = null;
  state.dragSource = null;
  state.dropThumb = null;
  state.activeThumb = null;
  state.thumbById.clear();
  state.views = [];
  state.viewByIndex.clear();
  state.viewById.clear();
  state.currentId = null;
  state.selectedPageId = null;
  state.selectedPageIds.clear();
  state.sidebarFocused = false;
  state.nextSyntheticIndex = 100000;
  for (const url of state.insertedUrls) {
    try { URL.revokeObjectURL(url); } catch { /* 무시 */ }
  }
  state.insertedUrls = [];
  state.scale = 1;
  state.fitMode = 'width';
  if (state.pdf) {
    try { state.pdf.destroy(); } catch { /* 이미 종료됨 */ }
    state.pdf = null;
  }
  if (state.imageUrl) URL.revokeObjectURL(state.imageUrl);
  state.image = null;
  state.imageUrl = null;
  els.pages.innerHTML = '';
  els.pages.hidden = true;
  els.thumbList.innerHTML = '';
  els.annotList.innerHTML = '';
  els.sidebarInfo.textContent = '';
  closeSearch();
}

async function openDocument(doc) {
  resetDocument();
  const token = state.loadToken;
  state.doc = doc;
  state.originalBytes = doc.kind === 'pdf' ? new Uint8Array(doc.data) : null;
  document.body.dataset.tool = state.tool;
  markDirty(false);

  els.welcome.hidden = true;
  els.pages.hidden = false;
  els.docTitle.textContent = doc.name;
  els.docSub.textContent = '불러오는 중…';

  try {
    if (doc.kind === 'pdf') {
      const task = pdfjsLib.getDocument({
        data: new Uint8Array(doc.data),
        cMapUrl: new URL('./vendor/cmaps/', import.meta.url).href,
        cMapPacked: true,
        standardFontDataUrl: new URL('./vendor/standard_fonts/', import.meta.url).href,
        wasmUrl: new URL('./vendor/wasm/', import.meta.url).href,
        iccUrl: new URL('./vendor/iccs/', import.meta.url).href,
      });
      const pdf = await task.promise;
      if (token !== state.loadToken) { pdf.destroy(); return; }
      state.pdf = pdf;
      await buildPdfViews(pdf, token);
    } else {
      const loaded = await loadImageElement(doc.data, doc.mime || mimeFor(doc.path));
      if (token !== state.loadToken) { URL.revokeObjectURL(loaded.url); return; }
      state.image = loaded.image;
      state.imageUrl = loaded.url;
      buildImageView(loaded.image);
    }

    if (token !== state.loadToken) return;

    state.currentId = state.views[0]?.id || null;
    layoutPages();
    requestAnimationFrame(() => {
      applyInitialFit();
      updateChrome();
      renderThumbnails();
      renderAnnotationList();
      scheduleRender();
    });
  } catch (error) {
    console.error('open failed', error && (error.stack || error.message || error));
    els.docTitle.textContent = doc.name;
    els.docSub.textContent = '열 수 없음';
    els.pages.hidden = true;
    els.welcome.hidden = false;
    notify(`열 수 없습니다: ${error.message || error}`, 5200);
  }
}

function loadImageElement(data, mime) {
  return new Promise((resolve, reject) => {
    const blob = new Blob([data], { type: mime });
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => resolve({ image, url });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('이미지 형식을 표시할 수 없습니다.'));
    };
    image.src = url;
  });
}

async function buildPdfViews(pdf, token) {
  const total = pdf.numPages;
  const batchSize = 16;
  els.docSub.textContent = `${total}페이지 불러오는 중…`;

  for (let start = 0; start < total; start += batchSize) {
    if (token !== state.loadToken) return;
    const end = Math.min(total, start + batchSize);
    const pages = await Promise.all(
      Array.from({ length: end - start }, (_, offset) => pdf.getPage(start + offset + 1)),
    );
    if (token !== state.loadToken) return;

    pages.forEach((page, offset) => {
      const index = start + offset;
      const view = createView({ index, page, pageRotate: ((page.rotate % 360) + 360) % 360 });
      state.views.push(view);
      state.viewByIndex.set(index, view);
      state.viewById.set(view.id, view);
      els.pages.appendChild(view.el);
    });

    els.docSub.textContent = `${total}페이지 불러오는 중… (${end}/${total})`;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function buildImageView(image) {
  const view = createView({
    index: 0,
    image,
    pageRotate: 0,
  });
  state.views.push(view);
  state.viewByIndex.set(0, view);
  state.viewById.set(view.id, view);
  els.pages.appendChild(view.el);
}

function createView({
  index,
  sourcePageIndex = null,
  page = null,
  image = null,
  imageBytes = null,
  imageMime = null,
  imageUrl = null,
  pageRotate = 0,
  targetPageW = null,
}) {
  const el = document.createElement('div');
  el.className = 'page';
  el.dataset.index = String(index);
  const id = nextViewId();
  el.dataset.id = id;

  const canvas = document.createElement('canvas');
  // 렌더링 전에는 1×1로 두어 수백 페이지에서도 캔버스 메모리를 차지하지 않게 한다.
  canvas.width = 1;
  canvas.height = 1;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.classList.add('overlay');
  svg.setAttribute('preserveAspectRatio', 'none');

  el.append(canvas, svg);

  const view = {
    id,
    index,
    sourcePageIndex: sourcePageIndex !== null ? sourcePageIndex : (page ? index : null),
    page,
    image,
    imageBytes,
    imageMime,
    imageUrl,
    targetPageW,
    pageRotate,
    el,
    canvas,
    svg,
    ctx: canvas.getContext('2d'),
    baseW: 0,
    baseH: 0,
    renderedKey: null,
    rendering: false,
    renderTask: null,
    textContent: null,
    searchRects: null,
    searchKey: null,
  };

  svg.addEventListener('pointerdown', (event) => onOverlayPointerDown(event, view));
  svg.addEventListener('contextmenu', (event) => event.preventDefault());
  el.addEventListener('pointerdown', (event) => {
    if (event.button === 0) selectPage(view.id);
  });
  el.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    openPageMenu(view.id, event.clientX, event.clientY);
  });
  return view;
}

function currentRotation(view) {
  if (!view) return 0;
  const offset = state.rotations.get(view.index) || 0;
  return ((view.pageRotate + offset) % 360 + 360) % 360;
}

function currentFlip(view) {
  if (!view) return { h: false, v: false };
  return state.flips.get(view.index) || { h: false, v: false };
}

function currentView() {
  return state.viewById.get(state.currentId) || state.views[0] || null;
}

function viewById(id) {
  return state.viewById.get(id) || null;
}

function updateCanvasFlip(view) {
  if (!view) return;
  const flip = currentFlip(view);
  const transform = flip.h || flip.v
    ? `scale(${flip.h ? -1 : 1}, ${flip.v ? -1 : 1})`
    : '';
  view.canvas.style.transformOrigin = 'center';
  view.canvas.style.transform = transform;
}

function computeBaseSize(view) {
  if (view.page) {
    const viewport = view.page.getViewport({ scale: 1, rotation: currentRotation(view) });
    return { w: viewport.width, h: viewport.height };
  }
  const naturalW = view.image.naturalWidth || view.image.width || 595;
  const naturalH = view.image.naturalHeight || view.image.height || 842;
  const rotated = currentRotation(view) % 180 !== 0;
  let w = rotated ? naturalH : naturalW;
  let h = rotated ? naturalW : naturalH;
  // PDF 문서에 삽입된 이미지는 문서 페이지 폭(또는 A4)에 맞춰 일관된 크기로 표시한다.
  if (view.targetPageW && w > 0) {
    const ratio = h / w;
    w = view.targetPageW;
    h = w * ratio;
    if (h > 841.89) {
      h = 841.89;
      w = h / ratio;
    }
  }
  return { w, h };
}

/* ------------------------------------------------------------------ */
/* 레이아웃 / 렌더                                                      */
/* ------------------------------------------------------------------ */

function layoutPages() {
  state.views.forEach((view) => {
    const size = computeBaseSize(view);
    view.baseW = size.w;
    view.baseH = size.h;
    view.el.style.width = `${Math.max(1, size.w * state.scale)}px`;
    view.el.style.height = `${Math.max(1, size.h * state.scale)}px`;
    updateCanvasFlip(view);
  });

  // 스크롤 좌표를 한 번만 측정해 두면 수백 페이지에서도 매 프레임 레이아웃을 읽지 않는다.
  const contentRect = els.content.getBoundingClientRect();
  const scrollTop = els.content.scrollTop;
  state.views.forEach((view) => {
    const rect = view.el.getBoundingClientRect();
    view.top = rect.top - contentRect.top + scrollTop;
    view.offsetH = rect.height;
  });

  state.views.forEach((view) => {
    if (isViewNear(view, 1600)) drawOverlay(view);
  });
  updatePageUI();
}

function isViewNear(view, margin = 900) {
  if (typeof view.top !== 'number') return true;
  const scrollTop = els.content.scrollTop;
  const bottom = scrollTop + els.content.clientHeight;
  return view.top + (view.offsetH || 0) > scrollTop - margin && view.top < bottom + margin;
}

function drawNearbyOverlays(margin = 1400) {
  state.views.forEach((view) => {
    if (isViewNear(view, margin)) drawOverlay(view);
  });
}

function scheduleRender() {
  if (!state.doc) return;
  state.views.forEach((view) => {
    if (isViewNear(view, 900)) renderView(view);
    else if (!isViewNear(view, 2600)) releaseView(view);
  });
}

function releaseView(view) {
  if (!view) return;
  if (view.renderTask) {
    try { view.renderTask.cancel(); } catch { /* 이미 끝남 */ }
    view.renderTask = null;
  }
  view.renderedKey = null;
  if (view.canvas.width > 2 || view.canvas.height > 2) {
    view.canvas.width = 1;
    view.canvas.height = 1;
  }
}

async function renderView(view) {
  if (!view || view.rendering) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const key = `${state.scale.toFixed(4)}|${dpr}|${currentRotation(view)}`;
  if (view.renderedKey === key) {
    drawOverlay(view);
    return;
  }

  view.rendering = true;
  view.el.classList.add('loading');
  try {
    if (view.page) {
      const viewport = view.page.getViewport({ scale: state.scale * dpr, rotation: currentRotation(view) });
      const width = Math.max(1, Math.floor(viewport.width));
      const height = Math.max(1, Math.floor(viewport.height));
      if (view.canvas.width !== width) view.canvas.width = width;
      if (view.canvas.height !== height) view.canvas.height = height;
      if (view.renderTask) {
        try { view.renderTask.cancel(); } catch { /* 무시 */ }
      }
      view.renderTask = view.page.render({
        canvas: view.canvas,
        canvasContext: view.ctx,
        viewport,
        background: '#ffffff',
      });
      await view.renderTask.promise;
      view.renderTask = null;
      view.renderedKey = key;
    } else if (view.image) {
      renderImage(view, dpr);
      view.renderedKey = key;
    }
    view.el.classList.remove('loading');
    updateCanvasFlip(view);
    drawOverlay(view);
  } catch (error) {
    if (error?.name !== 'RenderingCancelledException') {
      console.warn('render failed', error);
      view.el.classList.remove('loading');
    }
    view.renderedKey = null;
  } finally {
    view.rendering = false;
    if (view.renderedKey !== `${state.scale.toFixed(4)}|${Math.min(window.devicePixelRatio || 1, 2)}|${currentRotation(view)}` && isViewNear(view, 300)) {
      setTimeout(() => renderView(view), 16);
    }
  }
}

function renderImage(view, dpr) {
  const image = view.image;
  const rotation = currentRotation(view) % 360;
  const rotated = rotation % 180 !== 0;
  const size = computeBaseSize(view);
  const width = Math.max(1, Math.round(size.w * state.scale * dpr));
  const height = Math.max(1, Math.round(size.h * state.scale * dpr));
  view.canvas.width = width;
  view.canvas.height = height;
  const ctx = view.ctx;
  ctx.save();
  ctx.clearRect(0, 0, width, height);
  ctx.translate(width / 2, height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  const drawW = rotated ? height : width;
  const drawH = rotated ? width : height;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(image, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

/* ------------------------------------------------------------------ */
/* 오버레이 / 주석 그리기                                               */
/* ------------------------------------------------------------------ */

function annotationBBox(annotation) {
  if (annotation.points?.length) {
    const xs = annotation.points.map((point) => point[0]);
    const ys = annotation.points.map((point) => point[1]);
    const x = Math.min(...xs);
    const y = Math.min(...ys);
    return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
  }
  return {
    x: annotation.x || 0,
    y: annotation.y || 0,
    w: annotation.w || 0,
    h: annotation.h || 0,
  };
}

function measureText(text, fontPx) {
  const ctx = measureText._ctx || (measureText._ctx = document.createElement('canvas').getContext('2d'));
  ctx.font = `${fontPx}px -apple-system, "Noto Sans KR", "NanumGothic", sans-serif`;
  const lines = String(text).split('\n');
  return {
    width: Math.max(1, ...lines.map((line) => ctx.measureText(line).width)),
    lines: lines.length,
  };
}

function flipAnnotation(annotation, flip) {
  if (!flip || (!flip.h && !flip.v)) return annotation;
  const copy = { ...annotation };
  const points = annotation.points?.map(([u, v]) => [flip.h ? 1 - u : u, flip.v ? 1 - v : v]);
  if (points) copy.points = points;
  if (Number.isFinite(annotation.x) && Number.isFinite(annotation.y)) {
    const w = annotation.w || 0;
    const h = annotation.h || 0;
    copy.x = flip.h ? 1 - annotation.x - w : annotation.x;
    copy.y = flip.v ? 1 - annotation.y - h : annotation.y;
  }
  return copy;
}

function flipRect(rect, flip) {
  if (!flip || (!flip.h && !flip.v)) return rect;
  return {
    ...rect,
    x: flip.h ? 1 - rect.x - rect.w : rect.x,
    y: flip.v ? 1 - rect.y - rect.h : rect.y,
  };
}

function drawOverlay(view) {
  if (!view.el.isConnected) return;
  const width = Math.max(1, view.baseW * state.scale);
  const height = Math.max(1, view.baseH * state.scale);
  const svg = view.svg;
  const flip = currentFlip(view);
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  while (svg.firstChild) svg.removeChild(svg.firstChild);

  // 검색 결과
  if (state.search.query) {
    ensureSearchRects(view);
    for (const raw of view.searchRects || []) {
      const rect = flipRect(raw, flip);
      svg.appendChild(svgEl('rect', {
        x: rect.x * width,
        y: rect.y * height,
        width: Math.max(1, rect.w * width),
        height: Math.max(1, rect.h * height),
        class: 'search-hit',
      }));
    }
  }

  // 주석
  for (const annotation of state.annotations) {
    if (annotation.page !== view.index) continue;
    svg.appendChild(renderAnnotation(flipAnnotation(annotation, flip), width, height));
  }
  if (state.pending && state.pending.page === view.index) {
    svg.appendChild(renderAnnotation(flipAnnotation(state.pending, flip), width, height, true));
  }

  // 선택 표시
  if (state.selectedId) {
    const selected = state.annotations.find((a) => a.id === state.selectedId && a.page === view.index);
    if (selected) {
      const box = annotationBBox(flipAnnotation(selected, flip));
      svg.appendChild(svgEl('rect', {
        x: Math.max(0, box.x * width - 3),
        y: Math.max(0, box.y * height - 3),
        width: Math.max(2, box.w * width + 6),
        height: Math.max(2, box.h * height + 6),
        class: 'sel-box',
      }));
    }
  }
}

function renderAnnotation(annotation, width, height, pending = false) {
  const group = svgEl('g', { 'data-ann': annotation.id });
  group.classList.add('ann');
  if (state.selectedId === annotation.id && !pending) group.classList.add('selected');
  const strokeWidth = Math.max(0.8, (annotation.width || 0.003) * width);
  const color = annotation.color || '#1c1c1e';

  if (annotation.type === 'highlight') {
    group.appendChild(svgEl('rect', {
      x: annotation.x * width,
      y: annotation.y * height,
      width: Math.max(1, annotation.w * width),
      height: Math.max(1, annotation.h * height),
      fill: color,
      opacity: annotation.opacity ?? 0.35,
      style: 'mix-blend-mode:multiply',
    }));
  } else if (annotation.type === 'rect') {
    group.appendChild(svgEl('rect', {
      x: annotation.x * width,
      y: annotation.y * height,
      width: Math.max(1, annotation.w * width),
      height: Math.max(1, annotation.h * height),
      fill: 'transparent',
      stroke: color,
      'stroke-width': strokeWidth,
    }));
  } else if (annotation.type === 'ellipse') {
    group.appendChild(svgEl('ellipse', {
      cx: (annotation.x + annotation.w / 2) * width,
      cy: (annotation.y + annotation.h / 2) * height,
      rx: Math.max(1, (annotation.w * width) / 2),
      ry: Math.max(1, (annotation.h * height) / 2),
      fill: 'transparent',
      stroke: color,
      'stroke-width': strokeWidth,
    }));
  } else if (annotation.type === 'line' || annotation.type === 'arrow') {
    const [start, end] = annotation.points || [];
    if (start && end) {
      const x1 = start[0] * width;
      const y1 = start[1] * height;
      const x2 = end[0] * width;
      const y2 = end[1] * height;
      group.appendChild(svgEl('line', {
        x1, y1, x2, y2,
        stroke: color,
        'stroke-width': strokeWidth,
        'stroke-linecap': 'round',
      }));
      if (annotation.type === 'arrow') {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(7, strokeWidth * 4.5);
        const p1 = [x2 - Math.cos(angle - 0.45) * head, y2 - Math.sin(angle - 0.45) * head];
        const p2 = [x2 - Math.cos(angle + 0.45) * head, y2 - Math.sin(angle + 0.45) * head];
        group.appendChild(svgEl('line', {
          x1: x2, y1: y2, x2: p1[0], y2: p1[1],
          stroke: color, 'stroke-width': strokeWidth, 'stroke-linecap': 'round',
        }));
        group.appendChild(svgEl('line', {
          x1: x2, y1: y2, x2: p2[0], y2: p2[1],
          stroke: color, 'stroke-width': strokeWidth, 'stroke-linecap': 'round',
        }));
      }
    }
  } else if (annotation.type === 'freehand' || annotation.type === 'signature') {
    const points = (annotation.points || []).map(([u, v]) => `${u * width},${v * height}`).join(' ');
    group.appendChild(svgEl('polyline', {
      points,
      fill: 'none',
      stroke: 'transparent',
      'stroke-width': Math.max(12, strokeWidth * 3),
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }));
    group.appendChild(svgEl('polyline', {
      points,
      fill: 'none',
      stroke: color,
      'stroke-width': annotation.type === 'signature' ? Math.max(1.4, strokeWidth * 1.5) : strokeWidth,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }));
  } else if (annotation.type === 'text') {
    const box = annotationBBox(annotation);
    group.appendChild(svgEl('rect', {
      x: box.x * width,
      y: box.y * height,
      width: Math.max(4, box.w * width),
      height: Math.max(4, box.h * height),
      fill: 'transparent',
    }));
    const fontPx = Math.max(4, (annotation.fontSize || 0.02) * width);
    const text = svgEl('text', {
      x: annotation.x * width,
      y: annotation.y * height,
      fill: color,
      'font-size': fontPx,
      'font-family': '-apple-system, "Noto Sans KR", "NanumGothic", sans-serif',
      'dominant-baseline': 'hanging',
      style: 'white-space:pre',
    });
    String(annotation.text || '').split('\n').forEach((line, index) => {
      const tspan = svgEl('tspan', { x: annotation.x * width, dy: index === 0 ? 0 : fontPx * 1.3 });
      tspan.textContent = line;
      text.appendChild(tspan);
    });
    group.appendChild(text);
  }

  return group;
}

/* ------------------------------------------------------------------ */
/* 상호작용                                                            */
/* ------------------------------------------------------------------ */

function overlayPoint(view, event) {
  const rect = view.svg.getBoundingClientRect();
  const rawU = clamp01((event.clientX - rect.left) / Math.max(1, rect.width));
  const rawV = clamp01((event.clientY - rect.top) / Math.max(1, rect.height));
  const flip = currentFlip(view);
  return {
    u: flip.h ? 1 - rawU : rawU,
    v: flip.v ? 1 - rawV : rawV,
  };
}

function hitAnnotation(view, event) {
  const target = event.target.closest ? event.target.closest('[data-ann]') : null;
  if (!target) return null;
  const id = target.getAttribute('data-ann');
  return state.annotations.find((a) => a.id === id) || null;
}

function onOverlayPointerDown(event, view) {
  if (!state.doc || event.button !== 0) return;
  const tool = state.tool;

  if (tool === 'select' || tool === 'textselect') {
    const hit = hitAnnotation(view, event);
    if (hit) {
      selectAnnotation(hit.id);
      const point = overlayPoint(view, event);
      pushHistory();
      state.interaction = {
        mode: 'move',
        view,
        annotation: hit,
        start: point,
        moved: false,
      };
      event.preventDefault();
    } else {
      selectAnnotation(null);
    }
    return;
  }

  const point = overlayPoint(view, event);
  const base = {
    id: uid(),
    page: view.index,
    color: state.color,
    width: state.strokeWidth,
    opacity: 1,
  };

  if (tool === 'highlight') {
    state.pending = { ...base, type: 'highlight', opacity: 0.35, x: point.u, y: point.v, w: 0, h: 0 };
  } else if (tool === 'rect' || tool === 'ellipse') {
    state.pending = { ...base, type: tool, x: point.u, y: point.v, w: 0, h: 0 };
  } else if (tool === 'line' || tool === 'arrow') {
    state.pending = { ...base, type: tool, points: [[point.u, point.v], [point.u, point.v]] };
  } else if (tool === 'freehand' || tool === 'signature') {
    state.pending = { ...base, type: tool, points: [[point.u, point.v]] };
  } else if (tool === 'text') {
    event.preventDefault();
    openTextEditor(view, point);
    return;
  } else {
    return;
  }

  state.interaction = { mode: 'draw', view, start: point };
  drawOverlay(view);
  event.preventDefault();
}

function windowPointerMove(event) {
  const interaction = state.interaction;
  if (!interaction) return;
  const view = interaction.view;
  const point = overlayPoint(view, event);

  if (interaction.mode === 'draw' && state.pending) {
    const pending = state.pending;
    if (Array.isArray(pending.points)) {
      if (pending.type === 'line' || pending.type === 'arrow') {
        pending.points[1] = [point.u, point.v];
      } else {
        const last = pending.points[pending.points.length - 1];
        if (!last || Math.hypot(point.u - last[0], point.v - last[1]) > 0.0012) {
          pending.points.push([point.u, point.v]);
        }
      }
    } else {
      pending.x = Math.min(interaction.start.u, point.u);
      pending.y = Math.min(interaction.start.v, point.v);
      pending.w = Math.abs(point.u - interaction.start.u);
      pending.h = Math.abs(point.v - interaction.start.v);
    }
    drawOverlay(view);
  } else if (interaction.mode === 'move') {
    const annotation = interaction.annotation;
    const du = point.u - interaction.start.u;
    const dv = point.v - interaction.start.v;
    if (Math.abs(du) > 0.0004 || Math.abs(dv) > 0.0004) interaction.moved = true;
    applyMove(annotation, du, dv);
    drawOverlay(view);
  }
}

function windowPointerUp() {
  const interaction = state.interaction;
  if (!interaction) return;
  state.interaction = null;

  if (interaction.mode === 'draw' && state.pending) {
    const pending = state.pending;
    state.pending = null;
    const box = annotationBBox(pending);
    const isPath = Array.isArray(pending.points);
    const valid = isPath
      ? (pending.points.length > 1 && (pending.type === 'line' || pending.type === 'arrow' || box.w + box.h > 0.002))
      : (box.w > 0.004 && box.h > 0.004);

    if (valid) {
      if (pending.type === 'text') {
        // 텍스트는 편집기에서 직접 추가
      }
      pushHistory();
      state.annotations.push(pending);
      state.selectedId = pending.id;
      markDirty();
      updateAnnotationUI();
    }
    drawOverlay(interaction.view);
  } else if (interaction.mode === 'move') {
    if (interaction.moved) {
      markDirty();
      updateAnnotationUI();
    } else {
      state.history.pop();
    }
    drawOverlay(interaction.view);
  }
}

function applyMove(annotation, du, dv) {
  if (annotation.points?.length) {
    const bbox = annotationBBox(annotation);
    const dx = clamp(du, -bbox.x, 1 - bbox.x - bbox.w);
    const dy = clamp(dv, -bbox.y, 1 - bbox.y - bbox.h);
    annotation.points = annotation.points.map(([u, v]) => [clamp01(u + dx), clamp01(v + dy)]);
    return;
  }
  const maxX = Math.max(0, 1 - (annotation.w || 0));
  const maxY = Math.max(0, 1 - (annotation.h || 0));
  annotation.x = clamp(annotation.x + du, 0, maxX);
  annotation.y = clamp(annotation.y + dv, 0, maxY);
}

function openTextEditor(view, point) {
  const width = view.baseW * state.scale;
  const height = view.baseH * state.scale;
  const fontPx = Math.max(11, state.fontSize * width);
  const editor = document.createElement('textarea');
  editor.className = 'text-editor';
  editor.style.left = `${point.u * width}px`;
  editor.style.top = `${point.v * height}px`;
  editor.style.width = `${Math.max(150, fontPx * 9)}px`;
  editor.style.height = `${Math.max(30, fontPx * 1.5)}px`;
  editor.style.fontSize = `${fontPx}px`;
  editor.style.color = state.color;
  view.el.appendChild(editor);
  editor.focus();

  let committed = false;
  const finish = (commit) => {
    if (committed) return;
    committed = true;
    const text = editor.value.replace(/\s+$/g, '');
    const fontPxNow = parseFloat(editor.style.fontSize) || fontPx;
    editor.remove();
    if (commit && text.trim()) {
      const measured = measureText(text, fontPxNow);
      const annotation = {
        id: uid(),
        page: view.index,
        type: 'text',
        color: state.color,
        width: state.strokeWidth,
        opacity: 1,
        text,
        x: point.u,
        y: point.v,
        w: clamp(measured.width / width, 0.01, 1),
        h: clamp((measured.lines * fontPxNow * 1.3) / height, 0.01, 1),
        fontSize: fontPxNow / width,
      };
      pushHistory();
      state.annotations.push(annotation);
      state.selectedId = annotation.id;
      markDirty();
      updateAnnotationUI();
      drawOverlay(view);
    }
  };

  editor.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      finish(false);
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      finish(true);
    }
    event.stopPropagation();
  });
  editor.addEventListener('input', () => {
    editor.style.height = 'auto';
    editor.style.height = `${editor.scrollHeight + 4}px`;
  });
  editor.addEventListener('blur', () => finish(true));
}

/* ------------------------------------------------------------------ */
/* 기록 / 선택                                                         */
/* ------------------------------------------------------------------ */

function pushHistory() {
  state.history.push(JSON.stringify(state.annotations));
  if (state.history.length > 80) state.history.shift();
  state.redo = [];
  updateUndoButtons();
}

function undo() {
  if (!state.history.length) return;
  state.redo.push(JSON.stringify(state.annotations));
  state.annotations = JSON.parse(state.history.pop());
  state.selectedId = null;
  markDirty();
  updateAnnotationUI();
  drawAllOverlays();
}

function redo() {
  if (!state.redo.length) return;
  state.history.push(JSON.stringify(state.annotations));
  state.annotations = JSON.parse(state.redo.pop());
  state.selectedId = null;
  markDirty();
  updateAnnotationUI();
  drawAllOverlays();
}

function updateUndoButtons() {
  const undoBtn = $('#btnUndo');
  const redoBtn = $('#btnRedo');
  if (undoBtn) undoBtn.disabled = state.history.length === 0;
  if (redoBtn) redoBtn.disabled = state.redo.length === 0;
}

function selectAnnotation(id) {
  state.selectedId = id;
  drawAllOverlays();
  renderAnnotationList();
}

function deleteSelectedAnnotation() {
  if (!state.selectedId) return;
  pushHistory();
  state.annotations = state.annotations.filter((a) => a.id !== state.selectedId);
  state.selectedId = null;
  markDirty();
  updateAnnotationUI();
  drawAllOverlays();
}

function clearAnnotations() {
  if (!state.annotations.length) return;
  if (!window.confirm('모든 주석을 지울까요? 이 작업은 실행 취소할 수 있습니다.')) return;
  pushHistory();
  state.annotations = [];
  state.selectedId = null;
  markDirty();
  updateAnnotationUI();
  drawAllOverlays();
}

function drawAllOverlays() {
  drawNearbyOverlays();
  renderAnnotationList();
  updateStatus();
}

function markDirty(value = true) {
  if (state.dirty === value) return;
  state.dirty = value;
  api.setDirty(value);
  updateTitle();
}

function updateTitle() {
  const name = state.doc ? state.doc.name : 'TooSee';
  els.docTitle.textContent = name;
  api.setTitle(`${state.dirty ? '• ' : ''}${state.doc ? `${name} — ` : ''}TooSee`);
}

function updateAnnotationUI() {
  renderAnnotationList();
  updateStatus();
  drawAllOverlays();
}

function updateStatus() {
  els.statusAnnots.textContent = state.annotations.length ? `주석 ${state.annotations.length}개` : '';
  els.statusZoom.textContent = `${Math.round(state.scale * 100)}%`;
}

/* ------------------------------------------------------------------ */
/* 회전 / 페이지                                                        */
/* ------------------------------------------------------------------ */

function rotateCurrent(delta) {
  const view = currentView();
  if (!view) return;
  rotatePage(view, delta);
}

function rotatePage(view, delta) {
  const pageAnnotations = state.annotations.filter((a) => a.page === view.index);
  pageAnnotations.forEach((annotation) => rotateAnnotation(annotation, delta));

  const offset = state.rotations.get(view.index) || 0;
  state.rotations.set(view.index, ((offset + delta) % 360 + 360) % 360);

  markDirty();
  const useFit = state.fitMode === 'width';
  setScale(useFit ? fitScale('width') : state.scale, useFit ? 'width' : 'none');
  renderThumbnails();
  drawAllOverlays();
  notify(delta > 0 ? '오른쪽으로 회전' : '왼쪽으로 회전');
}

function toggleFlipCurrent(axis) {
  const view = currentView();
  if (!view) return;
  toggleFlipPage(view, axis);
}

function toggleFlipPage(view, axis) {
  const current = currentFlip(view);
  const next = { ...current, [axis]: !current[axis] };
  if (!next.h && !next.v) state.flips.delete(view.index);
  else state.flips.set(view.index, next);

  markDirty();
  state.views.forEach((item) => {
    if (item.index === view.index) updateCanvasFlip(item);
  });
  renderThumbnails();
  drawAllOverlays();
  notify(axis === 'h'
    ? (next.h ? '좌우로 뒤집었습니다.' : '좌우 뒤집기를 해제했습니다.')
    : (next.v ? '위아래로 뒤집었습니다.' : '위아래 뒤집기를 해제했습니다.'));
}

function rotateAnnotation(annotation, delta) {
  const rotatePoint = (u, v) => {
    if (delta === 90) return [1 - v, u];
    if (delta === 270) return [v, 1 - u];
    return [1 - u, 1 - v];
  };
  if (annotation.points?.length) {
    annotation.points = annotation.points.map(([u, v]) => rotatePoint(u, v));
    return;
  }
  const [u1, v1] = rotatePoint(annotation.x, annotation.y);
  const [u2, v2] = rotatePoint(annotation.x + (annotation.w || 0), annotation.y + (annotation.h || 0));
  annotation.x = Math.min(u1, u2);
  annotation.y = Math.min(v1, v2);
  annotation.w = Math.abs(u2 - u1);
  annotation.h = Math.abs(v2 - v1);
}

function isMultiPageMode() {
  return Boolean(state.pdf || state.views.length > 1);
}

function defaultInsertPageWidth() {
  const pdfView = state.views.find((v) => v.page);
  if (pdfView) {
    const vp = pdfView.page.getViewport({ scale: 1, rotation: 0 });
    return Math.min(595.28, Math.max(300, vp.width));
  }
  return 595.28;
}

function deletePagesByIds(ids, { confirm = true } = {}) {
  const uniqueIds = [...new Set(ids)].filter((id) => state.viewById.has(id));
  if (!uniqueIds.length) return false;
  if (state.views.length <= 1 || uniqueIds.length >= state.views.length) {
    notify('최소 1페이지는 남겨 두어야 합니다.');
    return false;
  }

  if (confirm) {
    const msg = uniqueIds.length === 1
      ? `${Math.max(1, displayPageNumber(uniqueIds[0]))}페이지를 삭제할까요? 저장할 때 반영됩니다.`
      : `선택한 ${uniqueIds.length}개 페이지를 삭제할까요? 저장할 때 반영됩니다.`;
    if (!window.confirm(msg)) return false;
  }

  let firstRemovedPos = state.views.length;
  for (const id of uniqueIds) {
    const view = viewById(id);
    if (!view) continue;
    const pos = state.views.indexOf(view);
    if (pos >= 0 && pos < firstRemovedPos) firstRemovedPos = pos;

    if (view.sourcePageIndex !== null && view.sourcePageIndex !== undefined) {
      const sameSource = state.views.filter((v) => v.sourcePageIndex === view.sourcePageIndex && !uniqueIds.includes(v.id));
      if (sameSource.length === 0) state.deleted.add(view.sourcePageIndex);
    }
    state.annotations = state.annotations.filter((a) => a.page !== view.index);
    state.rotations.delete(view.index);
    state.flips.delete(view.index);
    state.viewByIndex.delete(view.index);
    state.viewById.delete(view.id);
    view.el.remove();
  }

  const removeSet = new Set(uniqueIds);
  state.views = state.views.filter((v) => !removeSet.has(v.id));

  const next = state.views[Math.min(Math.max(0, firstRemovedPos), state.views.length - 1)] || state.views[0];
  state.currentId = next ? next.id : null;
  state.selectedPageIds.clear();
  if (next) state.selectedPageIds.add(next.id);
  state.selectedPageId = next ? next.id : null;

  markDirty();
  layoutPages();
  scheduleRender();
  renderThumbnails();
  updateAnnotationUI();
  updateChrome();
  if (next) scrollToView(next, false);
  notify(uniqueIds.length === 1
    ? '페이지를 삭제했습니다. 저장할 때 반영됩니다.'
    : `${uniqueIds.length}개 페이지를 삭제했습니다. 저장할 때 반영됩니다.`);
  return true;
}

function deletePage(id, { confirm = true } = {}) {
  return deletePagesByIds([id], { confirm });
}

function deleteCurrentPage() {
  if (state.selectedPageIds.size > 0) {
    deletePagesByIds([...state.selectedPageIds], { confirm: state.selectedPageIds.size > 1 });
  } else if (state.currentId) {
    deletePage(state.currentId);
  }
}

function duplicatePage(id) {
  const view = viewById(id);
  if (!view) return null;
  const newIndex = ++state.nextSyntheticIndex;
  const copy = createView({
    index: newIndex,
    sourcePageIndex: view.sourcePageIndex,
    page: view.page,
    image: view.image,
    imageBytes: view.imageBytes,
    imageMime: view.imageMime,
    imageUrl: view.imageUrl,
    targetPageW: view.targetPageW,
    pageRotate: view.pageRotate,
  });
  const rot = state.rotations.get(view.index);
  if (rot) state.rotations.set(newIndex, rot);
  const fl = state.flips.get(view.index);
  if (fl) state.flips.set(newIndex, { ...fl });

  const position = state.views.indexOf(view);
  state.views.splice(position + 1, 0, copy);
  state.viewByIndex.set(newIndex, copy);
  state.viewById.set(copy.id, copy);
  els.pages.insertBefore(copy.el, view.el.nextSibling);
  markDirty();
  layoutPages();
  renderThumbnails();
  updateAnnotationUI();
  updateChrome();
  scrollToView(copy, false);
  selectPage(copy.id);
  scheduleRender();
  notify('페이지를 복사했습니다. 저장할 때 반영됩니다.');
  return copy;
}

function selectPage(id, { multi = false, range = false, fromSidebar = false } = {}) {
  if (!id) {
    state.selectedPageId = null;
    state.selectedPageIds.clear();
  } else if (range && state.selectedPageId) {
    const a = state.views.findIndex((v) => v.id === state.selectedPageId);
    const b = state.views.findIndex((v) => v.id === id);
    if (a >= 0 && b >= 0) {
      const [lo, hi] = a <= b ? [a, b] : [b, a];
      if (!multi) state.selectedPageIds.clear();
      for (let i = lo; i <= hi; i += 1) state.selectedPageIds.add(state.views[i].id);
      state.selectedPageId = id;
    }
  } else if (multi) {
    if (state.selectedPageIds.has(id)) {
      state.selectedPageIds.delete(id);
      state.selectedPageId = [...state.selectedPageIds].pop() || null;
    } else {
      state.selectedPageIds.add(id);
      state.selectedPageId = id;
    }
  } else {
    state.selectedPageIds.clear();
    state.selectedPageIds.add(id);
    state.selectedPageId = id;
  }

  if (fromSidebar) state.sidebarFocused = true;
  state.views.forEach((view) => {
    view.el.classList.toggle('selected-page', state.selectedPageIds.has(view.id));
  });
  paintSelectedThumb();
}

function getSelectedViews() {
  if (!state.selectedPageIds.size) return [];
  return state.views.filter((v) => state.selectedPageIds.has(v.id));
}

function formatPageNumbersSummary(views) {
  const nums = views
    .map((v) => state.views.indexOf(v) + 1)
    .filter((n) => n > 0)
    .sort((a, b) => a - b);
  if (!nums.length) return '';
  const ranges = [];
  let start = nums[0];
  let prev = nums[0];
  for (let i = 1; i < nums.length; i += 1) {
    if (nums[i] === prev + 1) {
      prev = nums[i];
    } else {
      ranges.push(start === prev ? String(start) : `${start}–${prev}`);
      start = nums[i];
      prev = nums[i];
    }
  }
  ranges.push(start === prev ? String(start) : `${start}–${prev}`);
  const joined = ranges.slice(0, 6).join(', ');
  return ranges.length > 6 ? `${joined} 외` : `${joined}페이지`;
}

function updatePrintSelectedButton() {
  if (!els.sidebarPrintBar || !els.btnPrintSelected || !els.btnPrintSelectedLabel) return;
  if (!state.doc || state.views.length <= 1) {
    els.sidebarPrintBar.hidden = true;
    return;
  }
  els.sidebarPrintBar.hidden = false;
  const selected = getSelectedViews();
  if (selected.length > 0) {
    els.btnPrintSelected.classList.add('has-selection');
    els.btnPrintSelectedLabel.textContent = `선택 인쇄 (${selected.length}페이지)`;
    els.btnPrintSelected.title = `선택한 ${formatPageNumbersSummary(selected)} 인쇄 (⇧⌘P / Ctrl+Shift+P)`;
  } else {
    els.btnPrintSelected.classList.remove('has-selection');
    els.btnPrintSelectedLabel.textContent = '선택한 페이지 인쇄';
    els.btnPrintSelected.title = '왼쪽에서 선택한 페이지만 인쇄 (⇧⌘P / Ctrl+Shift+P)';
  }
}

function paintSelectedThumb() {
  $$('.thumb.selected').forEach((node) => node.classList.remove('selected'));
  for (const id of state.selectedPageIds) {
    const thumb = state.thumbById.get(id);
    if (thumb) thumb.classList.add('selected');
  }
  updatePrintSelectedButton();
}

/* ------------------------------------------------------------------ */
/* 그림 페이지 삽입 (바탕화면 / 로컬 파일 / 인터넷 URL / 클립보드)         */
/* ------------------------------------------------------------------ */

let pendingUrlInsertAt = null;

function defaultInsertIndex() {
  const anchorId = state.selectedPageId || state.currentId;
  if (anchorId) {
    const pos = state.views.findIndex((v) => v.id === anchorId);
    if (pos >= 0) return pos + 1;
  }
  return state.views.length;
}

async function insertImageBytesAt({ bytes, mime, name = '그림', insertAt = null }) {
  const rawBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const resolvedMime = mime || mimeFor(name) || 'image/png';

  // 아직 열린 문서가 없다면 새 이미지 문서로 바로 연다.
  if (!state.doc) {
    await openDocument({
      path: '',
      name: name || '그림.png',
      kind: 'image',
      size: rawBytes.byteLength,
      mtime: Date.now(),
      mime: resolvedMime,
      data: rawBytes,
    });
    markDirty(true);
    notify('그림을 열었습니다.');
    return state.views[0] || null;
  }

  const loaded = await loadImageElement(rawBytes, resolvedMime);
  state.insertedUrls.push(loaded.url);

  // 기존 단일 이미지 문서에 첫 이미지를 추가할 때, 기존 이미지도 targetPageW 기준을 맞춰 자연스럽게 보이게 한다.
  const targetW = defaultInsertPageWidth();
  if (!state.pdf && state.views.length === 1 && !state.views[0].targetPageW) {
    state.views[0].targetPageW = targetW;
  }

  const newIndex = ++state.nextSyntheticIndex;
  const view = createView({
    index: newIndex,
    sourcePageIndex: null,
    image: loaded.image,
    imageBytes: rawBytes,
    imageMime: resolvedMime,
    imageUrl: loaded.url,
    targetPageW: targetW,
    pageRotate: 0,
  });

  const pos = insertAt !== null && Number.isInteger(insertAt)
    ? Math.max(0, Math.min(state.views.length, insertAt))
    : defaultInsertIndex();

  const nextView = state.views[pos] || null;
  state.views.splice(pos, 0, view);
  state.viewByIndex.set(newIndex, view);
  state.viewById.set(view.id, view);
  els.pages.insertBefore(view.el, nextView ? nextView.el : null);

  markDirty();
  layoutPages();
  renderThumbnails();
  updateChrome();
  selectPage(view.id, { fromSidebar: true });
  scrollToView(view, false);
  scheduleRender();
  notify(`${pos + 1}페이지 위치에 그림을 삽입했습니다.`);
  return view;
}

async function insertImagesFromPaths(paths, insertAt = null) {
  const imagePaths = paths.filter((p) => {
    const ext = String(p || '').split('.').pop().toLowerCase();
    return ['png', 'apng', 'jpg', 'jpeg', 'jpe', 'jfif', 'gif', 'webp', 'bmp', 'avif', 'svg', 'ico', 'cur', 'tif', 'tiff', 'heic', 'heif', 'hif', 'jxl'].includes(ext);
  });
  if (!imagePaths.length) {
    notify('삽입할 수 있는 이미지 파일이 아닙니다.', 3500);
    return 0;
  }

  let cursor = insertAt !== null && Number.isInteger(insertAt) ? insertAt : defaultInsertIndex();
  let inserted = 0;
  for (const fp of imagePaths) {
    try {
      const doc = await api.loadFile(fp, { remember: false });
      await insertImageBytesAt({
        bytes: doc.data,
        mime: doc.mime || mimeFor(doc.path),
        name: doc.name,
        insertAt: state.doc ? cursor : null,
      });
      cursor += 1;
      inserted += 1;
    } catch (error) {
      console.error('insert image failed:', fp, error);
      notify(`이미지 삽입 실패: ${error.message || error}`, 4500);
    }
  }
  if (inserted > 1) notify(`그림 ${inserted}장을 페이지로 삽입했습니다.`);
  return inserted;
}

async function insertImagesFromFiles(files, insertAt = null) {
  const list = [...files].filter((f) => f && (f.type?.startsWith('image/') || /\.(png|apng|jpe?g|jfif|gif|webp|bmp|avif|svg|ico|tiff?|heic|heif|jxl)$/i.test(f.name || '')));
  if (!list.length) return 0;
  let cursor = insertAt !== null && Number.isInteger(insertAt) ? insertAt : defaultInsertIndex();
  let inserted = 0;
  for (const file of list) {
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      await insertImageBytesAt({
        bytes: buf,
        mime: file.type || mimeFor(file.name),
        name: file.name || '그림.png',
        insertAt: state.doc ? cursor : null,
      });
      cursor += 1;
      inserted += 1;
    } catch (error) {
      console.error('insert file failed:', error);
      notify(`이미지 삽입 실패: ${error.message || error}`, 4500);
    }
  }
  if (inserted > 1) notify(`그림 ${inserted}장을 페이지로 삽입했습니다.`);
  return inserted;
}

async function insertImageFromUrl(rawUrl, insertAt = null) {
  const url = String(rawUrl || '').trim();
  if (!url) return false;
  try {
    if (url.startsWith('data:image/')) {
      const res = await fetch(url);
      const blob = await res.blob();
      const buf = new Uint8Array(await blob.arrayBuffer());
      await insertImageBytesAt({ bytes: buf, mime: blob.type || 'image/png', name: 'web-image.png', insertAt });
      return true;
    }
    notify('인터넷에서 이미지를 가져오는 중…', 60000);
    const fetched = await api.fetchImageUrl(url);
    await insertImageBytesAt({
      bytes: fetched.data,
      mime: fetched.mime,
      name: fetched.name,
      insertAt,
    });
    return true;
  } catch (error) {
    console.error('fetch url image failed', error);
    notify(`인터넷 이미지를 가져오지 못했습니다: ${error.message || error}`, 5000);
    return false;
  }
}

function extractImageUrlFromDataTransfer(dt) {
  if (!dt) return null;
  const html = dt.getData('text/html') || '';
  if (html) {
    const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
    if (match && match[1]) return match[1].replace(/&amp;/g, '&');
  }
  const uriList = dt.getData('text/uri-list') || '';
  if (uriList) {
    const first = uriList.split(/\r?\n/).find((line) => line && !line.startsWith('#'));
    if (first && /^(https?:|data:image\/)/i.test(first.trim())) return first.trim();
  }
  const text = (dt.getData('text/plain') || '').trim();
  if (/^(https?:\/\/\S+|data:image\/)/i.test(text)) return text;
  return null;
}

async function promptInsertImageFiles(insertAt = null) {
  if (typeof api.openImageDialog === 'function') {
    const paths = await api.openImageDialog();
    if (paths && paths.length) await insertImagesFromPaths(paths, insertAt);
    return;
  }
  const fp = await api.openDialog();
  if (fp) await insertImagesFromPaths([fp], insertAt);
}

function openUrlImageDialog(insertAt = null) {
  pendingUrlInsertAt = insertAt;
  els.urlImageInput.value = '';
  els.urlImageDialog.hidden = false;
  els.urlImageInput.focus();
}

function computeSidebarInsertPosition(clientY) {
  const thumbs = [...els.thumbList.querySelectorAll('.thumb')];
  if (!thumbs.length) return { index: state.views.length, thumb: null, after: false };
  for (let i = 0; i < thumbs.length; i += 1) {
    const rect = thumbs[i].getBoundingClientRect();
    if (clientY < rect.top + rect.height / 2) {
      return { index: i, thumb: thumbs[i], after: false };
    }
    if (clientY <= rect.bottom) {
      return { index: i + 1, thumb: thumbs[i], after: true };
    }
  }
  return { index: thumbs.length, thumb: thumbs[thumbs.length - 1], after: true };
}

function showSidebarInsertMarker(clientY) {
  clearDropMarks();
  els.sidebar.classList.add('insert-drop');
  const pos = computeSidebarInsertPosition(clientY);
  if (pos.thumb) {
    state.dropThumb = pos.thumb;
    pos.thumb.classList.toggle('drop-after', pos.after);
    pos.thumb.classList.toggle('drop-before', !pos.after);
  } else {
    els.thumbList.classList.add('drop-end');
  }
  return pos.index;
}

function clearSidebarInsertMarker() {
  els.sidebar.classList.remove('insert-drop');
  clearDropMarks();
}

function openPageMenu(id, x, y) {
  const view = viewById(id);
  if (!view || !els.pageMenu) return;
  if (!state.selectedPageIds.has(view.id)) selectPage(view.id, { fromSidebar: true });
  const menu = els.pageMenu;
  menu.dataset.viewId = view.id;
  menu.querySelector('[data-action="duplicate"]').disabled = false;
  menu.querySelector('[data-action="delete"]').disabled = state.views.length <= 1;
  const pmPrintLabel = $('#pmPrintSelectedLabel');
  if (pmPrintLabel) {
    const selCount = state.selectedPageIds.size;
    pmPrintLabel.textContent = selCount > 1 ? `선택한 ${selCount}페이지 인쇄` : '이 페이지 인쇄';
  }
  menu.hidden = false;
  menu.style.left = '0px';
  menu.style.top = '0px';
  const rect = menu.getBoundingClientRect();
  const left = Math.min(window.innerWidth - rect.width - 8, Math.max(8, x));
  const top = Math.min(window.innerHeight - rect.height - 8, Math.max(8, y));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

function closePageMenu() {
  if (els.pageMenu && !els.pageMenu.hidden) els.pageMenu.hidden = true;
}

function handlePageMenu(action) {
  const id = els.pageMenu?.dataset.viewId;
  const view = viewById(id);
  if (!view) return;
  const pos = state.views.indexOf(view);
  closePageMenu();
  switch (action) {
    case 'rotate-left':
      rotatePage(view, -90);
      break;
    case 'rotate-right':
      rotatePage(view, 90);
      break;
    case 'flip-h':
      toggleFlipPage(view, 'h');
      break;
    case 'flip-v':
      toggleFlipPage(view, 'v');
      break;
    case 'insert-image-file':
      promptInsertImageFiles(pos >= 0 ? pos + 1 : null);
      break;
    case 'insert-image-url':
      openUrlImageDialog(pos >= 0 ? pos + 1 : null);
      break;
    case 'print-selected':
      if (state.selectedPageIds.size > 1 && state.selectedPageIds.has(view.id)) {
        printSelectedPages();
      } else {
        printDocument([view]);
      }
      break;
    case 'duplicate':
      duplicatePage(view.id);
      break;
    case 'delete':
      if (state.selectedPageIds.size > 1 && state.selectedPageIds.has(view.id)) {
        deletePagesByIds([...state.selectedPageIds], { confirm: true });
      } else {
        deletePage(view.id);
      }
      break;
    default:
      break;
  }
}

function movePage(from, insertAt) {
  const length = state.views.length;
  if (from < 0 || from >= length) return;
  let target = Math.max(0, Math.min(length, insertAt));
  if (target === from || target === from + 1) return; // 제자리

  const [view] = state.views.splice(from, 1);
  if (target > from) target -= 1;
  state.views.splice(target, 0, view);

  // 본문 페이지 순서 맞추기
  const nextView = state.views[target + 1];
  els.pages.insertBefore(view.el, nextView ? nextView.el : null);

  // 썸네일 순서 맞추기
  const thumb = $$('.thumb').find((node) => node.dataset.id === view.id);
  const nextThumb = nextView
    ? $$('.thumb').find((node) => node.dataset.id === nextView.id)
    : null;
  if (thumb) els.thumbList.insertBefore(thumb, nextThumb || null);

  renumberThumbs();
  markDirty();
  layoutPages();
  scheduleRender();
  updatePageUI();
  notify('페이지 순서를 변경했습니다. 저장할 때 반영됩니다.');
}

function renumberThumbs() {
  state.activeThumb = null;
  state.thumbById.clear();
  const multi = isMultiPageMode();
  $$('.thumb').forEach((thumb, position) => {
    const num = thumb.querySelector('.num');
    if (num) num.textContent = multi ? String(position + 1) : '이미지';
    const view = state.views[position];
    if (view) {
      thumb.dataset.id = view.id;
      state.thumbById.set(view.id, thumb);
    }
  });
  updatePageUI();
}

function updatePageUI() {
  const multi = isMultiPageMode();
  els.pageNav.classList.toggle('disabled', !multi);
  els.pageCurrent.textContent = multi ? String(displayPageNumber(state.currentId) || 1) : '–';
  els.pageTotal.textContent = multi ? String(state.views.length) : '–';

  const thumb = state.thumbById.get(state.currentId) || null;
  if (state.activeThumb !== thumb) {
    state.activeThumb?.classList.remove('active');
    if (thumb) thumb.classList.add('active');
    state.activeThumb = thumb;
  }

  // 본문에서 페이지를 넘기면 사이드바 썸네일도 따라간다.
  if (thumb && state.sidebarVisible && !els.thumbList.hidden) {
    const listRect = els.thumbList.getBoundingClientRect();
    const rect = thumb.getBoundingClientRect();
    if (rect.top < listRect.top || rect.bottom > listRect.bottom) {
      thumb.scrollIntoView({ block: 'nearest' });
    }
  }
}

function displayPageNumber(id) {
  const view = state.viewById.get(id);
  if (view) return state.views.indexOf(view) + 1;
  return state.views.findIndex((v) => v.index === id) + 1;
}

function updateCurrentPageFromScroll() {
  if (!state.views.length) return;
  const target = els.content.scrollTop + els.content.clientHeight * 0.35;

  // 페이지 위치는 위→아래로 정렬되어 있으므로 이진 탐색으로 현재 페이지를 찾는다.
  let lo = 0;
  let hi = state.views.length - 1;
  let best = state.views[0];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const view = state.views[mid];
    if ((view.top ?? 0) <= target) {
      best = view;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (best && best.id !== state.currentId) {
    state.currentId = best.id;
    updatePageUI();
    updateSearchHighlightForPage();
  }
}

function scrollToView(view, smooth = true) {
  if (!view) return;
  const contentRect = els.content.getBoundingClientRect();
  const rect = view.el.getBoundingClientRect();
  const top = els.content.scrollTop + (rect.top - contentRect.top) - 18;
  els.content.scrollTo({ top, behavior: smooth ? 'smooth' : 'auto' });
  state.currentId = view.id;
  updatePageUI();
}

function gotoPage(number) {
  const n = Number(number);
  if (!Number.isInteger(n) || n < 1 || n > state.views.length) {
    notify('페이지 번호를 확인해 주세요.');
    return;
  }
  scrollToView(state.views[n - 1]);
}

function askGotoPage() {
  if (!state.pdf) return;
  els.gotoInput.value = String(displayPageNumber(state.currentId) || 1);
  els.gotoDialog.hidden = false;
  els.gotoInput.focus();
  els.gotoInput.select();
}

/* ------------------------------------------------------------------ */
/* 확대 / 축소                                                          */
/* ------------------------------------------------------------------ */

function fitScale(mode = 'width') {
  if (!state.views.length) return 1;
  const view = currentView();
  const size = computeBaseSize(view);
  const availableW = Math.max(200, els.content.clientWidth - CONTENT_PADDING);
  const availableH = Math.max(200, els.content.clientHeight - 56);
  let scale = mode === 'page'
    ? Math.min(availableW / size.w, availableH / size.h)
    : availableW / size.w;
  if (!state.pdf) scale = Math.min(scale, 1);
  return Math.min(4, Math.max(0.1, scale));
}

function applyInitialFit() {
  state.fitMode = 'width';
  setScale(fitScale('width'), 'width', false);
}

function setScale(nextScale, fitMode = 'none', anchor = true) {
  const clamped = Math.min(8, Math.max(0.08, nextScale));
  if (!state.doc) return;

  let anchorInfo = null;
  if (anchor && els.content.clientHeight > 0) {
    const contentRect = els.content.getBoundingClientRect();
    const center = contentRect.top + contentRect.height / 2;
    const view = state.views.find((v) => {
      const rect = v.el.getBoundingClientRect();
      return rect.top <= center && rect.bottom >= center;
    }) || state.views[0];
    if (view) {
      const rect = view.el.getBoundingClientRect();
      anchorInfo = { view, ratio: clamp01((center - rect.top) / Math.max(1, rect.height)) };
    }
  }

  state.scale = clamped;
  state.fitMode = fitMode;
  layoutPages();
  updateStatus();
  const scaleLabel = `${Math.round(clamped * 100)}%`;
  $('#btnZoomMenu').textContent = scaleLabel;

  requestAnimationFrame(() => {
    if (anchorInfo) {
      const rect = anchorInfo.view.el.getBoundingClientRect();
      const contentRect = els.content.getBoundingClientRect();
      els.content.scrollTop += (rect.top + rect.height * anchorInfo.ratio) - (contentRect.top + contentRect.height / 2);
    }
    scheduleRender();
  });
}

function zoomBy(factor) {
  setScale(state.scale * factor, 'none');
}

/* ------------------------------------------------------------------ */
/* 사이드바                                                            */
/* ------------------------------------------------------------------ */

function toggleSidebar(force) {
  const show = force ?? !state.sidebarVisible;
  state.sidebarVisible = show;
  els.sidebar.classList.toggle('hidden', !show);
  $('#btnSidebar').classList.toggle('on', show);
  if (show) renderThumbnails();
  if (state.doc && state.fitMode === 'width') {
    setTimeout(() => setScale(fitScale('width'), 'width', false), 190);
  }
}

function switchSidebarTab(tab) {
  $$('.side-tab').forEach((button) => button.classList.toggle('active', button.dataset.tab === tab));
  els.thumbList.hidden = tab !== 'thumbs';
  els.annotList.hidden = tab !== 'annots';
  if (tab === 'annots') renderAnnotationList();
}

let thumbsToken = 0;
let thumbObserver = null;
let thumbQueue = [];
let thumbActiveCount = 0;
let dragPrepTimer = 0;
const renderedThumbButtons = new Set();

function thumbWidth() {
  return Math.max(100, Math.min(160, els.thumbList.clientWidth - 20));
}

async function renderThumbnails() {
  const token = ++thumbsToken;
  thumbQueue = [];
  if (thumbObserver) {
    thumbObserver.disconnect();
    thumbObserver = null;
  }
  state.thumbById.forEach((button) => releaseThumb(button));
  state.activeThumb = null;
  state.dropThumb = null;
  state.thumbById.clear();

  const list = els.thumbList;
  list.innerHTML = '';
  if (!state.doc) {
    if (els.thumbHint) els.thumbHint.hidden = true;
    if (els.sidebarInsertBar) els.sidebarInsertBar.hidden = true;
    if (els.sidebarPrintBar) els.sidebarPrintBar.hidden = true;
    if (els.thumbTrash) els.thumbTrash.hidden = true;
    return;
  }

  const multi = isMultiPageMode();
  if (els.thumbHint) {
    els.thumbHint.hidden = false;
    const mod = /Mac/i.test(navigator.platform) ? '⌘' : 'Ctrl';
    els.thumbHint.textContent = multi
      ? `${mod}·Shift 다중선택 · Del 삭제 · 그림 끌어다 넣기`
      : '왼쪽에 그림을 끌어다 놓으면 페이지 추가';
  }
  if (els.sidebarInsertBar) els.sidebarInsertBar.hidden = false;
  updatePrintSelectedButton();
  if (els.thumbTrash) els.thumbTrash.hidden = state.views.length <= 1;

  // 수백 페이지에서도 빠르게 열리도록 PDF 썸네일은 보이는 것만 나중에 그리고, 이미지 페이지는 즉시 그린다.
  const width = thumbWidth();
  const fragment = document.createDocumentFragment();
  state.views.forEach((view) => {
    const button = document.createElement('button');
    button.className = 'thumb';
    button.dataset.id = view.id;
    button.dataset.index = String(view.index);

    const size = view.baseW && view.baseH
      ? { w: view.baseW, h: view.baseH }
      : computeBaseSize(view);
    const canvas = document.createElement('canvas');
    if (!view.page && view.image) {
      drawImageThumbnail(canvas, view);
      button.dataset.rendered = '1';
    } else {
      canvas.width = 1;
      canvas.height = 1;
      canvas.style.width = '100%';
      canvas.style.maxWidth = `${width}px`;
      canvas.style.aspectRatio = `${size.w} / ${size.h}`;
      canvas.style.height = 'auto';
      canvas.style.background = '#fff';
    }
    const flip = currentFlip(view);
    canvas.style.transformOrigin = 'center';
    canvas.style.transform = flip.h || flip.v ? `scale(${flip.h ? -1 : 1}, ${flip.v ? -1 : 1})` : '';

    const num = document.createElement('div');
    num.className = 'num';
    num.textContent = multi ? String(fragment.childElementCount + 1) : '이미지';

    button.append(canvas, num);
    attachThumbHandlers(button, view);
    button.addEventListener('click', (event) => {
      const isMulti = event.metaKey || event.ctrlKey;
      selectPage(view.id, { multi: isMulti, range: event.shiftKey, fromSidebar: true });
      els.thumbList.focus({ preventScroll: true });
      scrollToView(view);
    });
    state.thumbById.set(view.id, button);
    fragment.appendChild(button);
  });
  list.appendChild(fragment);

  setupThumbObserver(token);
  paintSelectedThumb();
  updatePageUI();
}

function setupThumbObserver(token) {
  if (typeof IntersectionObserver !== 'function') {
    state.thumbById.forEach((button, id) => {
      const view = state.viewById.get(id);
      if (view) queueThumb(button, view, token);
    });
    return;
  }

  thumbObserver = new IntersectionObserver((entries) => {
    if (token !== thumbsToken) return;
    for (const entry of entries) {
      const button = entry.target;
      const view = state.viewById.get(button.dataset.id);
      if (!view) continue;
      if (entry.isIntersecting) queueThumb(button, view, token);
      else releaseThumb(button);
    }
  }, { root: els.thumbList, rootMargin: '800px 0px', threshold: 0 });

  state.thumbById.forEach((button) => thumbObserver.observe(button));
}

function releaseThumb(button) {
  if (!button) return;
  renderedThumbButtons.delete(button);
  if (button._thumbTask) {
    try { button._thumbTask.cancel(); } catch { /* 이미 끝남 */ }
    button._thumbTask = null;
  }
  button._queued = false;
  const canvas = button.querySelector('canvas');
  if (canvas && (canvas.width > 2 || canvas.height > 2)) {
    canvas.width = 1;
    canvas.height = 1;
  }
  button.dataset.rendered = '';
}

function queueThumb(button, view, token) {
  if (!button || button.dataset.rendered === '1' || button._queued) return;
  button._queued = true;
  thumbQueue.push({ button, view, token });
  pumpThumbQueue();
}

function pumpThumbQueue() {
  while (thumbActiveCount < 3 && thumbQueue.length) {
    const job = thumbQueue.shift();
    const { button, view, token } = job;
    if (!button._queued || token !== thumbsToken || !button.isConnected || !view?.page || button.dataset.rendered === '1') {
      button._queued = false;
      continue;
    }
    thumbActiveCount += 1;
    renderThumb(job).finally(() => {
      button._queued = false;
      thumbActiveCount -= 1;
      pumpThumbQueue();
    });
  }
}

async function renderThumb({ button, view, token }) {
  const canvas = button.querySelector('canvas');
  if (!canvas) return;
  const width = thumbWidth();
  const vp = view.page.getViewport({ scale: 1, rotation: currentRotation(view) });
  const scale = width / vp.width;
  const viewport = view.page.getViewport({ scale: scale * 2, rotation: currentRotation(view) });
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  canvas.style.maxWidth = `${width}px`;
  const flip = currentFlip(view);
  canvas.style.transformOrigin = 'center';
  canvas.style.transform = flip.h || flip.v ? `scale(${flip.h ? -1 : 1}, ${flip.v ? -1 : 1})` : '';

  const task = view.page.render({
    canvas,
    canvasContext: canvas.getContext('2d'),
    viewport,
    background: '#ffffff',
  });
  button._thumbTask = task;
  try {
    await task.promise;
    if (token === thumbsToken && button.isConnected) {
      button.dataset.rendered = '1';
      noteRenderedThumb(button);
    }
  } catch {
    /* 취소되었거나 그리지 못한 썸네일은 다음에 다시 시도한다. */
  } finally {
    if (button._thumbTask === task) button._thumbTask = null;
  }
}

function noteRenderedThumb(button) {
  renderedThumbButtons.delete(button);
  renderedThumbButtons.add(button);
  while (renderedThumbButtons.size > 48) {
    const oldest = renderedThumbButtons.values().next().value;
    renderedThumbButtons.delete(oldest);
    releaseThumb(oldest);
  }
}

function modifierLabel() {
  return /Mac/i.test(navigator.platform) ? '⌥' : 'Ctrl';
}

function attachThumbHandlers(button, view) {
  button.draggable = true;
  button.addEventListener('pointerenter', () => schedulePageDragPrep(view));
  button.addEventListener('pointerleave', () => clearTimeout(dragPrepTimer));
  button.addEventListener('dragstart', (event) => onThumbDragStart(event, button, view));
  button.addEventListener('dragover', (event) => onThumbDragOver(event, button));
  button.addEventListener('dragleave', () => button.classList.remove('drop-before', 'drop-after'));
  button.addEventListener('drop', (event) => onThumbDrop(event, button, view));
  button.addEventListener('dragend', onThumbDragEnd);
  button.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    openPageMenu(view.id, event.clientX, event.clientY);
  });
}

function schedulePageDragPrep(view) {
  if (!state.pdf) return;
  clearTimeout(dragPrepTimer);
  dragPrepTimer = setTimeout(() => {
    if (state.doc && view.el.isConnected) preparePageDrag(view);
  }, 250);
}

function dragCacheKey(view) {
  return `${state.doc?.path || ''}|${view.index}`;
}

function preparePageDrag(view) {
  if (!state.doc?.path || !view) return null;
  const key = dragCacheKey(view);
  if (state.dragPrep.has(key)) return state.dragPrep.get(key);
  const kind = state.pdf ? 'pdf' : 'image';
  const promise = api.preparePageDrag({ path: state.doc.path, index: view.index, kind })
    .then((result) => result?.file || null)
    .catch((error) => {
      console.warn('drag prep failed', error);
      return null;
    })
    .then((file) => {
      if (!file) state.dragPrep.delete(key);
      return file;
    });
  state.dragPrep.set(key, promise);
  return promise;
}

async function onThumbDragStart(event, button, view) {
  // ⌥(macOS)/Ctrl(Windows)+끌기: 페이지를 PDF 파일로 복사해 다른 앱/폴더에 놓는다.
  const isMac = /Mac/i.test(navigator.platform);
  const copyOut = (isMac ? event.altKey : event.ctrlKey) || !state.pdf;
  if (copyOut) {
    event.preventDefault();
    const file = await preparePageDrag(view);
    if (!file) {
      notify('페이지 파일을 준비하지 못했습니다.', 4000);
      return;
    }
    api.startPageDrag(file);
    return;
  }

  state.dragging = { id: view.id };
  state.dragSource = button;
  if (event.dataTransfer) {
    event.dataTransfer.effectAllowed = 'move';
    try { event.dataTransfer.setData('text/plain', String(view.id)); } catch { /* 무시 */ }
  }
  requestAnimationFrame(() => button.classList.add('dragging'));
}

function onThumbDragOver(event, button) {
  if (!state.dragging) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  if (state.dropThumb && state.dropThumb !== button) {
    state.dropThumb.classList.remove('drop-before', 'drop-after');
  }
  state.dropThumb = button;
  const rect = button.getBoundingClientRect();
  const after = event.clientY > rect.top + rect.height / 2;
  button.classList.toggle('drop-after', after);
  button.classList.toggle('drop-before', !after);
}

function onThumbDrop(event, button, view) {
  if (!state.dragging) return;
  event.preventDefault();
  event.stopPropagation();
  const rect = button.getBoundingClientRect();
  const after = event.clientY > rect.top + rect.height / 2;
  const from = state.views.findIndex((v) => v.id === state.dragging.id);
  const targetPos = state.views.indexOf(view);
  state.dragging = null;
  clearDropMarks();
  if (from < 0 || targetPos < 0) return;
  movePage(from, after ? targetPos + 1 : targetPos);
}

function onThumbDragEnd() {
  state.dragging = null;
  clearDropMarks();
  if (els.thumbTrash) els.thumbTrash.classList.remove('active');
}

function clearDropMarks() {
  if (state.dropThumb) {
    state.dropThumb.classList.remove('drop-before', 'drop-after');
    state.dropThumb = null;
  }
  if (state.dragSource) {
    state.dragSource.classList.remove('dragging');
    state.dragSource = null;
  }
  els.thumbList.classList.remove('drop-end');
}

function drawImageThumbnail(canvas, view) {
  const size = computeBaseSize(view);
  const target = 140;
  const scale = target / Math.max(1, size.w);
  const rotation = currentRotation(view);
  const rotated = rotation % 180 !== 0;
  const outW = Math.max(1, Math.round(size.w * scale));
  const outH = Math.max(1, Math.round(size.h * scale));
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.translate(outW / 2, outH / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  const drawW = rotated ? outH : outW;
  const drawH = rotated ? outW : outH;
  ctx.drawImage(view.image, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();
}

function renderAnnotationList() {
  const list = els.annotList;
  list.innerHTML = '';
  if (!state.annotations.length) {
    const empty = document.createElement('div');
    empty.className = 'side-empty';
    empty.textContent = state.doc?.kind === 'pdf'
      ? '아직 주석이 없습니다.\n마크업 도구로 표시를 추가해 보세요.'
      : '이미지에 주석을 추가할 수 있습니다.';
    list.appendChild(empty);
    return;
  }
  const sorted = [...state.annotations].sort((a, b) => {
    const pa = displayPageNumber(a.page);
    const pb = displayPageNumber(b.page);
    return pa - pb || a.y - b.y;
  });
  for (const annotation of sorted) {
    const row = document.createElement('button');
    row.className = 'annot-row';
    if (annotation.id === state.selectedId) row.classList.add('active');
    const dot = document.createElement('span');
    dot.className = 'annot-dot';
    dot.style.background = `${annotation.color}22`;
    dot.style.color = annotation.color;
    dot.innerHTML = `<svg><use href="#i-${annotationIcon(annotation.type)}"/></svg>`;
    const meta = document.createElement('span');
    meta.className = 'annot-meta';
    const title = document.createElement('span');
    title.className = 'annot-title';
    title.textContent = annotationLabel(annotation);
    const page = document.createElement('span');
    page.className = 'annot-page';
    page.textContent = `${Math.max(1, displayPageNumber(annotation.page))}페이지`;
    meta.append(title, page);
    row.append(dot, meta);
    row.addEventListener('click', () => {
      state.selectedId = annotation.id;
      const view = state.viewByIndex.get(annotation.page);
      if (view) scrollToView(view);
      drawAllOverlays();
      renderAnnotationList();
    });
    list.appendChild(row);
  }
}

function annotationIcon(type) {
  return {
    highlight: 'highlight',
    rect: 'rect',
    ellipse: 'ellipse',
    line: 'line',
    arrow: 'arrow',
    freehand: 'pencil',
    signature: 'sign',
    text: 'text',
  }[type] || 'pen';
}

function annotationLabel(annotation) {
  const labels = {
    highlight: '하이라이트',
    rect: '사각형',
    ellipse: '타원',
    line: '선',
    arrow: '화살표',
    freehand: '자유 그리기',
    signature: '서명',
    text: '텍스트',
  };
  const base = labels[annotation.type] || '주석';
  if (annotation.type === 'text') {
    const snippet = String(annotation.text || '').replace(/\n/g, ' ').slice(0, 24);
    return snippet ? `${base} · ${snippet}` : base;
  }
  return base;
}

/* ------------------------------------------------------------------ */
/* 찾기                                                                */
/* ------------------------------------------------------------------ */

let searchTimer = null;

function openSearch() {
  if (!state.pdf) {
    notify('PDF 문서에서만 찾을 수 있습니다.');
    return;
  }
  els.searchbar.hidden = false;
  els.searchInput.focus();
  els.searchInput.select();
}

function closeSearch() {
  els.searchbar.hidden = true;
  els.searchInput.value = '';
  state.search = { query: '', matches: [], cursor: -1, total: 0 };
  state.views.forEach((view) => {
    view.searchRects = null;
    view.searchKey = null;
  });
  drawNearbyOverlays();
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let index = haystack.indexOf(needle);
  while (index !== -1) {
    count += 1;
    index = haystack.indexOf(needle, index + needle.length);
  }
  return count;
}

async function getTextContent(view) {
  if (!view.textContent) {
    view.textContent = view.page.getTextContent().then((content) => content);
  }
  return view.textContent;
}

async function runSearch() {
  const query = els.searchInput.value.trim();
  if (query === state.search.query) return;
  state.search = { query, matches: [], cursor: -1, total: 0 };
  state.views.forEach((view) => {
    view.searchRects = null;
    view.searchKey = null;
  });
  if (!query || !state.pdf) {
    els.searchCount.textContent = '';
    drawNearbyOverlays();
    return;
  }

  els.searchCount.textContent = '찾는 중…';
  const needle = query.toLocaleLowerCase();
  for (const view of state.views) {
    if (state.search.query !== query) return;
    try {
      const content = await getTextContent(view);
      const text = content.items.map((item) => item.str || '').join(' ').toLocaleLowerCase();
      const count = countOccurrences(text, needle);
      if (count > 0) {
        const rects = computeSearchRects(view, content, needle);
        view.searchRects = rects;
        view.searchKey = `${query}|${currentRotation(view)}`;
        state.search.matches.push({ view, count });
        state.search.total += count;
      }
    } catch {
      /* 텍스트 추출 실패 페이지는 건너뜀 */
    }
  }

  if (state.search.query !== query) return;
  els.searchCount.textContent = state.search.total ? `${state.search.total}개` : '없음';
  if (state.search.matches.length) {
    state.search.cursor = 0;
    scrollToView(state.search.matches[0].view);
  }
  drawNearbyOverlays();
}

function computeSearchRects(view, content, needle) {
  const viewport = view.page.getViewport({ scale: 1, rotation: currentRotation(view) });
  const rects = [];
  for (const item of content.items) {
    if (!item.str) continue;
    if (!item.str.toLocaleLowerCase().includes(needle)) continue;
    const transform = pdfjsLib.Util.transform(viewport.transform, item.transform);
    const height = Math.hypot(transform[2], transform[3]) || item.height || 10;
    const x = transform[4];
    const y = transform[5] - height;
    rects.push({
      x: clamp01(x / viewport.width),
      y: clamp01(y / viewport.height),
      w: clamp01((item.width || height) / viewport.width),
      h: clamp01(height / viewport.height),
    });
  }
  return rects;
}

function ensureSearchRects(view) {
  const query = state.search.query;
  if (!query || !state.pdf) return;
  const key = `${query}|${currentRotation(view)}`;
  if (view.searchKey === key) return;
  if (view.searchPendingKey === key) return;
  view.searchPendingKey = key;
  const needle = query.toLocaleLowerCase();
  getTextContent(view)
    .then((content) => {
      if (state.search.query !== query) return;
      view.searchRects = computeSearchRects(view, content, needle);
      view.searchKey = key;
      view.searchPendingKey = null;
      drawOverlay(view);
    })
    .catch(() => {
      view.searchPendingKey = null;
    });
}

function nextSearchResult(direction) {
  const { matches } = state.search;
  if (!matches.length) return;
  state.search.cursor = (state.search.cursor + direction + matches.length) % matches.length;
  scrollToView(matches[state.search.cursor].view);
  els.searchCount.textContent = `${state.search.cursor + 1}/${matches.length} · ${state.search.total}개`;
}

function updateSearchHighlightForPage() {
  // 현재 페이지 변경 시 검색 결과가 이미 계산되어 있으면 다시 그린다.
  if (state.search.query) {
    const view = currentView();
    if (view) drawOverlay(view);
  }
}

/* ------------------------------------------------------------------ */
/* 저장 / 내보내기                                                      */
/* ------------------------------------------------------------------ */

function pageOps() {
  const rotations = [];
  const flips = [];
  const seen = new Set();
  for (const view of state.views) {
    if (seen.has(view.index)) continue;
    seen.add(view.index);
    const angle = currentRotation(view);
    if (angle % 360 !== 0) rotations.push([view.index, angle]);
    const flip = currentFlip(view);
    if (flip.h || flip.v) flips.push([view.index, Boolean(flip.h), Boolean(flip.v)]);
  }
  return {
    rotations,
    flips,
    deleted: [...state.deleted],
    order: state.views.map((view) => view.index),
  };
}

function baseName(name) {
  return String(name || '문서').replace(/\.[^.]+$/, '');
}

async function imageElementToPngBytes(image) {
  const w = image.naturalWidth || image.width || 1;
  const h = image.naturalHeight || image.height || 1;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0, w, h);
  return { pngBytes: await canvasToBytes(canvas, 'image/png'), width: w, height: h };
}

async function buildPageSpecs() {
  const specs = [];
  for (const view of state.views) {
    const viewAnnotations = state.annotations.filter((a) => a.page === view.index);
    const rotation = currentRotation(view);
    const flip = currentFlip(view);
    if (view.page && view.sourcePageIndex !== null && view.sourcePageIndex !== undefined) {
      specs.push({
        kind: 'pdf',
        sourceIndex: view.sourcePageIndex,
        rotation,
        flip,
        annotations: viewAnnotations,
      });
    } else if (view.image) {
      const encoded = await imageElementToPngBytes(view.image);
      specs.push({
        kind: 'image',
        pngBytes: encoded.pngBytes,
        width: encoded.width,
        height: encoded.height,
        targetW: view.targetPageW || 595.28,
        rotation,
        flip,
        annotations: viewAnnotations,
      });
    }
  }
  return specs;
}

async function savePdfTo(targetPath, defaultName) {
  const specs = await buildPageSpecs();
  const result = await api.savePdf({
    bytes: state.originalBytes,
    targetPath,
    annotations: state.annotations,
    pageOps: pageOps(),
    pageSpecs: specs,
    defaultName,
  });
  return result;
}

async function save({ as = false, exportOnly = false, andClose = false } = {}) {
  if (!state.doc || state.saving) return false;
  if (Date.now() - (state._lastSaveCall || 0) < 250) return false;
  state._lastSaveCall = Date.now();
  state.saving = true;
  try {
    const saveAsPdf = state.doc.kind === 'pdf' || state.views.length > 1;
    if (saveAsPdf) {
      const isInPlace = !as && !exportOnly && state.doc.kind === 'pdf' && Boolean(state.doc.path);
      const result = await savePdfTo(
        isInPlace ? state.doc.path : null,
        `${baseName(state.doc.name)}${state.doc.kind === 'pdf' ? '-주석' : ''}.pdf`,
      );
      if (result.canceled) return false;
      if (isInPlace) {
        state.doc.size = result.bytes;
      } else if (as || state.doc.kind !== 'pdf') {
        state.doc.path = result.path;
        state.doc.name = fileName(result.path);
        state.doc.kind = 'pdf';
        state.doc.size = result.bytes;
        state.doc.mtime = Date.now();
      }
      state.dirty = false;
      api.setDirty(false);
      updateChrome();
      notify(as ? '다른 이름으로 저장했습니다.' : exportOnly ? 'PDF로 내보냈습니다.' : '저장했습니다.');
      if (andClose) api.closeForced();
      return true;
    }

    // 이미지 문서
    const flatten = await flattenImage();
    const ext = String(state.doc.path).split('.').pop().toLowerCase();
    const canOverwrite = !as && !exportOnly && ['png', 'jpg', 'jpeg'].includes(ext);
    const format = canOverwrite && (ext === 'jpg' || ext === 'jpeg') ? 'jpeg' : 'png';
    const mime = format === 'jpeg' ? 'image/jpeg' : 'image/png';
    const bytes = await canvasToBytes(flatten.canvas, mime, 0.92);
    const result = await api.saveImage({
      data: bytes,
      targetPath: canOverwrite ? state.doc.path : null,
      format,
      defaultName: `${baseName(state.doc.name)}-주석.png`,
    });
    if (result.canceled) return false;
    state.doc.path = result.path;
    state.doc.name = fileName(result.path);
    state.doc.size = bytes.byteLength;
    state.dirty = false;
    api.setDirty(false);
    updateChrome();
    notify(exportOnly ? '이미지로 내보냈습니다.' : '저장했습니다.');
    if (andClose) api.closeForced();
    return true;
  } catch (error) {
    console.error(error);
    notify(`저장하지 못했습니다: ${error.message || error}`, 5000);
    return false;
  } finally {
    state.saving = false;
  }
}

async function exportPdf() {
  if (!state.doc) return;
  if (state.doc.kind === 'pdf') {
    await save({ exportOnly: true });
    return;
  }
  if (state.saving) return;
  state.saving = true;
  try {
    const flatten = await flattenImage();
    const bytes = await canvasToBytes(flatten.canvas, 'image/png');
    const result = await api.imageToPdf({
      pngBytes: bytes,
      width: flatten.width,
      height: flatten.height,
      defaultName: `${baseName(state.doc.name)}.pdf`,
    });
    if (!result.canceled) notify('PDF로 내보냈습니다.');
  } catch (error) {
    notify(`PDF로 내보내지 못했습니다: ${error.message || error}`, 5000);
  } finally {
    state.saving = false;
  }
}

async function exportImage() {
  if (!state.doc) return;
  if (state.saving) return;
  state.saving = true;
  try {
    let canvas;
    if (state.pdf) {
      const view = currentView();
      canvas = await renderPageToCanvas(view, Math.min(2, 2000 / Math.max(1, view.baseW)) || 1);
    } else {
      canvas = (await flattenImage()).canvas;
    }
    const bytes = await canvasToBytes(canvas, 'image/png');
    const result = await api.saveImage({
      data: bytes,
      targetPath: null,
      format: 'png',
      defaultName: `${baseName(state.doc.name)}-${state.pdf ? `${displayPageNumber(state.currentId)}페이지` : '이미지'}.png`,
    });
    if (!result.canceled) notify('이미지로 내보냈습니다.');
  } catch (error) {
    console.error(error);
    notify(`내보내지 못했습니다: ${error.message || error}`, 5000);
  } finally {
    state.saving = false;
  }
}

async function renderPageToCanvas(view, requestedScale = 2) {
  if (!view.page && view.image) {
    return (await flattenImageView(view)).canvas;
  }
  const rotation = currentRotation(view);
  const flip = currentFlip(view);
  const viewport = view.page.getViewport({ scale: requestedScale, rotation });
  let canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  let ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await view.page.render({ canvas, canvasContext: ctx, viewport, background: '#ffffff' }).promise;
  if (flip.h || flip.v) {
    canvas = flipCanvas(canvas, flip);
    ctx = canvas.getContext('2d');
  }
  drawAnnotationsToCanvas(ctx, canvas.width, canvas.height, view.index, flip);
  return canvas;
}

function flipCanvas(source, flip) {
  const canvas = document.createElement('canvas');
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.save();
  ctx.translate(flip.h ? canvas.width : 0, flip.v ? canvas.height : 0);
  ctx.scale(flip.h ? -1 : 1, flip.v ? -1 : 1);
  ctx.drawImage(source, 0, 0);
  ctx.restore();
  return canvas;
}

async function flattenImageView(view) {
  if (!view || !view.image) throw new Error('이미지가 없습니다.');
  const rotation = currentRotation(view);
  const rotated = rotation % 180 !== 0;
  const naturalW = view.image.naturalWidth || view.image.width;
  const naturalH = view.image.naturalHeight || view.image.height;
  const width = rotated ? naturalH : naturalW;
  const height = rotated ? naturalW : naturalH;
  let canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  let ctx = canvas.getContext('2d');
  ctx.save();
  ctx.translate(width / 2, height / 2);
  ctx.rotate((rotation * Math.PI) / 180);
  ctx.drawImage(view.image, -naturalW / 2, -naturalH / 2, naturalW, naturalH);
  ctx.restore();
  const flip = currentFlip(view);
  if (flip.h || flip.v) {
    canvas = flipCanvas(canvas, flip);
    ctx = canvas.getContext('2d');
  }
  drawAnnotationsToCanvas(ctx, width, height, view.index, flip);
  return { canvas, width, height };
}

async function flattenImage() {
  return flattenImageView(state.views[0]);
}

function drawAnnotationsToCanvas(ctx, width, height, pageIndex = null, flip = null) {
  for (const raw of state.annotations) {
    if (pageIndex !== null && raw.page !== pageIndex) continue;
    const annotation = flipAnnotation(raw, flip);
    const strokeWidth = Math.max(1, (annotation.width || 0.003) * width);
    const color = annotation.color || '#1c1c1e';
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = strokeWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (annotation.type === 'highlight') {
      ctx.globalAlpha = annotation.opacity ?? 0.35;
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillRect(annotation.x * width, annotation.y * height, annotation.w * width, annotation.h * height);
    } else if (annotation.type === 'rect') {
      ctx.strokeRect(annotation.x * width, annotation.y * height, annotation.w * width, annotation.h * height);
    } else if (annotation.type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(
        (annotation.x + annotation.w / 2) * width,
        (annotation.y + annotation.h / 2) * height,
        Math.max(1, (annotation.w * width) / 2),
        Math.max(1, (annotation.h * height) / 2),
        0, 0, Math.PI * 2,
      );
      ctx.stroke();
    } else if (annotation.type === 'line' || annotation.type === 'arrow') {
      const [start, end] = annotation.points || [];
      if (!start || !end) { ctx.restore(); continue; }
      const x1 = start[0] * width;
      const y1 = start[1] * height;
      const x2 = end[0] * width;
      const y2 = end[1] * height;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      if (annotation.type === 'arrow') {
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const head = Math.max(8, strokeWidth * 4.5);
        ctx.beginPath();
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - Math.cos(angle - 0.45) * head, y2 - Math.sin(angle - 0.45) * head);
        ctx.moveTo(x2, y2);
        ctx.lineTo(x2 - Math.cos(angle + 0.45) * head, y2 - Math.sin(angle + 0.45) * head);
        ctx.stroke();
      }
    } else if (annotation.type === 'freehand' || annotation.type === 'signature') {
      const points = annotation.points || [];
      if (points.length < 2) { ctx.restore(); continue; }
      ctx.beginPath();
      ctx.moveTo(points[0][0] * width, points[0][1] * height);
      for (let i = 1; i < points.length; i += 1) {
        ctx.lineTo(points[i][0] * width, points[i][1] * height);
      }
      ctx.stroke();
    } else if (annotation.type === 'text') {
      const fontPx = Math.max(4, (annotation.fontSize || 0.02) * width);
      ctx.font = `${fontPx}px -apple-system, "Noto Sans KR", "NanumGothic", sans-serif`;
      ctx.textBaseline = 'top';
      const lines = String(annotation.text || '').split('\n');
      lines.forEach((line, index) => {
        ctx.fillText(line, annotation.x * width, annotation.y * height + index * fontPx * 1.3);
      });
    }
    ctx.restore();
  }
}

function canvasToBytes(canvas, mime, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(async (blob) => {
      if (!blob) { reject(new Error('이미지를 만들 수 없습니다.')); return; }
      resolve(new Uint8Array(await blob.arrayBuffer()));
    }, mime, quality);
  });
}

/* ------------------------------------------------------------------ */
/* UI 갱신                                                             */
/* ------------------------------------------------------------------ */

function updateChrome() {
  if (!state.doc) {
    els.docTitle.textContent = 'TooSee';
    els.docSub.textContent = 'PDF & Image Viewer';
    els.statusPath.textContent = 'Ready';
    els.pageCurrent.textContent = '–';
    els.pageTotal.textContent = '–';
    updateTitle();
    return;
  }
  els.docTitle.textContent = state.doc.name;
  const multi = isMultiPageMode();
  if (multi) {
    const view = state.views[0];
    let sizeText = '';
    if (view) {
      const size = computeBaseSize(view);
      sizeText = `${Math.round(size.w)} × ${Math.round(size.h)} pt`;
    }
    els.docSub.textContent = `${state.pdf ? 'PDF' : '문서'} · ${state.views.length}페이지${sizeText ? ` · ${sizeText}` : ''}`;
    els.statusPath.textContent = state.doc.path || '저장되지 않은 문서';
  } else {
    const view = state.views[0];
    const w = view?.image?.naturalWidth || 0;
    const h = view?.image?.naturalHeight || 0;
    const ext = String(state.doc.path || state.doc.name).split('.').pop().toUpperCase();
    els.docSub.textContent = `${ext} 이미지 · ${w} × ${h} · ${formatBytes(state.doc.size)}`;
    els.statusPath.textContent = state.doc.path || state.doc.name;
  }
  const info = [];
  if (multi) info.push(`${state.views.length}페이지`);
  if (state.doc.size) info.push(formatBytes(state.doc.size));
  if (state.annotations.length) info.push(`주석 ${state.annotations.length}개`);
  els.sidebarInfo.textContent = info.join(' · ');
  els.pageNav.classList.toggle('disabled', !multi);
  els.pageCurrent.textContent = multi ? String(displayPageNumber(state.currentId) || 1) : '–';
  els.pageTotal.textContent = multi ? String(state.views.length) : '–';
  els.statusZoom.textContent = `${Math.round(state.scale * 100)}%`;
  updateTitle();
}

function setTool(tool) {
  state.tool = tool === 'textselect' ? 'select' : tool;
  if (state.tool === 'highlight' && state.color === '#1c1c1e') {
    state.color = '#ffcc00';
    updateColorSwatches();
  }
  document.body.dataset.tool = state.tool;
  $$('.mb-btn[data-tool]').forEach((button) => button.classList.toggle('active', button.dataset.tool === state.tool));
  if (tool !== 'select' && !state.markupVisible) toggleMarkup(true);
}

function updateColorSwatches() {
  $$('#colorGroup .swatch').forEach((button) => {
    button.classList.toggle('active', button.dataset.color === state.color);
  });
}

function toggleMarkup(force) {
  const show = force ?? !state.markupVisible;
  state.markupVisible = show;
  els.markupbar.hidden = !show;
  $('#btnMarkup').classList.toggle('on', show);
}

function updateRecentList(recents) {
  els.welcomeRecents.innerHTML = '';
  recents.slice(0, 5).forEach((filePath) => {
    const button = document.createElement('button');
    button.className = 'recent-item';
    button.innerHTML = '<svg><use href="#i-doc"/></svg><span class="r-name"></span><span class="r-path"></span>';
    button.querySelector('.r-name').textContent = fileName(filePath);
    button.querySelector('.r-path').textContent = shortenPath(filePath);
    button.title = filePath;
    button.addEventListener('click', () => loadPath(filePath));
    els.welcomeRecents.appendChild(button);
  });
}

async function refreshRecents() {
  try {
    updateRecentList(await api.recents());
  } catch {
    /* 무시 */
  }
}

function openPrintDialog() {
  if (!state.doc || !state.views.length) return;
  if (state.printing) {
    notify('인쇄를 준비하고 있습니다…');
    return;
  }
  if (state.views.length <= 1) {
    printDocument(state.views);
    return;
  }

  const selected = getSelectedViews();
  const cur = currentView();
  const selBtn = $('#printScopeSelected');
  const curBtn = $('#printScopeCurrent');
  const allBtn = $('#printScopeAll');

  if (selected.length > 0) {
    selBtn.hidden = false;
    $('#printScopeSelectedTitle').textContent = `선택한 ${selected.length}페이지만 인쇄`;
    $('#printScopeSelectedDetail').textContent = formatPageNumbersSummary(selected);
  } else {
    selBtn.hidden = true;
  }

  const curNo = cur ? state.views.indexOf(cur) + 1 : 1;
  const sameAsSelected = selected.length === 1 && cur && selected[0].id === cur.id;
  curBtn.hidden = !cur || sameAsSelected;
  $('#printScopeCurrentTitle').textContent = `현재 페이지(${curNo}페이지)만 인쇄`;
  $('#printScopeCurrentDetail').textContent = '지금 보고 있는 1페이지만 인쇄합니다';

  $('#printScopeAllTitle').textContent = `전체 ${state.views.length}페이지 인쇄`;
  $('#printScopeAllDetail').textContent = `1–${state.views.length}페이지 전체`;

  // 여러 페이지가 선택된 상태라면 '선택한 페이지 인쇄'를 기본 강조, 아니면 '전체'를 강조
  const preferSelected = selected.length > 0 && (state.sidebarFocused || selected.length > 1);
  selBtn.classList.toggle('primary-option', preferSelected);
  allBtn.classList.toggle('primary-option', !preferSelected);

  els.printScopeDialog.hidden = false;
}

function printSelectedPages() {
  if (!state.doc || !state.views.length) return;
  const selected = getSelectedViews();
  if (selected.length > 0) {
    printDocument(selected);
    return;
  }
  const cur = currentView();
  if (cur) {
    printDocument([cur]);
  } else {
    notify('인쇄할 페이지를 왼쪽 목록에서 선택해 주세요.');
  }
}

async function printDocument(targetViews = null) {
  const viewsToPrint = Array.isArray(targetViews) && targetViews.length ? targetViews : state.views;
  if (!state.doc || !viewsToPrint.length) return;
  if (state.printing) {
    notify('인쇄를 준비하고 있습니다…');
    return;
  }
  state.printing = true;
  const total = viewsToPrint.length;

  try {
    const job = await api.printStart();
    if (!job?.jobId) throw new Error('인쇄 작업을 만들 수 없습니다.');

    for (let i = 0; i < total; i += 1) {
      const view = viewsToPrint[i];
      let canvas;
      if (view.page) {
        const scale = Math.max(1, 1500 / Math.max(1, view.baseW, view.baseH));
        canvas = await renderPageToCanvas(view, Math.min(3, scale));
      } else {
        canvas = (await flattenImageView(view)).canvas;
      }
      const fitted = downscaleCanvas(canvas, 1600);
      const data = await canvasToBytes(fitted, 'image/jpeg', 0.86);
      fitted.width = 0;
      fitted.height = 0;
      if (fitted !== canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      await api.printAddPage(job.jobId, i, data);
      notify(`인쇄 준비 중… ${i + 1}/${total}`, 600000);
      // 큰 문서에서도 화면이 멈추지 않도록 매 페이지 양보한다.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    notify('인쇄 대화상자를 여는 중…', 600000);
    const result = await api.printFinish(job.jobId);
    if (result?.success) {
      notify(result.test ? '인쇄 내용을 PDF로 저장했습니다.' : `인쇄 대화상자를 열었습니다 (${total}페이지).`);
    } else {
      const reason = String(result?.failureReason || '');
      if (/cancel|취소/i.test(reason)) notify('인쇄를 취소했습니다.');
      else notify(`인쇄하지 못했습니다${reason ? `: ${reason}` : ''}`, 5000);
    }
  } catch (error) {
    console.error('print failed', error);
    notify(`인쇄하지 못했습니다: ${error.message || error}`, 5000);
  } finally {
    state.printing = false;
  }
}

function downscaleCanvas(source, maxDim) {
  const longest = Math.max(source.width, source.height);
  if (!longest || longest <= maxDim) return source;
  const scale = maxDim / longest;
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(source.width * scale));
  canvas.height = Math.max(1, Math.round(source.height * scale));
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/* ------------------------------------------------------------------ */
/* 메뉴 액션                                                           */
/* ------------------------------------------------------------------ */

async function handleMenu(action) {
  if (action.startsWith('tool:')) {
    setTool(action.slice(5));
    return;
  }
  switch (action) {
    case 'save':
      await save();
      break;
    case 'save-and-close':
      await save({ andClose: true });
      break;
    case 'save-as':
      await save({ as: true });
      break;
    case 'export-pdf':
      await exportPdf();
      break;
    case 'export-image':
      await exportImage();
      break;
    case 'print':
      openPrintDialog();
      break;
    case 'print-selected':
      printSelectedPages();
      break;
    case 'undo':
      undo();
      break;
    case 'redo':
      redo();
      break;
    case 'delete-annotation':
      deleteSelectedAnnotation();
      break;
    case 'clear-annotations':
      clearAnnotations();
      break;
    case 'search':
      openSearch();
      break;
    case 'toggle-sidebar':
      toggleSidebar();
      break;
    case 'toggle-markup':
      toggleMarkup();
      break;
    case 'toggle-annotations':
      toggleSidebar(true);
      switchSidebarTab('annots');
      break;
    case 'zoom-in':
      zoomBy(1.25);
      break;
    case 'zoom-out':
      zoomBy(1 / 1.25);
      break;
    case 'actual-size':
      setScale(1, 'none');
      break;
    case 'fit':
      setScale(fitScale('width'), 'width');
      break;
    case 'rotate-left':
      rotateCurrent(-90);
      break;
    case 'rotate-right':
      rotateCurrent(90);
      break;
    case 'prev-page': {
      const position = state.views.indexOf(currentView());
      const index = Math.max(0, position - 1);
      if (state.views[index]) scrollToView(state.views[index]);
      break;
    }
    case 'next-page': {
      const position = state.views.indexOf(currentView());
      const index = Math.min(state.views.length - 1, position + 1);
      if (state.views[index]) scrollToView(state.views[index]);
      break;
    }
    case 'goto-page':
      askGotoPage();
      break;
    case 'insert-image-file':
      await promptInsertImageFiles();
      break;
    case 'insert-image-url':
      openUrlImageDialog();
      break;
    case 'delete-page':
      deleteCurrentPage();
      break;
    default:
      break;
  }
}

/* ------------------------------------------------------------------ */
/* 이벤트 연결                                                         */
/* ------------------------------------------------------------------ */

function bindUi() {
  $('#btnSidebar').classList.add('on');
  $('#btnSidebar').addEventListener('click', () => toggleSidebar());
  $('#btnMarkup').addEventListener('click', () => toggleMarkup());
  $('#btnMarkupDone').addEventListener('click', () => toggleMarkup(false));
  $('#btnZoomIn').addEventListener('click', () => zoomBy(1.25));
  $('#btnZoomOut').addEventListener('click', () => zoomBy(1 / 1.25));
  $('#btnRotate').addEventListener('click', () => rotateCurrent(90));
  $('#btnPrint').addEventListener('click', (event) => {
    event.stopPropagation();
    openPrintDialog();
  });
  $('#btnPrintSelected')?.addEventListener('click', printSelectedPages);
  $('#printScopeSelected')?.addEventListener('click', () => {
    els.printScopeDialog.hidden = true;
    printSelectedPages();
  });
  $('#printScopeCurrent')?.addEventListener('click', () => {
    els.printScopeDialog.hidden = true;
    const cur = currentView();
    if (cur) printDocument([cur]);
  });
  $('#printScopeAll')?.addEventListener('click', () => {
    els.printScopeDialog.hidden = true;
    printDocument(state.views);
  });
  $('#printScopeCancel')?.addEventListener('click', () => {
    els.printScopeDialog.hidden = true;
  });
  $('#btnSearch').addEventListener('click', openSearch);
  $('#btnShare').addEventListener('click', () => {
    if (!state.doc) return;
    exportImage();
  });
  $('#btnUndo').addEventListener('click', undo);
  $('#btnRedo').addEventListener('click', redo);
  $('#btnDeleteAnn').addEventListener('click', deleteSelectedAnnotation);

  $('#btnZoomMenu').addEventListener('click', (event) => {
    event.stopPropagation();
    if (els.zoomMenu.hidden) {
      const rect = event.currentTarget.getBoundingClientRect();
      els.zoomMenu.style.top = `${rect.bottom + 6}px`;
      els.zoomMenu.style.left = `${Math.max(8, rect.right - 120)}px`;
      els.zoomMenu.hidden = false;
    } else {
      els.zoomMenu.hidden = true;
    }
  });
  els.zoomMenu.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    els.zoomMenu.hidden = true;
    if (button.dataset.zoom === 'fit') setScale(fitScale('width'), 'width');
    else setScale(Number(button.dataset.zoom), 'none');
  });
  document.addEventListener('click', (event) => {
    if (!els.zoomMenu.hidden && !els.zoomMenu.contains(event.target) && event.target.id !== 'btnZoomMenu') {
      els.zoomMenu.hidden = true;
    }
    if (!els.pageMenu.hidden && !els.pageMenu.contains(event.target)) {
      els.pageMenu.hidden = true;
    }
    if (!els.gotoDialog.hidden && !els.gotoDialog.contains(event.target)) {
      els.gotoDialog.hidden = true;
    }
    if (els.printScopeDialog && !els.printScopeDialog.hidden && !els.printScopeDialog.contains(event.target)) {
      els.printScopeDialog.hidden = true;
    }
  });

  els.pageMenu.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    event.stopPropagation();
    handlePageMenu(button.dataset.action);
  });

  const sidebarMenu = $('#btnSidebarMenu');
  if (sidebarMenu) {
    sidebarMenu.addEventListener('click', (event) => {
      event.stopPropagation();
      const view = currentView();
      if (!view) return;
      const rect = event.currentTarget.getBoundingClientRect();
      openPageMenu(view.id, rect.left, rect.bottom + 6);
    });
  }

  els.content.addEventListener('scroll', closePageMenu, { passive: true });

  $('#btnPrev').addEventListener('click', () => handleMenu('prev-page'));
  $('#btnNext').addEventListener('click', () => handleMenu('next-page'));
  $('#btnGoto').addEventListener('click', askGotoPage);

  $('#gotoGo').addEventListener('click', () => {
    const value = Number(els.gotoInput.value);
    els.gotoDialog.hidden = true;
    gotoPage(value);
  });
  $('#gotoCancel').addEventListener('click', () => { els.gotoDialog.hidden = true; });
  els.gotoInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const value = Number(els.gotoInput.value);
      els.gotoDialog.hidden = true;
      gotoPage(value);
    } else if (event.key === 'Escape') {
      els.gotoDialog.hidden = true;
    }
    event.stopPropagation();
  });

  $$('.mb-btn[data-tool]').forEach((button) => {
    button.addEventListener('click', () => setTool(button.dataset.tool));
  });
  $$('#colorGroup .swatch').forEach((button) => {
    button.addEventListener('click', () => {
      state.color = button.dataset.color;
      $$('#colorGroup .swatch').forEach((other) => other.classList.toggle('active', other === button));
    });
  });
  $$('#widthGroup .width-btn').forEach((button) => {
    button.addEventListener('click', () => {
      state.strokeWidth = Number(button.dataset.width);
      $$('#widthGroup .width-btn').forEach((other) => other.classList.toggle('active', other === button));
    });
  });

  $$('.side-tab').forEach((button) => {
    button.addEventListener('click', () => switchSidebarTab(button.dataset.tab));
  });

  if (els.thumbTrash) {
    els.thumbTrash.addEventListener('dragover', (event) => {
      if (!state.dragging) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      els.thumbTrash.classList.add('active');
    });
    els.thumbTrash.addEventListener('dragleave', () => els.thumbTrash.classList.remove('active'));
    els.thumbTrash.addEventListener('drop', (event) => {
      if (!state.dragging) return;
      event.preventDefault();
      const id = state.dragging.id;
      els.thumbTrash.classList.remove('active');
      state.dragging = null;
      clearDropMarks();
      deletePage(id);
    });
  }

  els.thumbList.addEventListener('dragover', (event) => {
    if (!state.dragging || event.target !== els.thumbList) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    els.thumbList.classList.add('drop-end');
  });
  els.thumbList.addEventListener('dragleave', (event) => {
    if (event.target === els.thumbList) els.thumbList.classList.remove('drop-end');
  });
  els.thumbList.addEventListener('drop', (event) => {
    if (!state.dragging || event.target !== els.thumbList) return;
    event.preventDefault();
    const from = state.views.findIndex((v) => v.id === state.dragging.id);
    els.thumbList.classList.remove('drop-end');
    clearDropMarks();
    if (from >= 0) movePage(from, state.views.length);
  });

  $('#searchInput').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(runSearch, 250);
  });
  $('#searchInput').addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.shiftKey) nextSearchResult(-1);
      else if (state.search.matches.length) nextSearchResult(1);
      else runSearch();
    } else if (event.key === 'Escape') {
      closeSearch();
    }
    event.stopPropagation();
  });
  $('#searchNext').addEventListener('click', () => nextSearchResult(1));
  $('#searchPrev').addEventListener('click', () => nextSearchResult(-1));
  $('#searchClose').addEventListener('click', closeSearch);

  $('#welcomeOpen').addEventListener('click', async () => {
    const filePath = await api.openDialog();
    if (filePath) loadPath(filePath);
  });
  $('#welcomeRecent').addEventListener('click', async () => {
    const recents = await api.recents();
    if (recents.length) loadPath(recents[0]);
    else {
      const filePath = await api.openDialog();
      if (filePath) loadPath(filePath);
    }
  });

  window.addEventListener('pointermove', windowPointerMove);
  window.addEventListener('pointerup', windowPointerUp);
  window.addEventListener('pointercancel', windowPointerUp);

  els.content.addEventListener('scroll', () => {
    if (els.content._tick) return;
    els.content._tick = true;
    requestAnimationFrame(() => {
      els.content._tick = false;
      updateCurrentPageFromScroll();
      scheduleRender();
    });
  });

  els.content.addEventListener('wheel', (event) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    zoomBy(event.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });

  window.addEventListener('resize', debounce(() => {
    if (state.fitMode === 'width' && state.doc) setScale(fitScale('width'), 'width', false);
    else scheduleRender();
    renderThumbnails();
  }, 180));

  const btnInsertImageFile = $('#btnInsertImageFile');
  if (btnInsertImageFile) {
    btnInsertImageFile.addEventListener('click', () => promptInsertImageFiles());
  }
  const btnInsertImageUrl = $('#btnInsertImageUrl');
  if (btnInsertImageUrl) {
    btnInsertImageUrl.addEventListener('click', () => openUrlImageDialog());
  }

  $('#urlImageGo')?.addEventListener('click', async () => {
    const url = els.urlImageInput.value.trim();
    els.urlImageDialog.hidden = true;
    const targetIdx = pendingUrlInsertAt;
    pendingUrlInsertAt = null;
    if (url) await insertImageFromUrl(url, targetIdx);
  });
  $('#urlImageCancel')?.addEventListener('click', () => {
    els.urlImageDialog.hidden = true;
    pendingUrlInsertAt = null;
  });
  els.urlImageInput?.addEventListener('keydown', async (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      const url = els.urlImageInput.value.trim();
      els.urlImageDialog.hidden = true;
      const targetIdx = pendingUrlInsertAt;
      pendingUrlInsertAt = null;
      if (url) await insertImageFromUrl(url, targetIdx);
    } else if (event.key === 'Escape') {
      els.urlImageDialog.hidden = true;
      pendingUrlInsertAt = null;
    }
    event.stopPropagation();
  });

  $('#closeConfirmCancel')?.addEventListener('click', () => { els.closeConfirmDialog.hidden = true; });
  $('#closeConfirmDiscard')?.addEventListener('click', () => {
    els.closeConfirmDialog.hidden = true;
    api.closeForced();
  });
  $('#closeConfirmSave')?.addEventListener('click', async () => {
    els.closeConfirmDialog.hidden = true;
    await save({ andClose: true });
  });

  els.content.addEventListener('pointerdown', () => { state.sidebarFocused = false; });
  els.sidebar.addEventListener('pointerdown', () => { state.sidebarFocused = true; });

  // 드래그 앤 드롭 (Tauri 네이티브 파일 드롭 + 브라우저 인터넷 그림 드롭)
  let dragDepth = 0;

  if (api.isTauri && typeof api.onDragDrop === 'function') {
    const isPointInSidebar = (pos) => {
      if (!pos || !state.sidebarVisible) return false;
      const dpr = window.devicePixelRatio || 1;
      // Tauri drag-drop coordinates may be physical or logical depending on platform; handle both safely.
      const rect = els.sidebar.getBoundingClientRect();
      const x = pos.x > window.innerWidth ? pos.x / dpr : pos.x;
      const y = pos.y > window.innerHeight ? pos.y / dpr : pos.y;
      return { inside: x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom, x, y };
    };

    api.onDragOver((payload) => {
      const hit = isPointInSidebar(payload?.position);
      if (hit && hit.inside && state.doc) {
        els.dropOverlay.classList.remove('show');
        showSidebarInsertMarker(hit.y);
      } else {
        clearSidebarInsertMarker();
        els.dropOverlay.classList.add('show');
      }
    });

    api.onDragLeave(() => {
      els.dropOverlay.classList.remove('show');
      clearSidebarInsertMarker();
    });

    api.onDragDrop(async (payload) => {
      els.dropOverlay.classList.remove('show');
      const paths = payload?.paths || [];
      const hit = isPointInSidebar(payload?.position);
      const insertIdx = hit && hit.inside && state.doc ? computeSidebarInsertPosition(hit.y).index : null;
      clearSidebarInsertMarker();
      if (!paths.length) return;

      if (hit && hit.inside && state.doc) {
        await insertImagesFromPaths(paths, insertIdx);
      } else {
        await loadPath(paths[0]);
      }
    });
  }

  // 왼쪽 사이드바에 웹 브라우저에서 그림을 바로 끌어다 놓기 (HTML5 drag-and-drop)
  els.sidebar.addEventListener('dragover', (event) => {
    if (state.dragging) return;
    const types = [...(event.dataTransfer?.types || [])];
    const hasWebOrFile = types.includes('Files') || types.includes('text/uri-list') || types.includes('text/html');
    if (!hasWebOrFile) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    showSidebarInsertMarker(event.clientY);
  });
  els.sidebar.addEventListener('dragleave', (event) => {
    if (state.dragging) return;
    if (!els.sidebar.contains(event.relatedTarget)) {
      clearSidebarInsertMarker();
    }
  });
  els.sidebar.addEventListener('drop', async (event) => {
    if (state.dragging) return;
    event.preventDefault();
    event.stopPropagation();
    const insertIdx = computeSidebarInsertPosition(event.clientY).index;
    clearSidebarInsertMarker();

    const files = event.dataTransfer?.files;
    if (files && files.length) {
      const inserted = await insertImagesFromFiles(files, insertIdx);
      if (inserted > 0) return;
    }
    const url = extractImageUrlFromDataTransfer(event.dataTransfer);
    if (url) {
      await insertImageFromUrl(url, insertIdx);
    }
  });

  window.addEventListener('dragenter', (event) => {
    if (state.dragging) return;
    if (![...(event.dataTransfer?.types || [])].includes('Files')) return;
    dragDepth += 1;
    els.dropOverlay.classList.add('show');
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.dropOverlay.classList.remove('show');
  });
  window.addEventListener('dragover', (event) => event.preventDefault());
  window.addEventListener('drop', async (event) => {
    event.preventDefault();
    dragDepth = 0;
    els.dropOverlay.classList.remove('show');
    if (state.dragging) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      const filePath = api.getPathForFile(file);
      if (filePath) {
        loadPath(filePath);
        return;
      }
      if (file.type?.startsWith('image/')) {
        await insertImagesFromFiles(event.dataTransfer.files);
        return;
      }
    }
    const url = extractImageUrlFromDataTransfer(event.dataTransfer);
    if (url) await insertImageFromUrl(url);
  });

  // 클립보드 붙여넣기 (인터넷/스크린샷에서 복사한 그림이나 이미지 URL을 현재 페이지 뒤에 바로 삽입)
  window.addEventListener('paste', async (event) => {
    const target = event.target;
    const typing = target && (target.matches('input, textarea') || target.isContentEditable);
    if (typing) return;
    const items = [...(event.clipboardData?.items || [])];
    const imageFiles = items
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean);
    if (imageFiles.length) {
      event.preventDefault();
      await insertImagesFromFiles(imageFiles);
      return;
    }
    const text = (event.clipboardData?.getData('text/plain') || '').trim();
    if (/^https?:\/\/\S+\.(png|jpe?g|webp|gif|bmp|avif|svg|tiff?|heic|jxl)(\?\S*)?$/i.test(text)) {
      event.preventDefault();
      await insertImageFromUrl(text);
    }
  });

  // 키보드
  window.addEventListener('keydown', (event) => {
    const target = event.target;
    const typing = target && (target.matches('input, textarea') || target.isContentEditable);
    if (event.key === 'Escape') {
      if (!els.closeConfirmDialog.hidden) els.closeConfirmDialog.hidden = true;
      else if (els.printScopeDialog && !els.printScopeDialog.hidden) els.printScopeDialog.hidden = true;
      else if (!els.urlImageDialog.hidden) { els.urlImageDialog.hidden = true; pendingUrlInsertAt = null; }
      else if (!els.pageMenu.hidden) closePageMenu();
      else if (!els.searchbar.hidden) closeSearch();
      else if (!els.gotoDialog.hidden) els.gotoDialog.hidden = true;
      else if (state.selectedId) selectAnnotation(null);
      else if (state.pending) {
        state.pending = null;
        drawNearbyOverlays();
      }
      return;
    }
    if (typing) return;
    if ((event.metaKey || event.ctrlKey) && !event.altKey) {
      const key = event.key.toLowerCase();
      if (key === 's') {
        event.preventDefault();
        save({ as: event.shiftKey });
        return;
      }
      if (key === 'o') {
        event.preventDefault();
        (async () => {
          const filePath = await api.openDialog();
          if (filePath) loadPath(filePath);
        })();
        return;
      }
      if (key === 'i' && event.shiftKey) {
        event.preventDefault();
        promptInsertImageFiles();
        return;
      }
      if (key === 'p') {
        event.preventDefault();
        if (event.shiftKey) printSelectedPages();
        else openPrintDialog();
        return;
      }
      if (key === 'f') {
        event.preventDefault();
        openSearch();
        return;
      }
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      if (state.selectedId) {
        event.preventDefault();
        deleteSelectedAnnotation();
        return;
      }
      if (state.views.length > 1 && (state.selectedPageIds.size > 0 || (state.sidebarFocused && state.currentId))) {
        event.preventDefault();
        const targets = state.selectedPageIds.size > 0 ? [...state.selectedPageIds] : [state.currentId];
        deletePagesByIds(targets, { confirm: targets.length > 1 });
        return;
      }
    }
    if (state.sidebarFocused && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && state.views.length > 1) {
      event.preventDefault();
      const idx = state.views.findIndex((v) => v.id === (state.selectedPageId || state.currentId));
      const nextIdx = clamp(idx + (event.key === 'ArrowDown' ? 1 : -1), 0, state.views.length - 1);
      const nextView = state.views[nextIdx];
      if (nextView) {
        selectPage(nextView.id, { range: event.shiftKey, fromSidebar: true });
        scrollToView(nextView, false);
      }
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const tools = {
      v: 'select', h: 'highlight', r: 'rect', o: 'ellipse', l: 'line',
      a: 'arrow', d: 'freehand', x: 'text', s: 'signature',
    };
    const tool = tools[event.key.toLowerCase()];
    if (tool) {
      setTool(tool);
      toggleMarkup(true);
    }
  });

  api.onMenu(handleMenu);
  api.onOpenPath((filePath) => loadPath(filePath));
  if (typeof api.onConfirmClose === 'function') {
    api.onConfirmClose(() => {
      if (els.closeConfirmDialog) els.closeConfirmDialog.hidden = false;
    });
  }
}

async function init() {
  bindUi();
  await refreshRecents();
  const pending = await api.ready();
  if (pending) await loadPath(pending);
  else updateChrome();
}

init().catch((error) => {
  console.error(error);
  notify(`시작하지 못했습니다: ${error.message || error}`, 5000);
});
