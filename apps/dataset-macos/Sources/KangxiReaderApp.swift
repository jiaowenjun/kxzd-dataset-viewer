import SwiftUI

@main
struct KangxiReaderApp: App {
    @StateObject private var reader = Reader()

    var body: some Scene {
        Window("康熙字典", id: "reader") {
            ReaderWindow(reader: reader)
                .frame(minWidth: 850, minHeight: 550)
                .tint(.vermilion)
                .onAppear { reader.start() }
        }
        .defaultSize(width: 1180, height: 870)
        .windowToolbarStyle(.unified(showsTitle: false))
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("打开数据集…") { reader.choose() }.keyboardShortcut("o")
                Button("重新读取数据集") { reader.reload() }.keyboardShortcut("r")
                    .disabled(reader.book == nil)
            }
            CommandMenu("阅读") {
                Button("下一页") { reader.turn(1) }.keyboardShortcut(.leftArrow, modifiers: [])
                    .disabled(!reader.canTurn(1))
                Button("上一页") { reader.turn(-1) }.keyboardShortcut(.rightArrow, modifiers: [])
                    .disabled(!reader.canTurn(-1))
                Divider()
                Button("放大") { reader.camera.magnify(1.25) }.keyboardShortcut(.upArrow, modifiers: .command)
                Button("缩小") { reader.camera.magnify(0.8) }.keyboardShortcut(.downArrow, modifiers: .command)
                Button("适合版框") { reader.camera = Camera() }.keyboardShortcut("0")
                Button("显示全页") { reader.camera = Camera(whole: true) }.keyboardShortcut("9")
                Divider()
                Button("仅看原图") { reader.mode = .scan }.keyboardShortcut("1")
                Button("对照排版") { reader.mode = .layout }.keyboardShortcut("2")
                Button("对照纯文本") { reader.mode = .text }.keyboardShortcut("3")
                Divider()
                Button("复制选字") { reader.copySelection() }.keyboardShortcut("c", modifiers: [.command, .shift])
                    .disabled(reader.selection.length == 0)
            }
        }
    }
}

extension Color {
    static let vermilion = Color(red: 0.72, green: 0.24, blue: 0.15)
}

struct ReaderWindow: View {
    @ObservedObject var reader: Reader
    @State private var showLayers = false

    var body: some View {
        VStack(spacing: 0) {
            if let page = reader.page {
                HStack(spacing: 0) {
                    if page.scan != nil {
                        PageCanvas(reader: reader, paper: Paper(page: page, scan: true))
                            .frame(maxWidth: .infinity, maxHeight: .infinity)
                    } else {
                        unavailable(page.scanError ?? "原图不可用", symbol: "photo")
                    }
                    if reader.mode != .scan {
                        Divider()
                        if let doc = page.document {
                            if reader.mode == .text {
                                TranscriptView(reader: reader, page: page).padding(12)
                                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                            } else if doc.hasLayout {
                                PageCanvas(reader: reader, paper: Paper(page: page, scan: false))
                                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                            } else {
                                unavailable("本页缺少排版坐标，请切换至纯文本。", symbol: "text.alignleft")
                            }
                        } else {
                            unavailable(page.annotationError ?? "标注不可用", symbol: "doc.text")
                        }
                    }
                }
                .background(Color(nsColor: .underPageBackgroundColor))
                Divider()
                StatusBar(reader: reader, page: page)
            } else if reader.opening {
                ProgressView("正在读取分集清单…").frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                welcome
            }
        }
        .toolbar {
            ToolbarItem(placement: .navigation) {
                Button(action: reader.choose) {
                    Label("打开数据集", systemImage: "folder")
                }
                .help(reader.book?.root.path ?? "打开数据集 (⌘O)")
            }
            if let book = reader.book, let page = reader.page {
                ToolbarItem(placement: .navigation) {
                    VolumeMenu(reader: reader, book: book, page: page)
                }
                ToolbarItemGroup(placement: .principal) {
                    Button { reader.turn(1) } label: {
                        Label("下一页", systemImage: "chevron.left")
                    }
                    .help("下一页（←）").disabled(!reader.canTurn(1))
                    PageNumber(reader: reader, number: reader.target ?? page.ref.number)
                    Button { reader.turn(-1) } label: {
                        Label("上一页", systemImage: "chevron.right")
                    }
                    .help("上一页（→）").disabled(!reader.canTurn(-1))
                }
                ToolbarItem {
                    Button { showLayers.toggle() } label: {
                        Label(reader.layers.isEmpty ? "标注" : "标注 \(reader.layers.count)",
                              systemImage: reader.layers.isEmpty ? "square.3.layers.3d" : "square.3.layers.3d.top.filled")
                    }
                    .help("原图标注图层")
                    .popover(isPresented: $showLayers, arrowEdge: .bottom) { Layers(reader: reader) }
                }
                ToolbarItem {
                    Picker("右栏", selection: $reader.mode) {
                        ForEach(ReadingMode.allCases) { mode in Text(mode.rawValue).tag(mode) }
                    }
                    .labelsHidden()
                    .pickerStyle(.segmented)
                    .frame(width: 194)
                    .help("仅看原图、对照复刻排版或对照纯文本")
                }
            }
        }
        .alert("无法打开", isPresented: Binding(get: { reader.issue != nil }, set: { if !$0 { reader.issue = nil } })) {
            Button("好", role: .cancel) { reader.issue = nil }
        } message: { Text(reader.issue ?? "") }
    }

