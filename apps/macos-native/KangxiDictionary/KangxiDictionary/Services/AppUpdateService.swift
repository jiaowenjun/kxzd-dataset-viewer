import AppKit
import Foundation
#if canImport(Sparkle)
import Sparkle
#endif

nonisolated struct AppUpdateChannel {
    let primary: URL
    let mirror: URL?

    init?(info: [String: Any]) {
        func endpoint(_ key: String) -> URL? {
            guard let raw = info[key] as? String, let url = URL(string: raw), url.scheme == "https",
                  url.host?.isEmpty == false, url.user == nil, url.password == nil, url.fragment == nil,
                  raw.rangeOfCharacter(from: .whitespacesAndNewlines) == nil, url.pathExtension == "xml" else { return nil }
            return url
        }
        guard let url = endpoint("SUFeedURL"), let key = info["SUPublicEDKey"] as? String,
              Data(base64Encoded: key)?.count == 32 else { return nil }
        primary = url
        mirror = endpoint("KXZDSecondaryFeed")
    }

    static func installed(_ pending: String?, running: String?) -> Bool {
        guard let pending, !pending.isEmpty else { return false }
        return pending == running
    }
}

@MainActor
final class AppUpdateService: NSObject {
    static let shared = AppUpdateService()
    private let channel = AppUpdateChannel(info: Bundle.main.infoDictionary ?? [:])
    private let pending = "appUpdate.pendingBuild"
    private var launched = false
    private var useMirror = false
    private var manual = false
    #if canImport(Sparkle)
    private var controller: SPUStandardUpdaterController?
    #endif

    func launch() {
        guard !launched else { return }
        launched = true
        let defaults = UserDefaults.standard
        let info = Bundle.main.infoDictionary
        let success = AppUpdateChannel.installed(defaults.string(forKey: pending), running: info?["CFBundleVersion"] as? String)
        defaults.removeObject(forKey: pending)
        if success { message("更新成功", "已更新到版本 \(info?["CFBundleShortVersionString"] as? String ?? "")。") }
        guard channel != nil else { return }
        Task {
            try? await Task.sleep(for: .seconds(5))
            check(manual: false)
        }
    }

    func check(manual: Bool) {
        guard channel != nil else {
            if manual { message("尚未配置应用更新", "当前构建未配置原生版发布地址和签名公钥。数据集更新可单独使用。") }
            return
        }
        #if canImport(Sparkle)
        if controller == nil {
            let adapter = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: self, userDriverDelegate: nil)
            do { try adapter.updater.start() }
            catch {
                if manual { message("无法启动应用更新", error.localizedDescription) }
                return
            }
            controller = adapter
        }
        guard let updater = controller?.updater, updater.canCheckForUpdates else { return }
        self.manual = manual
        if manual { updater.checkForUpdates() }
        else if updater.automaticallyChecksForUpdates { updater.checkForUpdatesInBackground() }
        #endif
    }

    private func message(_ title: String, _ body: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = body
        alert.runModal()
    }
}

#if canImport(Sparkle)
extension AppUpdateService: SPUUpdaterDelegate {
    func feedURLString(for updater: SPUUpdater) -> String? {
        (useMirror ? channel?.mirror : channel?.primary)?.absoluteString
    }

    func updater(_ updater: SPUUpdater, willInstallUpdate item: SUAppcastItem) {
        UserDefaults.standard.set(item.versionString, forKey: pending)
    }

    func updater(_ updater: SPUUpdater, didFinishUpdateCycleFor updateCheck: SPUUpdateCheck, error: Error?) {
        // 只在传输故障时换源，签名和安装错误交给 Sparkle 处理。
        let failure = error as NSError?
        let cause = failure?.userInfo[NSUnderlyingErrorKey] as? NSError
        guard !useMirror, channel?.mirror != nil,
              failure?.domain == NSURLErrorDomain || cause?.domain == NSURLErrorDomain else {
            useMirror = false
            return
        }
        useMirror = true
        Task { @MainActor in
            await Task.yield()
            check(manual: manual)
        }
    }
}
#endif
