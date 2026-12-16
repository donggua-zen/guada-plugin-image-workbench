const MAX_EDGE = 1920;
const TARGET_BYTES = 384 * 1024;
const LADDER: ReadonlyArray<readonly [number, number]> = [
  [1920, 85],
  [1920, 70],
  [1280, 70],
  [960, 60],
  [720, 50],
  [480, 40],
  [240, 40],
  [128, 40],
];

type Drawable = ImageBitmap | HTMLImageElement;

function base64Bytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) return 0;
  return Math.ceil(((dataUrl.length - comma - 1) * 3) / 4);
}

async function loadDrawable(url: string): Promise<Drawable> {
  const response = await fetch(url, { credentials: "same-origin" });
  if (!response.ok) throw new Error(`读取参考图失败（HTTP ${response.status}）`);
  const blob = await response.blob();
  if (typeof createImageBitmap === "function") {
    return await createImageBitmap(blob, { imageOrientation: "from-image" });
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    return await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("参考图解码失败"));
      image.src = objectUrl;
    });
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** 按宿主会话图片规则缩放：最长边 1920、目标 384KB、JPEG 质量阶梯。 */
export async function scalePromptImage(url: string): Promise<string | null> {
  let drawable: Drawable | null = null;
  try {
    drawable = await loadDrawable(url);
    const srcWidth = drawable.width;
    const srcHeight = drawable.height;
    const srcMax = Math.max(srcWidth, srcHeight);
    if (!srcWidth || !srcHeight) return null;

    const cap = Math.max(1, Math.min(MAX_EDGE, srcMax));
    const steps: Array<readonly [number, number]> = [];
    const seen = new Set<string>();
    for (const [edge, quality] of LADDER) {
      const stepEdge = Math.max(1, Math.min(edge, cap));
      const key = `${stepEdge}:${quality}`;
      if (seen.has(key)) continue;
      seen.add(key);
      steps.push([stepEdge, quality]);
    }

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return null;

    let last = "";
    for (const [edge, quality] of steps) {
      const scale = Math.min(1, edge / srcMax);
      const width = Math.max(1, Math.round(srcWidth * scale));
      const height = Math.max(1, Math.round(srcHeight * scale));
      canvas.width = width;
      canvas.height = height;
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, width, height);
      context.drawImage(drawable, 0, 0, width, height);
      const dataUrl = canvas.toDataURL("image/jpeg", quality / 100);
      last = dataUrl;
      if (base64Bytes(dataUrl) <= TARGET_BYTES) return dataUrl;
    }
    return last || null;
  } catch {
    return null;
  } finally {
    if (drawable && "close" in drawable) drawable.close();
  }
}

export async function preparePromptImages(urls: string[]): Promise<string[]> {
  const selected = urls.filter(Boolean).slice(0, 8);
  const images: string[] = [];
  for (const url of selected) {
    const dataUrl = await scalePromptImage(url);
    if (dataUrl) images.push(dataUrl);
  }
  return images;
}