    private var welcome: some View {
        VStack(spacing: 14) {
            Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 116, height: 116)
            Text("康熙字典").font(.custom("Songti SC Bold", size: 39)).tracking(6)
            Text("武英殿本  ·  版面数据集").foregroundStyle(.secondary)
            Button(action: reader.choose) {
                Label("打开本地数据集", systemImage: "folder").frame(minWidth: 158)
            }.buttonStyle(.borderedProminent).controlSize(.large).padding(.top, 16)
            Text("选择包含 data 和 fonts 的目录").font(.callout).foregroundStyle(.secondary)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func unavailable(_ message: String, symbol: String) -> some View {
        VStack(spacing: 10) {
            Image(systemName: symbol).font(.largeTitle)
            Text(message).multilineTextAlignment(.center)
            Button("重新读取") { reader.go(reader.page?.ref.number ?? 312) }
        }
        .foregroundStyle(.secondary).padding()
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

private struct VolumeMenu: View {
    @ObservedObject var reader: Reader
    let book: Dataset
    let page: LoadedPage

    var body: some View {
        Menu {
            ForEach(book.volumes) { volume in
                Button("\(volume.id)   \(volume.first) – \(volume.last)") { reader.go(volume.first) }
            }
            if !book.skipped.isEmpty {
                Divider()
                Text("本地未安装 \(book.skipped.count) 集")
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "books.vertical")
                Text("康熙字典 · \(page.ref.volume)").fontWeight(.medium)
            }
        }.fixedSize().help("跳至分集首页")
    }
}

private struct PageNumber: View {
    @ObservedObject var reader: Reader
    let number: Int
    @State private var input = ""
    @FocusState private var editing: Bool
    var body: some View {
        HStack(spacing: 4) {
            Text("第").accessibilityHidden(true)
            TextField("页码", text: $input)
                .focused($editing)
                .multilineTextAlignment(.center)
                .monospacedDigit()
                .frame(width: 54)
                .onSubmit {
                    let value = Int(input.trimmingCharacters(in: .whitespaces)) ?? 0
                    editing = false
                    input = String(number)
                    reader.go(value)
                }
                .onAppear { input = String(number) }
                .onChange(of: number) { input = String($0) }
                .onChange(of: editing) { if !$0 { input = String(number) } }
            Text("页").accessibilityHidden(true)
        }.accessibilityLabel("页码")
    }
}

private struct Layers: View {
    @ObservedObject var reader: Reader
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("原图标注").font(.headline)
                Spacer()
                Button("清除") { reader.layers.removeAll() }.disabled(reader.layers.isEmpty)
            }
            ForEach(Layer.allCases) { layer in
                if layer == .large || layer == .titles { Divider() }
                Toggle(isOn: Binding(get: { reader.layers.contains(layer) }, set: {
                    if $0 { reader.layers.insert(layer) } else { reader.layers.remove(layer) }
                })) {
                    HStack {
                        Text(layer.rawValue)
                        Spacer()
                        RoundedRectangle(cornerRadius: 2).stroke(Color(nsColor: layer.color), lineWidth: 2)
                            .frame(width: 16, height: 12)
                    }
                }
            }
        }
        .padding(16).frame(width: 204)
    }
}

private struct StatusBar: View {
    @ObservedObject var reader: Reader
    let page: LoadedPage

    var body: some View {
        HStack(spacing: 12) {
            if reader.busy { ProgressView().controlSize(.small) }
            if reader.selection.length != 0 {
                Button(action: reader.copySelection) { Label("复制", systemImage: "doc.on.doc") }
                Text(reader.selected).lineLimit(1).truncationMode(.middle)
            } else {
                Image(systemName: "book").foregroundStyle(.secondary)
                if let line = page.document?.register, !line.isEmpty {
                    Text(line).fontWeight(.medium)
                } else {
                    Text(page.ref.volume).fontWeight(.medium)
                }
                if let doc = page.document {
                    Text("\(doc.cells.count) 字格").foregroundStyle(.secondary)
                }
                if !page.fonts.complete {
                    Label("缺少武英殿字体", systemImage: "exclamationmark.triangle").foregroundStyle(.orange)
                }
            }
            Spacer()
            Picker("适合范围", selection: $reader.camera.whole) {
                Text("版框").tag(false)
                Text("全页").tag(true)
            }
            .labelsHidden().pickerStyle(.segmented).frame(width: 98)
            .onChange(of: reader.camera.whole) { reader.camera = Camera(whole: $0) }
            Divider().frame(height: 14)
            Button { reader.camera.magnify(0.8) } label: { Image(systemName: "minus.magnifyingglass") }
                .keyboardShortcut("-").disabled(reader.camera.zoom <= 1).help("缩小（⌘↓）")
            Button("\(Int((reader.camera.zoom * 100).rounded()))%") {
                reader.camera = Camera(whole: reader.camera.whole)
            }.monospacedDigit().frame(width: 42).help("重置缩放和位置")
            Button { reader.camera.magnify(1.25) } label: { Image(systemName: "plus.magnifyingglass") }
                .keyboardShortcut("=").disabled(reader.camera.zoom >= 6).help("放大（⌘↑），滚动或按住 ⌥ 拖动平移")
        }
        .buttonStyle(.borderless).font(.system(size: 13))
        .padding(.horizontal, 18).frame(height: 40)
    }
}
