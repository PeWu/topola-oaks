/**
 * Standalone chart export helpers (SVG, PNG, PDF, and printable HTML).
 */

import type { ExportFormat, ExportOptions, ExportResult } from '@oaksjs/plugin';
import { escapeHtml, inlineSvgBlobImages } from '@oaksjs/plugin/helpers';
import { jsPDF } from 'jspdf';
import { tr } from './i18n.js';

const MIN_EXPORT_DIM = 100;

function normalizeExportScale(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 2;
}

/**
 * Clones the live SVG into a clean, self-contained SVG string: strips interactive expanders,
 * resets pan/zoom transforms, sets an explicit `viewBox`, and inlines `blob:` portraits as `data:` URIs.
 */
export async function serializeStandaloneSvg(
  svgEl: SVGSVGElement | null,
  chartSize: [number, number],
): Promise<string> {
  if (!svgEl) return '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  const clone = await inlineSvgBlobImages(svgEl);
  // Strip interactive +/- expanders from exported SVG/PNG/PDF/print output
  clone.querySelectorAll('g.expanders, g.expander').forEach((el) => el.remove());
  clone.style.transform = '';
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
  const [w, h] = chartSize;
  const width = Math.max(MIN_EXPORT_DIM, Math.ceil(w));
  const height = Math.max(MIN_EXPORT_DIM, Math.ceil(h));
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
  return new XMLSerializer().serializeToString(clone);
}

/** Rasterizes the standalone SVG onto a white-backed canvas (capped uniformly at 4096px per side) for PNG/PDF export. */
export async function renderSvgToCanvas(
  svgEl: SVGSVGElement | null,
  chartSize: [number, number],
  scale = 2,
): Promise<HTMLCanvasElement> {
  const safeScale = normalizeExportScale(scale);
  const svgStr = await serializeStandaloneSvg(svgEl, chartSize);
  const [w, h] = chartSize;
  const width = Math.max(MIN_EXPORT_DIM, Math.ceil(w));
  const height = Math.max(MIN_EXPORT_DIM, Math.ceil(h));
  const effectiveScale = Math.min(safeScale, 4096 / width, 4096 / height);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * effectiveScale));
  canvas.height = Math.max(1, Math.round(height * effectiveScale));
  const g = canvas.getContext('2d');
  if (!g) {
    throw new Error('Canvas 2D context unavailable for chart export');
  }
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
  options?: ExportOptions,
): Promise<ExportResult> {
  if (format === 'svg') {
    const svg = await serializeStandaloneSvg(svgEl, chartSize);
    return { mimeType: 'image/svg+xml', data: svg, filename: 'topola-tree.svg' };
  }
  if (format === 'png') {
    const scale = normalizeExportScale(options?.scale);
    const canvas = await renderSvgToCanvas(svgEl, chartSize, scale);
    const blob = await new Promise<Blob>((res, rej) =>
      canvas.toBlob((b) => (b ? res(b) : rej(new Error('PNG export failed'))), 'image/png'),
    );
    return { mimeType: 'image/png', data: await blob.arrayBuffer(), filename: 'topola-tree.png' };
  }
  if (format === 'pdf') {
    const scale = normalizeExportScale(options?.scale);
    const canvas = await renderSvgToCanvas(svgEl, chartSize, scale);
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
  if (format === 'print-html') {
    const svg = await serializeStandaloneSvg(svgEl, chartSize);
    const lang = locale.startsWith('pl') ? 'pl' : 'en';
    const title = escapeHtml(tr(locale).printTitle);
    return {
      mimeType: 'text/html',
      data: `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title><style>@page{margin:10mm;}body{margin:0;display:flex;justify-content:center;align-items:flex-start;background:#fff;}svg{max-width:100%;height:auto;}</style></head><body>${svg}</body></html>`,
      filename: 'topola-tree.html',
    };
  }
  throw new Error(`Unsupported export format: ${String(format)}`);
}
