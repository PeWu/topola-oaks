/**
 * Standalone chart export helpers (SVG, PNG, PDF, and printable HTML).
 */

import type { ExportFormat, ExportResult } from '@oaksjs/plugin';
import { escapeHtml } from '@oaksjs/plugin/helpers';
import { jsPDF } from 'jspdf';
import { tr } from './i18n.js';

/**
 * Clones the live SVG into a clean, self-contained SVG string: strips interactive expanders,
 * resets pan/zoom transforms, sets an explicit `viewBox`, and inlines `blob:` portraits as `data:` URIs.
 */
export async function serializeStandaloneSvg(
  svgEl: SVGSVGElement | null,
  chartSize: [number, number],
): Promise<string> {
  if (!svgEl) return '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  // Strip interactive +/- expanders from exported SVG/PNG/PDF/print output
  clone.querySelectorAll('g.expanders, g.expander').forEach((el) => el.remove());
  clone.style.transform = '';
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  const [w, h] = chartSize;
  clone.setAttribute('width', String(Math.max(100, Math.ceil(w))));
  clone.setAttribute('height', String(Math.max(100, Math.ceil(h))));
  clone.setAttribute(
    'viewBox',
    `0 0 ${Math.max(100, Math.ceil(w))} ${Math.max(100, Math.ceil(h))}`,
  );

  // Inline any blob: images as data: URIs so exported SVG/PNG/PDF are completely self-contained
  const imgs = Array.from(clone.querySelectorAll('image'));
  for (const img of imgs) {
    const href = img.getAttribute('href') || img.getAttribute('xlink:href');
    if (href && href.startsWith('blob:')) {
      try {
        const resp = await fetch(href);
        const blob = await resp.blob();
        const dataUrl = await new Promise<string>((res, rej) => {
          const reader = new FileReader();
          reader.onload = () => res(String(reader.result));
          reader.onerror = rej;
          reader.readAsDataURL(blob);
        });
        img.setAttribute('href', dataUrl);
        img.removeAttribute('xlink:href');
        img.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
      } catch {
        // keep original
      }
    }
  }
  return new XMLSerializer().serializeToString(clone);
}

/** Rasterizes the standalone SVG onto a white-backed canvas (capped uniformly at 4096px per side) for PNG/PDF export. */
export async function renderSvgToCanvas(
  svgEl: SVGSVGElement | null,
  chartSize: [number, number],
  scale = 2,
): Promise<HTMLCanvasElement> {
  const svgStr = await serializeStandaloneSvg(svgEl, chartSize);
  const [w, h] = chartSize;
  const width = Math.max(200, Math.ceil(w));
  const height = Math.max(150, Math.ceil(h));
  const effectiveScale = Math.min(scale, 4096 / width, 4096 / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * effectiveScale));
  canvas.height = Math.max(1, Math.round(height * effectiveScale));
  const g = canvas.getContext('2d')!;
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, canvas.width, canvas.height);

  const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);
  try {
    await new Promise<void>((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        g.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve();
      };
      img.onerror = reject;
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
  return canvas;
}

/** Exports the current chart SVG in the requested OAKS `ExportFormat`. */
export async function exportChart(
  format: ExportFormat,
  svgEl: SVGSVGElement | null,
  chartSize: [number, number],
  locale = 'en',
): Promise<ExportResult> {
  if (format === 'svg') {
    const svg = await serializeStandaloneSvg(svgEl, chartSize);
    return { mimeType: 'image/svg+xml', data: svg, filename: 'topola-tree.svg' };
  }
  if (format === 'png') {
    const canvas = await renderSvgToCanvas(svgEl, chartSize, 2);
    const blob = await new Promise<Blob>((res, rej) =>
      canvas.toBlob((b) => (b ? res(b) : rej(new Error('PNG export failed'))), 'image/png'),
    );
    return { mimeType: 'image/png', data: await blob.arrayBuffer(), filename: 'topola-tree.png' };
  }
  if (format === 'pdf') {
    const canvas = await renderSvgToCanvas(svgEl, chartSize, 2);
    const imgData = canvas.toDataURL('image/png');
    const orientation = canvas.width >= canvas.height ? 'l' : 'p';
    const pdf = new jsPDF({
      orientation,
      unit: 'px',
      format: [canvas.width, canvas.height],
    });
    pdf.addImage(imgData, 'PNG', 0, 0, canvas.width, canvas.height);
    return {
      mimeType: 'application/pdf',
      data: pdf.output('arraybuffer'),
      filename: 'topola-tree.pdf',
    };
  }
  // `print-html`: wrap standalone SVG in a minimal printable document
  const svg = await serializeStandaloneSvg(svgEl, chartSize);
  const lang = locale.startsWith('pl') ? 'pl' : 'en';
  const title = escapeHtml(tr(locale).printTitle);
  return {
    mimeType: 'text/html',
    data: `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title><style>@page{margin:10mm;}body{margin:0;display:flex;justify-content:center;align-items:flex-start;background:#fff;}svg{max-width:100%;height:auto;}</style></head><body>${svg}</body></html>`,
    filename: 'topola-tree.html',
  };
}
