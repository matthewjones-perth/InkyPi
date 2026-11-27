import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp, { type Sharp } from 'sharp';
import type { DeviceStore } from './models.ts';
import { addLog } from './models.ts';

export function escapeXml(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export async function svgToPng(svg: string, width: number, height: number): Promise<Buffer> {
  return sharp(Buffer.from(svg))
    .resize(width, height, { fit: 'fill' })
    .png()
    .toBuffer();
}

export async function generateStartupImage(dimensions: [number, number]): Promise<Buffer> {
  const [width, height] = dimensions;
  const hostname = os.hostname() || 'inkypi';
  const titleSize = Math.round(width * 0.145);
  const subSize = Math.round(width * 0.032);
  const yText = Math.round((height * 3) / 4);
  const ipY = Math.round(yText + subSize * 1.5);

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
    <rect width="100%" height="100%" fill="#ffffff"/>
    <text x="${width / 2}" y="${height / 2}" text-anchor="middle" dominant-baseline="central"
      font-family="sans-serif" font-size="${titleSize}" font-weight="600" fill="#111111" letter-spacing="2">inkypi</text>
    <text x="${width / 2}" y="${yText}" text-anchor="middle" dominant-baseline="central"
      font-family="sans-serif" font-size="${subSize}" fill="#222222">To get started, select a plugin below</text>
    <text x="${width / 2}" y="${ipY}" text-anchor="middle" dominant-baseline="central"
      font-family="sans-serif" font-size="${subSize}" fill="#555555">${escapeXml(hostname)} · ${width}×${height} E-Ink Preview</text>
  </svg>`;

  return svgToPng(svg, width, height);
}

function applyDeviceColorFilters(
  pipeline: Sharp,
  store: DeviceStore
): Sharp {
  const cfg = store.getConfig();

  if (cfg.inverted_image === 'on' || cfg.inverted_image === true || cfg.inverted_image === 'true') {
    pipeline = pipeline.negate({ alpha: false });
  }

  const imgSettings = cfg.image_settings;
  if (imgSettings) {
    const brightness = Number(imgSettings.brightness ?? 1.0);
    const saturation = Number(imgSettings.saturation ?? 1.0);
    if (brightness !== 1.0 || saturation !== 1.0) {
      pipeline = pipeline.modulate({
        brightness: Math.max(0.1, Math.min(2.5, brightness)),
        saturation: Math.max(0, Math.min(2.5, saturation)),
      });
    }
    const contrast = Number(imgSettings.contrast ?? 1.0);
    if (contrast !== 1.0 && contrast > 0) {
      pipeline = pipeline.linear(contrast, -(128 * contrast) + 128);
    }
    const sharpness = Number(imgSettings.sharpness ?? 1.0);
    if (sharpness > 1.0) {
      pipeline = pipeline.sharpen();
    }
  }

  return pipeline;
}

export async function applyDeviceImageSettings(
  inputBuffer: Buffer,
  store: DeviceStore,
  pluginImageSettings: string[] = []
): Promise<Buffer> {
  const [targetW, targetH] = store.getResolution();

  const resized = sharp(inputBuffer).resize(targetW, targetH, {
    fit: pluginImageSettings.includes('keep-width') ? 'inside' : 'cover',
    background: { r: 255, g: 255, b: 255, alpha: 1 },
  });

  return applyDeviceColorFilters(resized, store).png().toBuffer();
}

export async function applyDevicePatchSettings(
  patchBuffer: Buffer,
  width: number,
  height: number,
  store: DeviceStore
): Promise<Buffer> {
  const resized = sharp(patchBuffer).resize(width, height, { fit: 'fill' });
  return applyDeviceColorFilters(resized, store).png().toBuffer();
}

export function writeCurrentDisplayImage(
  store: DeviceStore,
  processedBuffer: Buffer,
  label = 'full'
): string {
  fs.mkdirSync(path.dirname(store.currentImageFile), { recursive: true });
  fs.writeFileSync(store.currentImageFile, processedBuffer);
  const hash = crypto.createHash('sha256').update(processedBuffer).digest('hex');
  addLog(
    'INFO',
    `Updated current display image [${label}] (${processedBuffer.length} bytes, sha256=${hash.slice(0, 12)})`
  );
  return hash;
}

export async function displayImageBuffer(
  store: DeviceStore,
  rawBuffer: Buffer,
  pluginImageSettings: string[] = []
): Promise<string> {
  const processed = await applyDeviceImageSettings(rawBuffer, store, pluginImageSettings);
  return writeCurrentDisplayImage(store, processed, 'full');
}

export async function compositePartialRegion(
  baseProcessedBuffer: Buffer,
  patchRawBuffer: Buffer,
  region: { x: number; y: number; width: number; height: number },
  store: DeviceStore
): Promise<Buffer> {
  const processedPatch = await applyDevicePatchSettings(
    patchRawBuffer,
    region.width,
    region.height,
    store
  );
  return sharp(baseProcessedBuffer)
    .composite([{ input: processedPatch, left: region.x, top: region.y }])
    .png()
    .toBuffer();
}

export function savePluginInstanceImageBuffer(
  store: DeviceStore,
  filename: string,
  buffer: Buffer
): void {
  fs.mkdirSync(store.pluginImageDir, { recursive: true });
  fs.writeFileSync(path.join(store.pluginImageDir, filename), buffer);
}
