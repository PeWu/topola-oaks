// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportChart, renderSvgToCanvas, serializeStandaloneSvg } from './export.js';
import * as i18n from './i18n.js';

describe('export helpers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('strips expanders and inlines blob: images without calling fetch()', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.style.transform = 'translate(10px, 20px) scale(1.5)';

    const expander = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    expander.setAttribute('class', 'expander');
    svg.appendChild(expander);

    const img = document.createElementNS('http://www.w3.org/2000/svg', 'image');
    img.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', 'blob:portrait-1');
    svg.appendChild(img);

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      'data:image/png;base64,iVBORw0KGgo=',
    );

    class MockBlobImage {
      naturalWidth = 16;
      naturalHeight = 16;
      onload: (() => void) | null = null;
      onerror: ((err: unknown) => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockBlobImage);

    const serialized = await serializeStandaloneSvg(svg, [600, 400]);

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(serialized).not.toContain('class="expander"');
    expect(serialized).toContain('viewBox="0 0 600 400"');
    expect(serialized).toContain('href="data:image/png;base64,iVBORw0KGgo="');
    expect(serialized).not.toContain('blob:portrait-1');
  });

  it('clamps canvas dimensions uniformly at 4096px preserving aspect ratio', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');

    const fillRect = vi.fn();
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      fillRect,
      drawImage,
    } as unknown as CanvasRenderingContext2D);

    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:svg-export'),
      revokeObjectURL: vi.fn(),
    });

    class MockImage {
      onload: (() => void) | null = null;
      onerror: ((err: unknown) => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);

    // Wide chart: 4000 x 1000 at scale 2 -> effectiveScale = min(2, 4096/4000, 4096/1000) = 1.024
    // Expected: 4096 x 1024 (aspect ratio 4:1 preserved, NOT 4096 x 2000)
    const wideCanvas = await renderSvgToCanvas(svg, [4000, 1000], 2);
    expect(wideCanvas.width).toBe(4096);
    expect(wideCanvas.height).toBe(1024);

    // Tall chart: 1000 x 4000 at scale 2 -> 1024 x 4096
    const tallCanvas = await renderSvgToCanvas(svg, [1000, 4000], 2);
    expect(tallCanvas.width).toBe(1024);
    expect(tallCanvas.height).toBe(4096);

    // Normal chart: 800 x 600 at scale 2 -> 1600 x 1200
    const normalCanvas = await renderSvgToCanvas(svg, [800, 600], 2);
    expect(normalCanvas.width).toBe(1600);
    expect(normalCanvas.height).toBe(1200);
  });

  it('respects options.scale for PNG export', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const fillRect = vi.fn();
    const drawImage = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillStyle: '',
      fillRect,
      drawImage,
    } as unknown as CanvasRenderingContext2D);
    let capturedWidth = 0;
    let capturedHeight = 0;
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
      this: HTMLCanvasElement,
      cb,
    ) {
      capturedWidth = this.width;
      capturedHeight = this.height;
      cb({
        arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
      } as unknown as Blob);
    });
    vi.stubGlobal('URL', {
      ...URL,
      createObjectURL: vi.fn(() => 'blob:svg-export'),
      revokeObjectURL: vi.fn(),
    });
    class MockImage {
      onload: (() => void) | null = null;
      onerror: ((err: unknown) => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => this.onload?.());
      }
    }
    vi.stubGlobal('Image', MockImage);

    const res = await exportChart('png', svg, [400, 300], 'en', { scale: 3 });
    expect(res.mimeType).toBe('image/png');
    expect(res.filename).toBe('topola-tree.png');
    expect(capturedWidth).toBe(1200);
    expect(capturedHeight).toBe(900);
  });

  it('escapes HTML in print-html title and wraps standalone SVG', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const result = await exportChart('print-html', svg, [500, 300], 'pl-PL');
    expect(result.mimeType).toBe('text/html');
    expect(result.filename).toBe('topola-tree.html');
    expect(typeof result.data).toBe('string');
    const html = result.data as string;
    expect(html).toContain('<html lang="pl">');
    expect(html).toContain('<title>Drzewo rodzinne Topola</title>');
    expect(html).toContain('viewBox="0 0 500 300"');

    vi.spyOn(i18n, 'tr').mockReturnValue({
      ...i18n.I18N.en,
      printTitle: 'Tree <script>&"test"</script>',
    } as unknown as i18n.Strings);
    const escapedResult = await exportChart('print-html', svg, [500, 300], 'en');
    expect(escapedResult.data).toContain(
      '<title>Tree &lt;script&gt;&amp;&quot;test&quot;&lt;/script&gt;</title>',
    );
    expect(escapedResult.data).not.toContain('<script>');
  });

  it('exports standalone SVG directly for svg format', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const result = await exportChart('svg', svg, [320, 240], 'en');
    expect(result.mimeType).toBe('image/svg+xml');
    expect(result.filename).toBe('topola-tree.svg');
    expect(result.data).toContain('viewBox="0 0 320 240"');
  });

  it('rejects unsupported export formats', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    await expect(
      exportChart('webp' as unknown as Parameters<typeof exportChart>[0], svg, [320, 240], 'en'),
    ).rejects.toThrow('Unsupported export format: webp');
  });

  it('rejects invalid scale values and throws when 2D context is unavailable', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    for (const badScale of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(renderSvgToCanvas(svg, [300, 200], badScale)).rejects.toThrow(
        'Export scale must be a positive finite number',
      );
      await expect(exportChart('png', svg, [300, 200], 'en', { scale: badScale })).rejects.toThrow(
        'Export scale must be a positive finite number',
      );
      await expect(exportChart('pdf', svg, [300, 200], 'en', { scale: badScale })).rejects.toThrow(
        'Export scale must be a positive finite number',
      );
    }

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(renderSvgToCanvas(svg, [300, 200], 2)).rejects.toThrow(
      'Canvas 2D context unavailable',
    );
  });

  it('clears transition style, strips selection classes, and handles uppercase Polish locale', async () => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.style.transition = 'transform 300ms ease';
    const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
    g.setAttribute('class', 'person-region oaks-selected');
    svg.appendChild(g);

    const serialized = await serializeStandaloneSvg(svg, [400, 300]);
    expect(serialized).not.toContain('300ms');
    expect(serialized).not.toContain('oaks-selected');

    const htmlRes = await exportChart('print-html', svg, [400, 300], 'PL-PL');
    expect(htmlRes.data).toContain('<html lang="pl">');
    expect(htmlRes.data).toContain('<title>Drzewo rodzinne Topola</title>');

    const deRes = await exportChart('print-html', svg, [400, 300], 'de_DE.UTF-8');
    expect(deRes.data).toContain('<html lang="de">');
    expect(deRes.data).toContain('<title>Topola-Stammbaumdiagramm</title>');

    const fallbackRes = await exportChart('print-html', svg, [400, 300], 'ja-JP');
    expect(fallbackRes.data).toContain('<html lang="en">');
    expect(fallbackRes.data).toContain('<title>Topola Tree Chart</title>');
  });
});
