import CoreGraphics
import Foundation
import SwiftUI

struct ScanPageView: View {
    let dataset: LocalDataset
    let page: Int

    private enum Phase {
        case loading
        case loaded(CGImage)
        case unavailable
        case failed(String)
    }

    @State private var phase: Phase = .loading
    @State private var attempt = 0

    var body: some View {
        ZStack {
            content
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .task(id: attempt) {
            await load()
        }
    }

    @ViewBuilder
    private var content: some View {
        switch phase {
        case .loading:
            ProgressView("正在读取第 \(String(page)) 页…")
        case .loaded(let scan):
            Image(scan, scale: 1, label: Text("康熙字典第 \(String(page)) 页扫描原图"))
                .resizable()
                .interpolation(.high)
                .scaledToFit()
                .shadow(color: .black.opacity(0.18), radius: 3, y: 1)
                .padding(12)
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
                Button("重试") { attempt += 1 }
            }
        }
    }

    private func load() async {
        phase = .loading
        do {
            let image = try await DatasetService.loadScan(page: page, in: dataset)
            guard !Task.isCancelled else { return }
            if let image {
                phase = .loaded(image)
            } else {
                phase = .unavailable
            }
        } catch {
            guard !Task.isCancelled else { return }
            phase = .failed(error.localizedDescription)
        }
    }
}
