import os

/// 每次读取有独立 ID，允许跨窗口重叠。只记录阶段和耗时，不记录路径、正文或查询词。
nonisolated enum ReaderMetrics {
    private static let logger = OSSignposter(subsystem: "com.jwj.KangxiDictionary", category: "Reader")

    static func begin(_ name: StaticString) -> @Sendable () -> Void {
        guard logger.isEnabled else { return {} }
        let state = logger.beginInterval(name, id: logger.makeSignpostID())
        return { logger.endInterval(name, state) }
    }
}
