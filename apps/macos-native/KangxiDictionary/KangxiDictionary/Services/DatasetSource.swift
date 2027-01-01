import Foundation

/// 保留系统返回的 URL，后续读取清单、标注和原图都需要它携带的沙盒授权。
nonisolated enum DatasetSource: Sendable {
    case selected(URL)
    case saved(Data)

    private static let key = "dataset.lastFolder.v1"

    static func lastBookmark(in defaults: UserDefaults = .standard) -> Data? {
        defaults.data(forKey: key)
    }

    func resolve() throws -> (root: URL, currentBookmark: Data?) {
        switch self {
        case .selected(let root):
            return (root, nil)
        case .saved(let data):
            var stale = false
            let root = try URL(
                resolvingBookmarkData: data,
                options: [.withSecurityScope, .withoutUI, .withoutMounting],
                relativeTo: nil, bookmarkDataIsStale: &stale
            )
            return (root, stale ? nil : data)
        }
    }

    static func makeBookmark(for root: URL) throws -> Data {
        try root.bookmarkData(
            options: [.withSecurityScope, .securityScopeAllowOnlyReadAccess],
            includingResourceValuesForKeys: nil, relativeTo: nil
        )
    }

    /// 只在清单校验通过后调用。刷新旧书签时，保留其他窗口刚选中的新目录。
    @MainActor
    func remember(_ bookmark: Data?, in defaults: UserDefaults = .standard) {
        if case .saved(let original) = self {
            guard let bookmark, bookmark != original, Self.lastBookmark(in: defaults) == original else {
                return
            }
        }
        // 新目录可读但无法保存授权时，下次启动让用户重新选择，避免打开另一份数据。
        defaults.set(bookmark, forKey: Self.key)
    }
}
