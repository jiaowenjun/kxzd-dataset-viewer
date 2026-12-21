// 渲染图内容框外的版框粗线、书脑里的线框和鱼尾：与原图同一比例。竖线在哪一侧由页码定（书脑在另一侧）。
import type { PagePaperFrame } from "./PagePaper";

/** 边栏粗线在原始扫描图上的量值，换成页宽的比例：2026-12-01 抽 28 页（宽 1904 的原图），
 *  线宽中位数 17px、粗线内侧到正文块中位数 20px（上、下各 17–18，竖线 22–24）。按页宽给，
 *  纸面显示多宽就按多宽算，不依赖原图尺寸先到手 */
const LINE = 17 / 1904;
const GAP = 20 / 1904;
/** 线宽下限（显示像素）：面板窄时也粗过内容框的 1px 边线 */
const MIN_LINE = 2;
/** 按比例算出来之后的显示像素修正（用户定）：线比原图再粗 1px、留白比原图再窄 1px */
const LINE_FIX = 1;
const GAP_FIX = -1;

/** 书脑（鱼尾栏）在同批原图上的量值（2026-12-01，@540/541/350/361/798 奇偶各半，原图像素）：
 *  鱼尾上横线在栏高 21% 处（0.208–0.214）；上横线到黑鱼尾顶 11；
 *  黑鱼尾贴细竖线一侧高 65（62–66）、贴页面边缘一侧高 35（33–37）；斜线在斜底边下 12（10–15） */
const FISHTAIL_AT = 0.21;
const FISHTAIL_LEAD = 11 / 1904;
const FISHTAIL_TALL = 65 / 1904;
const FISHTAIL_SHORT = 35 / 1904;
const FISHTAIL_TAIL = 12 / 1904;
/** 书名：竖排在书脑上半格、细顶线下面，每字约一个小列宽；字心正对页面边缘（折叠线），只露出朝内容框的半边 */
const REGISTER_TITLE = "康熙字典";
/** 下半格占栏高的多少：原书页码线在细顶线到细底线之间 78.7% 处（@470/540/760/1000/1532 量的，78.6–78.8%），
 *  鱼尾斜线底约在 25% 处 */
const REGISTER_LOWER = 0.537;
// 奇数页的鱼尾在右，偶数页在左。栏宽固定为一小列。
export function thickFrame(page: number, width: number, column: number): PagePaperFrame | undefined {
  if (!(column > 0)) return undefined;
  return {
    thickness: Math.max(MIN_LINE, LINE * width + LINE_FIX),
    gap: Math.max(0, GAP * width + GAP_FIX),
    side: page % 2 ? "left" : "right",
    register: {
      width: column,
      title: REGISTER_TITLE,
      at: FISHTAIL_AT,
      lead: FISHTAIL_LEAD * width,
      tall: FISHTAIL_TALL * width,
      short: FISHTAIL_SHORT * width,
      tail: FISHTAIL_TAIL * width,
      lowerHeight: REGISTER_LOWER,
    },
  };
}
