/** Photo capture helpers. The phone camera gives 12 MP+ files; the server accepts ≤8 MB and the vision
 *  model doesn't need more than ~1600 px, so shrink on the device first. */

export const MAX_SIDE = 1600;

export interface Downscaled {
  blob: Blob;
  /** Object URL for a tiny preview; the caller revokes it. */
  previewUrl: string;
}

async function decode(file: Blob): Promise<{ source: CanvasImageSource; w: number; h: number; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bmp, w: bmp.width, h: bmp.height, close: () => bmp.close() };
    } catch {
      /* fall back to <img> below */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return { source: img, w: img.naturalWidth, h: img.naturalHeight, close: () => {} };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Scale so the longer side is ≤ MAX_SIDE and re-encode as JPEG. */
export async function downscaleImage(file: Blob): Promise<Downscaled> {
  const { source, w, h, close } = await decode(file);
  try {
    if (!w || !h) throw new Error("empty image");
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * k));
    const ch = Math.max(1, Math.round(h * k));
    const canvas = document.createElement("canvas");
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.fillStyle = "#fff"; // PNG/WebP transparency would turn black in JPEG
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(source, 0, 0, cw, ch);
    const blob = await new Promise<Blob>((res, rej) =>
      canvas.toBlob((b) => (b ? res(b) : rej(new Error("encode failed"))), "image/jpeg", 0.85),
    );
    return { blob, previewUrl: URL.createObjectURL(blob) };
  } finally {
    close();
  }
}
