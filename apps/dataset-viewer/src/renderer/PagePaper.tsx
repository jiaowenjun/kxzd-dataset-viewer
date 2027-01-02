import type { CSSProperties, ReactNode } from "react";
import { EMPTY_STROKES_PLACEHOLDER, type RegisterLine as RegisterText } from "./register-line";
import { registerLayout, type RegisterRowLayout } from "./register-layout";
import "./page-paper.css";

/** 书脑（鱼尾栏）：页面边缘到内容框之间的那一条，与内容框之间不留空、共用内容框的竖边线。
 *  上、下两条细横线把栏框出来，栏里靠上写书名、中部画鱼尾（上横线、黑鱼尾、斜线）、鱼尾以下是下半格
 *  （卷名、部首、余画、页码，原书只在偶数页印）。尺寸都是显示像素 */
export interface PageRegister {
  /** 栏宽（固定为一个小列列宽）。书脑那一侧的纸边比它窄时，伸出页面边缘的部分裁掉（原图的书脑也是被
   *  页面边缘切掉的），鱼尾仍按整个栏宽画 */
  width: number;
  /** 书名：竖排、每字一格，字心正对页面边缘，朝内容框的半边露出、另半边在页面之外被裁掉 */
  title: string;
  /** 鱼尾上横线在栏高的哪一处（0 是顶、1 是底） */
  at: number;
  /** 上横线到黑鱼尾顶边 */
  lead: number;
  /** 黑鱼尾贴细竖线一侧的高、贴页面边缘一侧的高（底边是斜的） */
  tall: number;
  short: number;
  /** 斜线在黑鱼尾斜底边下方多远（与斜底边平行） */
  tail: number;
  /** 下半格占栏高的多少（从鱼尾斜线之下到页码线）。原书页码线在细顶线到细底线之间 78.7% 处，鱼尾斜线
   *  底约在 25% 处，所以是 0.537 */
  lowerHeight: number;
  /** 下半格的文字；缺省只画页码线、格内留白（奇数页原书就不印文字） */
  lower?: RegisterText;
}

/** 版框粗线：原图边栏的外框（四周双线里粗的那一道），三条边——上、下两条横线通到页面边缘，
 *  竖线在书脑对侧；书脑（鱼尾栏）那一侧就是页面边缘，不画粗线。尺寸都是显示像素 */
export interface PagePaperFrame {
  /** 线宽 */
  thickness: number;
  /** 粗线内侧到内容框的留白（原图里这一道是内细线） */
  gap: number;
  /** 竖线在哪一侧（书脑在另一侧） */
  side: "left" | "right";
  register: PageRegister;
}

export interface PagePaperLayout {
  width: number;
  minHeight: number;
  padding: { top: number; left: number; right: number };
  unit: number;
  unitV: number;
  registerUnit: number;
  frame: PagePaperFrame;
}

export function PagePaper({ layout, children }: { layout: PagePaperLayout; children: ReactNode }) {
  const { frame } = layout;
  const { register } = frame;
  const lower = registerLayout(register, layout.registerUnit);
  return (
    <div
      data-paper
      className="page-paper"
      style={{
        width: layout.width,
        minHeight: layout.minHeight,
        paddingTop: layout.padding.top,
        paddingLeft: layout.padding.left,
        paddingRight: layout.padding.right,
        "--guji-frame-line": `${frame.thickness}px`,
        "--guji-frame-gap": `${frame.gap}px`,
        "--guji-frame-edge": `${register.width}px`,
        "--guji-register-width": `${register.width}px`,
        "--guji-unit": `${layout.unit}px`,
        "--guji-unit-v": `${layout.unitV}px`,
      } as CSSProperties}
    >
      <div className="page-body">
        {children}
        <div className="page-register" data-register-side={frame.side === "right" ? "left" : "right"} aria-hidden="true">
          {/* 鱼尾：坐标用显示像素当单位（元素与 viewBox 同大），锚在贴内容框的一侧、按整个栏宽画。
              黑鱼尾贴细竖线一侧高（tall）、贴页面边缘一侧矮（short），斜线与斜底边平行；
              画的是书脑在左的样子，书脑在右时整幅左右翻转（css） */}
          <svg
            className="page-fishtail"
            viewBox={`0 0 ${register.width} ${register.lead + register.tall + register.tail + 1}`}
            width={register.width}
            height={register.lead + register.tall + register.tail + 1}
            style={{ top: `${register.at * 100}%` }}
            focusable="false"
          >
            <line x1={0} y1={0.5} x2={register.width} y2={0.5} />
            <polygon points={`0,${register.lead} ${register.width},${register.lead} ${register.width},${register.lead + register.tall} 0,${register.lead + register.short}`} />
            <line x1={0} y1={register.lead + register.short + register.tail + 0.5} x2={register.width} y2={register.lead + register.tall + register.tail + 0.5} />
          </svg>
          {/* 书名：每字一格、从细顶线下面排起。字格有整个列宽，一半在页面边缘之外，由栏裁掉 */}
          <div className="page-register-title">
            {[...register.title].map((ch, i) => <span key={i}>{ch}</span>)}
          </div>
          {register.lower && (
            <div className="page-register-lower" data-mulu={register.lower.radical === null ? "" : undefined}
              style={{ top: lower.top, height: lower.height }}>
              {lower.rows.map(row => <RegisterLine key={row.kind} {...row} groupGap={lower.groupGap} />)}
            </div>
          )}
          <div className="page-register-rule" style={{ top: lower.ruleTop }} />
        </div>
        <div className="page-frame" data-frame-side={frame.side} aria-hidden="true" />
      </div>
    </div>
  );
}

/** 外层按压缩后的格高占位，内层按原行高叠排后整体纵向压扁。 */
function RegisterLine({ kind, text, pitch, squash, groupGap }: RegisterRowLayout & { groupGap: number }) {
  // 像素值取到千分位：免得 0.65 × 36 这类乘法带着浮点末位进样式
  const px = (value: number) => `${Math.round(value * 1000) / 1000}px`;
  const segment = (part: string) => ({
    "--guji-pitch": px(pitch),
    "--guji-squash": squash,
    "--guji-line-height": px(pitch / squash),
    "--guji-stack-n": [...part].length,
  } as CSSProperties);
  return (
    <div className="page-register-line" style={{ rowGap: groupGap }} data-kind={kind} data-size={kind === "leaf" ? "number" : "text"} data-placeholder={text === EMPTY_STROKES_PLACEHOLDER ? "" : undefined}>
      {text ? text.split(" ").map((part, i) => (
        <div key={i} className="page-register-segment" style={segment(part)}>
          <div className="page-register-segment-inner">
            {[...part].map((ch, j) => <span key={j}>{ch}</span>)}
          </div>
        </div>
      )) : null}
    </div>
  );
}
