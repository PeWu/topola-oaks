/**
 * Standalone chart export helpers (SVG, PNG, PDF, and printable HTML).
 */

import type { ExportFormat, ExportOptions, ExportResult } from '@oaksjs/plugin';
import { escapeHtml, inlineSvgBlobImages } from '@oaksjs/plugin/helpers';
import { jsPDF } from 'jspdf';
import { toStandaloneSvg } from 'topola/core';
import { tr } from './i18n.js';

const MIN_EXPORT_DIM = 100;
const MAX_CANVAS_SIDE = 4096;

/** Validates that an export scale factor is a positive finite number. */
function assertValidScale(scale: number): void {
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error('Export scale must be a positive finite number');
  }
}

/**
 * Clones the live SVG into a clean, self-contained SVG string: strips interactive expanders
 * and selection classes, resets pan/zoom transforms and transitions, sets an explicit `viewBox`,
 * and inlines `blob:` portraits as `data:` URIs.
 */
export async function serializeStandaloneSvg(
  svgEl: SVGSVGElement | null,
  chartSize: [number, number],
): Promise<string> {
  if (!svgEl) return '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
  const inlined = await inlineSvgBlobImages(svgEl);
  const [w, h] = chartSize;
  const width = Math.max(MIN_EXPORT_DIM, Math.ceil(w));
  const height = Math.max(MIN_EXPORT_DIM, Math.ceil(h));
  const clone = toStandaloneSvg(inlined, {
    stripExpanders: true,
    stripSelection: true,
    width,
    height,
  });
  return new XMLSerializer().serializeToString(clone);
}

/** Rasterizes the standalone SVG onto a white-backed canvas (capped uniformly at 4096px per side) for PNG/PDF export. */
export async function renderSvgToCanvas(
  svgEl: SVGSVGElement | null,
  chartSize: [number, number],
  scale = 2,
): Promise<HTMLCanvasElement> {
  assertValidScale(scale);
  const svgStr = await serializeStandaloneSvg(svgEl, chartSize);
  const [w, h] = chartSize;
  const width = Math.max(MIN_EXPORT_DIM, Math.ceil(w));
  const height = Math.max(MIN_EXPORT_DIM, Math.ceil(h));
  const effectiveScale = Math.min(scale, MAX_CANVAS_SIDE / width, MAX_CANVAS_SIDE / height);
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
      img.onerror = () => reject(new Error('Failed to load serialized SVG into Image'));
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
  const scale = options?.scale ?? 2;
  if (format === 'svg') {
    const svg = await serializeStandaloneSvg(svgEl, chartSize);
    return { mimeType: 'image/svg+xml', data: svg, filename: 'topola-tree.svg' };
  }
  if (format === 'png') {
    assertValidScale(scale);
    const canvas = await renderSvgToCanvas(svgEl, chartSize, scale);
    const blob = await new Promise<Blob>((res, rej) =>
      canvas.toBlob((b) => (b ? res(b) : rej(new Error('PNG export failed'))), 'image/png'),
    );
    return { mimeType: 'image/png', data: await blob.arrayBuffer(), filename: 'topola-tree.png' };
  }
  if (format === 'pdf') {
    assertValidScale(scale);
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
    const lang = locale.toLowerCase().startsWith('pl') ? 'pl' : 'en';
    const title = escapeHtml(tr(locale).printTitle);
    return {
      mimeType: 'text/html',
      data: `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title><style>@page{margin:10mm;}body{margin:0;display:flex;justify-content:center;align-items:flex-start;background:#fff;}svg{max-width:100%;height:auto;}</style></head><body>${svg}</body></html>`,
      filename: 'topola-tree.html',
    };
  }
  throw new Error(`Unsupported export format: ${String(format)}`);
}
