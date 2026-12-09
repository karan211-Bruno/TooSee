/* TooSee Tauri v2 Desktop Adapter
 * Bridges window.previewAPI to the Rust Tauri v2 backend with zero-copy binary IPC
 * and pdf-lib Korean annotation/page-composition support.
 */
(function () {
  'use strict';
  if (window.previewAPI) return;

  const tauri = window.__TAURI__;
  if (!tauri || !tauri.core) {
    console.error('Tauri runtime not found.');
    return;
  }

  const invoke = tauri.core.invoke;
  const listen = tauri.event.listen;

  const PDFLib = window.PDFLib;
  const {
    PDFDocument,
    PDFContentStream,
    rgb,
    degrees,
    BlendMode,
    StandardFonts,
    LineCapStyle,
    pushGraphicsState,
    popGraphicsState,
    concatTransformationMatrix,
  } = PDFLib;

  const clamp01 = (n) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

  function parseColor(hex) {
    const value = String(hex || '#000000').replace('#', '');
    const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
    const n = parseInt(full.slice(0, 6) || '000000', 16);
    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }

  function normPoint(rotation, width, height, u, v) {
    const r = ((rotation % 360) + 360) % 360;
    if (r === 90) return { x: clamp01(v) * width, y: clamp01(u) * height };
    if (r === 180) return { x: (1 - clamp01(u)) * width, y: clamp01(v) * height };
    if (r === 270) return { x: (1 - clamp01(v)) * width, y: (1 - clamp01(u)) * height };
    return { x: clamp01(u) * width, y: (1 - clamp01(v)) * height };
  }

  function bboxFromPoints(points) {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const x0 = Math.min(...xs);
    const y0 = Math.min(...ys);
    return { x: x0, y: y0, w: Math.max(...xs) - x0, h: Math.max(...ys) - y0 };
  }

  function drawAnnotation(page, annotation, font) {
    const rotation = page.getRotation().angle || 0;
    const W = page.getWidth();
    const H = page.getHeight();
    const displayH = rotation % 180 === 0 ? H : W;
    const color = parseColor(annotation.color);
    const opacity = Math.min(1, Math.max(0.05, Number(annotation.opacity) || 1));
    const lineWidth = Math.max(0.4, clamp01(annotation.width ?? 0.003) * W);
    const type = annotation.type;
    const P = (u, v) => normPoint(rotation, W, H, u, v);

    if (type === 'highlight' || type === 'rect' || type === 'ellipse') {
      const x = clamp01(annotation.x);
      const y = clamp01(annotation.y);
      const w = clamp01(annotation.w);
      const h = clamp01(annotation.h);
      const corners = [P(x, y), P(x + w, y), P(x + w, y + h), P(x, y + h)];
      const box = bboxFromPoints(corners);
      if (box.w < 0.5 || box.h < 0.5) return;
      if (type === 'highlight') {
        page.drawRectangle({
          x: box.x,
          y: box.y,
          width: box.w,
          height: box.h,
          color,
          opacity: Math.min(opacity, 0.45),
          blendMode: BlendMode.Multiply,
          borderWidth: 0,
        });
      } else if (type === 'rect') {
        page.drawRectangle({
          x: box.x,
          y: box.y,
          width: box.w,
          height: box.h,
          borderColor: color,
          borderWidth: lineWidth,
          opacity,
        });
      } else {
        page.drawEllipse({
          x: box.x + box.w / 2,
          y: box.y + box.h / 2,
          xScale: box.w / 2,
          yScale: box.h / 2,
          borderColor: color,
          borderWidth: lineWidth,
          opacity,
        });
      }
      return;
    }

    if (type === 'line' || type === 'arrow') {
      const pts = annotation.points || [];
      if (pts.length < 2) return;
      const a = P(pts[0][0], pts[0][1]);
      const b = P(pts[1][0], pts[1][1]);
      page.drawLine({ start: a, end: b, thickness: lineWidth, color, opacity, lineCap: LineCapStyle.Round });
      if (type === 'arrow') {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len = Math.hypot(dx, dy);
        if (len > 0.01) {
          const ux = dx / len;
          const uy = dy / len;
          const head = Math.max(6, lineWidth * 5);
          const p1 = { x: b.x - ux * head - uy * head * 0.5, y: b.y - uy * head + ux * head * 0.5 };
          const p2 = { x: b.x - ux * head + uy * head * 0.5, y: b.y - uy * head - ux * head * 0.5 };
          page.drawLine({ start: b, end: p1, thickness: lineWidth, color, opacity, lineCap: LineCapStyle.Round });
          page.drawLine({ start: b, end: p2, thickness: lineWidth, color, opacity, lineCap: LineCapStyle.Round });
        }
      }
      return;
    }

    if (type === 'freehand' || type === 'signature') {
      const pts = annotation.points || [];
      if (pts.length < 2) return;
      for (let i = 1; i < pts.length; i += 1) {
        const a = P(pts[i - 1][0], pts[i - 1][1]);
        const b = P(pts[i][0], pts[i][1]);
        page.drawLine({ start: a, end: b, thickness: lineWidth, color, opacity, lineCap: LineCapStyle.Round });
      }
      return;
    }

    if (type === 'text') {
      if (!font) return;
      const size = Math.max(4, clamp01(annotation.fontSize ?? 0.02) * W);
      const lines = String(annotation.text || '').split('\n');
      const x = clamp01(annotation.x);
      const y = clamp01(annotation.y);
      lines.forEach((line, index) => {
        if (!line) return;
        const offsetDisplayY = index * size * 1.3 + size * 0.8;
        const anchor = P(x, y + offsetDisplayY / displayH);
        page.drawText(line, {
          x: anchor.x,
          y: anchor.y,
          size,
          font,
          color,
          opacity,
          rotate: degrees(rotation),
        });
      });
    }
  }

  let fontBytesPromise = null;
  async function embedAnnotationFont(pdfDoc) {
    try {
      if (!fontBytesPromise) {
        fontBytesPromise = fetch(new URL('./fonts/NanumGothic-Regular.ttf', document.baseURI).href).then((r) => {
          if (!r.ok) throw new Error('font not found');
          return r.arrayBuffer();
        });
      }
      const bytes = await fontBytesPromise;
      pdfDoc.registerFontkit(window.fontkit);
      return await pdfDoc.embedFont(bytes, { subset: false });
    } catch (e) {
      console.warn('Korean font embed failed, using Helvetica', e);
      return pdfDoc.embedFont(StandardFonts.Helvetica);
    }
  }

  function wrapPageFlip(pdfDoc, page, angle, flip) {
    if (!flip || (!flip.h && !flip.v)) return;
    const rotation = ((Number(angle) % 360) + 360) % 360;
    const odd = rotation === 90 || rotation === 270;
    const mirrorX = odd ? Boolean(flip.v) : Boolean(flip.h);
    const mirrorY = odd ? Boolean(flip.h) : Boolean(flip.v);
    if (!mirrorX && !mirrorY) return;
    const box = page.getMediaBox();
    const a = mirrorX ? -1 : 1;
    const d = mirrorY ? -1 : 1;
    const e = mirrorX ? box.x * 2 + box.width : 0;
    const f = mirrorY ? box.y * 2 + box.height : 0;
    page.node.normalize();
    const context = pdfDoc.context;
    const start = context.register(PDFContentStream.of(
      context.obj({}),
      [pushGraphicsState(), concatTransformationMatrix(a, 0, 0, d, e, f)],
    ));
    const end = context.register(PDFContentStream.of(context.obj({}), [popGraphicsState()]));
    page.node.wrapContentStreams(start, end);
  }

  async function buildComposedPdf({ bytes, annotations = [], pageOps = {}, pageSpecs = null }) {
    const hasSpecs = Array.isArray(pageSpecs) && pageSpecs.length > 0;
    const needsFont = (annotations || []).some((a) => a.type === 'text')
      || (hasSpecs && pageSpecs.some((s) => (s.annotations || []).some((a) => a.type === 'text')));

    if (hasSpecs) {
      const sourceDoc = bytes && bytes.byteLength
        ? await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false })
        : null;
      const outDoc = await PDFDocument.create();
      const font = needsFont ? await embedAnnotationFont(outDoc) : null;

      for (const spec of pageSpecs) {
        let page = null;
        if (spec.kind === 'pdf' && sourceDoc && Number.isInteger(spec.sourceIndex)) {
          const [copied] = await outDoc.copyPages(sourceDoc, [spec.sourceIndex]);
          outDoc.addPage(copied);
          page = copied;
          if (typeof spec.rotation === 'number') {
            page.setRotation(degrees(((spec.rotation % 360) + 360) % 360));
          }
        } else if (spec.kind === 'image' && spec.pngBytes) {
          const embedded = await outDoc.embedPng(spec.pngBytes);
          const ratio = (spec.height && spec.width) ? spec.height / spec.width : embedded.height / embedded.width;
          let pageW = Number(spec.targetW) || 595.28;
          let pageH = pageW * ratio;
          if (pageH > 841.89) {
            pageH = 841.89;
            pageW = pageH / ratio;
          }
          page = outDoc.addPage([pageW, pageH]);
          page.drawImage(embedded, { x: 0, y: 0, width: pageW, height: pageH });
          if (typeof spec.rotation === 'number' && spec.rotation % 360 !== 0) {
            page.setRotation(degrees(((spec.rotation % 360) + 360) % 360));
          }
        }
        if (!page) continue;
        for (const ann of spec.annotations || []) {
          try {
            drawAnnotation(page, ann, font);
          } catch (e) {
            console.warn('annotation skipped:', ann.type, e);
          }
        }
        if (spec.flip && (spec.flip.h || spec.flip.v)) {
          try {
            wrapPageFlip(outDoc, page, page.getRotation().angle, spec.flip);
          } catch (e) {
            console.warn('flip skipped:', e);
          }
        }
      }

      if (outDoc.getPageCount() === 0) throw new Error('저장할 페이지가 없습니다.');
      return outDoc.save({ useObjectStreams: true });
    }

    // Legacy fallback path
    const pdfDoc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false });
    const valid = annotations.filter((a) => Number.isInteger(a.page) && a.page >= 0);
    const font = needsFont ? await embedAnnotationFont(pdfDoc) : null;
    const pages = pdfDoc.getPages();
    for (const [index, angle] of pageOps.rotations || []) {
      if (pages[index]) pages[index].setRotation(degrees(((Number(angle) % 360) + 360) % 360));
    }
    for (const annotation of valid) {
      const page = pages[annotation.page];
      if (!page) continue;
      try { drawAnnotation(page, annotation, font); } catch (e) { console.warn('annotation skipped', e); }
    }
    for (const [index, h, v] of pageOps.flips || []) {
      const page = pages[index];
      if (!page) continue;
      try { wrapPageFlip(pdfDoc, page, page.getRotation().angle, { h: Boolean(h), v: Boolean(v) }); } catch (e) { console.warn('flip skipped', e); }
    }
    const pageCount = pages.length;
    const deleted = [...new Set(pageOps.deleted || [])].filter((i) => Number.isInteger(i) && i >= 0 && i < pageCount).sort((a, b) => b - a);
    if (deleted.length >= pageCount) throw new Error('모든 페이지를 삭제할 수는 없습니다.');
    const deletedSet = new Set(deleted);
    const remaining = [];
    for (let i = 0; i < pageCount; i += 1) if (!deletedSet.has(i)) remaining.push(i);
    let order = remaining;
    if (Array.isArray(pageOps.order) && pageOps.order.length) {
      const requested = pageOps.order.filter((i) => Number.isInteger(i) && i >= 0 && i < pageCount && !deletedSet.has(i));
      const covered = new Set(requested);
      if (requested.length >= remaining.length && remaining.every((i) => covered.has(i))) order = requested;
    }
    const isNaturalOrder = order.length === remaining.length && order.every((v, p) => v === remaining[p]);
    if (isNaturalOrder) {
      for (const index of deleted) pdfDoc.removePage(index);
      return pdfDoc.save({ useObjectStreams: true });
    }
    const outputDoc = await PDFDocument.create();
    const copied = await outputDoc.copyPages(pdfDoc, order);
    copied.forEach((page) => outputDoc.addPage(page));
    return outputDoc.save({ useObjectStreams: true });
  }

  async function saveBytesToDisk(bytes, { targetPath = null, defaultName = '문서.pdf', kind = 'pdf', format = 'png' }) {
    const raw = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const headers = {
      'x-default-name': encodeURIComponent(defaultName || '문서.pdf'),
      'x-kind': encodeURIComponent(kind || 'pdf'),
      'x-format': encodeURIComponent(format || 'png'),
    };
    if (targetPath) {
      headers['x-target-path'] = encodeURIComponent(targetPath);
    }
    return invoke('save_bytes', raw, { headers });
  }

  /* ---- Native-quality printing via dedicated @media print mount ---- */
  const printJobs = new Map();

  async function runPrintSheets(blobs) {
    let mount = document.getElementById('printMount');
    if (!mount) {
      mount = document.createElement('div');
      mount.id = 'printMount';
      document.body.appendChild(mount);
    }
    mount.innerHTML = '';
    const urls = [];
    const decodes = [];
    for (const data of blobs) {
      if (!data) continue;
      const blob = new Blob([data], { type: 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const fig = document.createElement('figure');
      fig.className = 'print-sheet';
      const img = document.createElement('img');
      img.src = url;
      fig.appendChild(img);
      mount.appendChild(fig);
      decodes.push(img.decode().catch(() => {}));
    }
    await Promise.all(decodes);
    document.body.classList.add('printing-sheets');
    const cleanup = () => {
      document.body.classList.remove('printing-sheets');
      mount.innerHTML = '';
      urls.forEach((u) => URL.revokeObjectURL(u));
    };
    window.addEventListener('afterprint', cleanup, { once: true });
    setTimeout(() => {
      window.print();
      // Fallback cleanup in case afterprint doesn't fire on some WebViews
      setTimeout(cleanup, 2500);
    }, 60);
    return { success: true };
  }

  window.previewAPI = {
    isTauri: true,
    ready: () => invoke('renderer_ready'),
    openDialog: () => invoke('open_dialog'),
    openImageDialog: () => invoke('open_image_dialog'),
    loadFile: async (filePath, { remember = true } = {}) => {
      const meta = await invoke('load_file_meta', { filePath, remember });
      const buf = await invoke('take_blob', { token: meta.blobToken });
      return {
        path: meta.path,
        name: meta.name,
        kind: meta.kind,
        size: meta.size,
        mtime: meta.mtime,
        mime: meta.mime,
        data: new Uint8Array(buf),
      };
    },
    fetchImageUrl: async (url) => {
      const meta = await invoke('fetch_image_url', { url });
      const buf = await invoke('take_blob', { token: meta.blobToken });
      return {
        name: meta.name,
        mime: meta.mime,
        size: meta.size,
        data: new Uint8Array(buf),
      };
    },
    getPathForFile: () => null,
    savePdf: async (payload) => {
      const outBytes = await buildComposedPdf(payload);
      return saveBytesToDisk(outBytes, {
        targetPath: payload.targetPath || null,
        defaultName: payload.defaultName || '주석-문서.pdf',
        kind: 'pdf',
      });
    },
    saveImage: async ({ data, targetPath, format, defaultName }) => {
      return saveBytesToDisk(data, {
        targetPath: targetPath || null,
        defaultName: defaultName || (format === 'jpeg' ? '이미지.jpg' : '이미지.png'),
        kind: 'image',
        format: format || 'png',
      });
    },
    imageToPdf: async ({ pngBytes, width, height, defaultName }) => {
      const pdfDoc = await PDFDocument.create();
      const image = await pdfDoc.embedPng(pngBytes);
      const ratio = height && width ? height / width : image.height / image.width;
      let pageW = 595.28;
      let pageH = pageW * ratio;
      if (pageH > 841.89) {
        pageH = 841.89;
        pageW = pageH / ratio;
      }
      const page = pdfDoc.addPage([pageW, pageH]);
      page.drawImage(image, { x: 0, y: 0, width: pageW, height: pageH });
      const out = await pdfDoc.save({ useObjectStreams: true });
      return saveBytesToDisk(out, {
        targetPath: null,
        defaultName: defaultName || '이미지.pdf',
        kind: 'pdf',
      });
    },
    recents: () => invoke('list_recents'),
    setTitle: (title) => invoke('set_window_title', { title: title || 'TooSee' }),
    setDirty: (dirty) => invoke('set_window_dirty', { dirty: Boolean(dirty) }),
    showInFolder: (filePath) => invoke('show_in_folder', { filePath }),
    preparePageDrag: async () => ({ file: null }),
    startPageDrag: () => {},
    print: () => window.print(),
    printStart: async () => {
      const jobId = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      printJobs.set(jobId, []);
      return { jobId };
    },
    printAddPage: async (jobId, index, data) => {
      const job = printJobs.get(jobId);
      if (!job) return false;
      job[index] = data;
      return true;
    },
    printFinish: async (jobId) => {
      const job = printJobs.get(jobId) || [];
      printJobs.delete(jobId);
      return runPrintSheets(job);
    },
    closeForced: () => invoke('close_forced'),
    onMenu: (callback) => {
      listen('menu-action', (event) => {
        if (typeof event.payload === 'string') callback(event.payload);
      });
    },
    onOpenPath: (callback) => {
      listen('open-path', (event) => {
        if (typeof event.payload === 'string') callback(event.payload);
      });
    },
    onConfirmClose: (callback) => {
      listen('confirm-close', () => callback());
    },
    onDragEnter: (callback) => {
      listen('tauri://drag-enter', (event) => callback(event.payload));
    },
    onDragOver: (callback) => {
      listen('tauri://drag-over', (event) => callback(event.payload));
    },
    onDragLeave: (callback) => {
      listen('tauri://drag-leave', () => callback());
    },
    onDragDrop: (callback) => {
      listen('tauri://drag-drop', (event) => callback(event.payload));
    },
  };
})();
