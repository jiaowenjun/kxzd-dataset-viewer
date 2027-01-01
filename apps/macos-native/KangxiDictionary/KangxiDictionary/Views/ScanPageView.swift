import CoreGraphics
import Foundation
import SwiftUI

struct ScanPageView: View {
    let page: Int
    let scan: ReadingPosition.Scan
    let retry: () -> Void

    var body: some View {
        ZStack {
            content
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder
    private var content: some View {
        switch scan {
        case .loading:
            ProgressView("正在读取第 \(String(page)) 页…")
        case .loaded(let scan):
            GeometryReader { proxy in
                let insets = Self.pageInsets(
                    aspectRatio: CGFloat(scan.width) / CGFloat(scan.height),
                    size: proxy.size, safeArea: proxy.safeAreaInsets
                )
                Image(scan, scale: 1, label: Text("康熙字典第 \(String(page)) 页扫描原图"))
                    .resizable()
                    .interpolation(.high)
                    .scaledToFit()
                    .shadow(color: .black.opacity(0.18), radius: 3, y: 1)
                    .padding(insets)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .ignoresSafeArea(.container, edges: .top)
            }
        case .unavailable:
            ContentUnavailableView(
                "本页暂无原图",
                systemImage: "photo",
                description: Text("分集清单未收录第 \(String(page)) 页的扫描图。")
            )
        case .failed(let reason):
            ContentUnavailableView {
                Label("无法显示第 \(String(page)) 页", systemImage: "exclamationmark.triangle")
            } description: {
                Text(reason)
            } actions: {
                Button("重试", action: retry)
            }
        }
    }

    // 只让原图延伸至标题栏。优先用书页两侧的空白容纳控件，空间不足时才避开整行。
    nonisolated static func pageInsets(
        aspectRatio: CGFloat, size: CGSize, safeArea: EdgeInsets
    ) -> EdgeInsets {
        var insets = EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 12)
        guard safeArea.top > 0 else { return insets }

        let height = size.height + safeArea.top - insets.top - insets.bottom
        let width = size.width - insets.leading - insets.trailing
        // 窄长窗口按宽度适配时，书页上方可能已自然留白。
        if (height - width / aspectRatio) / 2 >= safeArea.top { return insets }

        // 左侧红绿灯和侧栏开关占约 144 pt，展开的侧栏已承担这部分宽度。
        // 右侧仅避开文件夹按钮。底部翻页胶囊不参与扫描图布局。
        let leading = max(insets.leading, 144 - safeArea.leading)
        let trailing = max(insets.trailing, safeArea.top)
        // 比较两种放法的可用高度，避免窗口略窄时原图突然缩小一整行。
        let heightBetweenButtons = (size.width - leading - trailing) / aspectRatio
        if heightBetweenButtons >= height - safeArea.top {
            // 尽量居中，只在触及按钮时横移。
            let space = max(size.width - height * aspectRatio, leading + trailing)
            insets.leading = min(max(space / 2, leading), space - trailing)
            insets.trailing = space - insets.leading
        } else {
            insets.top += safeArea.top
        }
        return insets
    }
}
