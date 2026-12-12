import { invoke } from "@tauri-apps/api/core";
import { isTauri } from "../services/api";
import { isMobile } from "./platform";

/**
 * Shares a generated `.kpin` file natively on iOS/Android (`koona-mobile` plugin), falling back
 * to Web Share files or an instant browser download on desktop/web previews.
 */
export async function shareListFile(
  fileName: string,
  content: string,
  title: string,
): Promise<"shared" | "downloaded" | "cancelled"> {
  if (isTauri() && isMobile) {
    await invoke("plugin:koona-mobile|share", {
      title,
      fileName,
      fileContent: content,
    });
    return "shared";
  }
  if (typeof File === "function" && typeof navigator !== "undefined" && typeof navigator.share === "function") {
    const file = new File([content], fileName, { type: "application/vnd.koona.list+json" });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ title, files: [file] });
        return "shared";
      } catch (err) {
        if ((err as { name?: unknown } | null)?.name === "AbortError") return "cancelled";
      }
    }
  }
  const blob = new Blob([content], { type: "application/vnd.koona.list+json;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = href;
    link.download = fileName;
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(href), 1000);
  }
  return "downloaded";
}

/**
 * Shares a published `.kpin` list URL via the OS share sheet on iOS/Android, or copies it to the
 * clipboard elsewhere.
 */
export async function shareListLink(url: string, title: string): Promise<"shared" | "copied" | "cancelled"> {
  if (isTauri() && isMobile) {
    await invoke("plugin:koona-mobile|share", { title, url });
    return "shared";
  }
  if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
    try {
      await navigator.share({ title, url });
      return "shared";
    } catch (err) {
      if ((err as { name?: unknown } | null)?.name === "AbortError") return "cancelled";
    }
  }
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(url);
    return "copied";
  }
  throw new Error("Clipboard unavailable");
}
