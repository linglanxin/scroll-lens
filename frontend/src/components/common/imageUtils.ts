import type { ChatImageAttachment } from "../../types/api";

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

export async function readImageFilesAsAttachments(
  files: FileList | File[],
  maxCount = 3
): Promise<ChatImageAttachment[]> {
  const imageFiles = Array.from(files)
    .filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(f.name))
    .slice(0, maxCount);

  const out: ChatImageAttachment[] = [];
  for (const file of imageFiles) {
    try {
      const dataUrl = await fileToDataUrl(file);
      const commaIdx = dataUrl.indexOf(",");
      if (commaIdx < 0) continue;
      const header = dataUrl.slice(0, commaIdx).toLowerCase();
      const b64 = dataUrl.slice(commaIdx + 1).trim();
      if (!b64) continue;

      let mime: ChatImageAttachment["mime_type"] = "image/jpeg";
      if (header.includes("image/png")) mime = "image/png";
      else if (header.includes("image/webp")) mime = "image/webp";

      out.push({
        id: `img-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        data_base64: b64,
        mime_type: mime,
        previewUrl: `data:${mime};base64,${b64}`,
        name: file.name || "截图",
      });
    } catch {
      // ignore individual unreadable image
    }
  }
  return out;
}
