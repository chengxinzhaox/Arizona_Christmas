import { memberUrl } from './api.ts';

const FULL_EDGE = 2560;
const THUMB_EDGE = 640;

/** Carries a message that can be shown to the member as is. */
export class PhotoError extends Error {}

const UNREADABLE = '这张照片打不开，换一张试试';
const FAILED = '这张照片处理失败了，请再试一次';

export interface PreparedPhoto {
  full: Blob;
  thumb: Blob;
  /** Object URL of the thumbnail, for showing the photo while it uploads. */
  preview: string;
}

function loadImage(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const image = new Image();
    image.decoding = 'async';
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new PhotoError(UNREADABLE));
    };
    image.src = url;
  });
}

/** HEIC/HEIF files carry one of these brands in their ISO-BMFF header. */
async function looksLikeHeic(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 32).arrayBuffer());
  const text = String.fromCharCode(...head);
  return text.slice(4, 8) === 'ftyp' && /heic|heix|heim|heis|hevc|hevx|mif1|msf1/.test(text.slice(8, 32));
}

async function decode(file: Blob): Promise<HTMLImageElement> {
  try {
    return await loadImage(file);
  } catch (error) {
    // Chrome and Firefox cannot read iPhone HEIC files; convert them here, loading the decoder only when needed.
    if (!(await looksLikeHeic(file))) throw error;
    try {
      const { heicTo } = await import('heic-to/csp');
      return await loadImage(await heicTo({ blob: file, type: 'image/jpeg', quality: 0.92 }));
    } catch {
      throw new PhotoError(UNREADABLE);
    }
  }
}

function fit(width: number, height: number, edge: number): [number, number] {
  const scale = Math.min(1, edge / Math.max(width, height));
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

function draw(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) throw new PhotoError(FAILED);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  context.drawImage(source, 0, 0, width, height);
  return canvas;
}

function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new PhotoError(FAILED))), 'image/jpeg', quality);
  });
}

/**
 * Turns whatever the phone hands over into a screen-sized JPEG plus a thumbnail.
 * Redrawing also bakes in the rotation and drops location and other embedded metadata.
 */
export async function preparePhoto(file: File): Promise<PreparedPhoto> {
  const image = await decode(file);
  const [width, height] = fit(image.naturalWidth, image.naturalHeight, FULL_EDGE);
  if (!image.naturalWidth || !image.naturalHeight) throw new PhotoError(UNREADABLE);
  const fullCanvas = draw(image, width, height);
  const full = await toJpeg(fullCanvas, 0.88);

  // Halve step by step: one big jump leaves thumbnails gritty.
  let step: HTMLCanvasElement = fullCanvas;
  while (Math.max(step.width, step.height) > THUMB_EDGE * 2) {
    step = draw(step, Math.round(step.width / 2), Math.round(step.height / 2));
  }
  const [thumbWidth, thumbHeight] = fit(step.width, step.height, THUMB_EDGE);
  const thumb = await toJpeg(draw(step, thumbWidth, thumbHeight), 0.8);

  // Release the big bitmaps promptly; phones have little memory to spare.
  fullCanvas.width = fullCanvas.height = 0;
  return { full, thumb, preview: URL.createObjectURL(thumb) };
}

export async function uploadPhoto(photo: PreparedPhoto): Promise<void> {
  const form = new FormData();
  form.append('image', photo.full, 'photo.jpg');
  form.append('thumb', photo.thumb, 'thumb.jpg');
  const response = await fetch(memberUrl('/api/photos'), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'X-Xmas': '1' },
    body: form,
  });
  if (!response.ok) {
    let message = '上传没有成功，请再试一次';
    try {
      message = ((await response.json()) as { error?: { message?: string } }).error?.message ?? message;
    } catch {
      // keep the generic message
    }
    throw new PhotoError(message);
  }
}
