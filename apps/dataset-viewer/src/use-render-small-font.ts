import { useEffect, useState } from "react";
import { traceFonts } from "./font-files";
export type RenderSmallFont = "songti" | "wuyingdian";

let traceLoad: Promise<void> | undefined;
let failedLoads = 0;

function loadTraceFonts() {
  if (!traceLoad) {
    // 重新尝试时跳过本页已经缓存的失败响应（例如工作卷未挂载时返回的 HTML）。
    const retry = failedLoads ? `?retry=${Date.now()}` : "";
    traceLoad = Promise.all(traceFonts.map(async ([family, file]) => {
      const url = `${import.meta.env.BASE_URL}fonts/${file}${retry}`;
      return new FontFace(family, `url("${url}") format("truetype")`).load();
    })).then((faces) => {
      for (const face of faces) document.fonts.add(face);
    }).catch((error: unknown) => {
      failedLoads++;
      traceLoad = undefined;
      throw error;
    });
  }
  return traceLoad;
}

/** 排版模式固定武英殿体；纯文本面板用刻本栈（GujiLarge 优先），不涉及武英殿。无逐页字体 CSS 时按需加载武英殿体 TTF。 */
export function useRenderSmallFont(cssFonts: boolean | undefined, wuyingdian: boolean) {
  const [traceStatus, setTraceStatus] = useState<"pending" | "ready" | "error">("pending");

  useEffect(() => {
    if (cssFonts !== false || !wuyingdian || traceStatus !== "pending") return;
    let current = true;
    loadTraceFonts().then(() => {
      if (current) setTraceStatus("ready");
    }, () => {
      if (current) setTraceStatus("error");
    });
    return () => { current = false; };
  }, [wuyingdian, traceStatus, cssFonts]);

  const applied: RenderSmallFont = wuyingdian && (cssFonts || traceStatus === "ready") ? "wuyingdian" : "songti";
  return { applied };
}
