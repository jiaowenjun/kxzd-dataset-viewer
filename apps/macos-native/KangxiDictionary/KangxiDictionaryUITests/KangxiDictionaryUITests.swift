import Foundation
import Testing
import XCUIAutomation

#if DEBUG
/// 同一个应用只能有一个前台键盘焦点。每例重新启动独立样书，禁止依赖用户的书签和网络。
@Suite(.serialized) @MainActor
struct KangxiDictionaryUITests {
    private func launch(dark: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["KXZD_UI_SAMPLE"] = "1"
        app.launchEnvironment["KXZD_UI_DARK"] = dark ? "1" : "0"
        app.launchArguments = ["-ApplePersistenceIgnoreState", "YES"]
        app.launch()
        return app
    }

    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func expectPage(_ page: Int, in app: XCUIApplication) async throws {
        let field = element("reader.page", in: app)
        try #require(field.waitForExistence(timeout: 5))
        let deadline = ContinuousClock.now + .seconds(5)
        while field.value as? String != String(page), .now < deadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        try #require(field.value as? String == String(page))
        let scan = element("reader.scan", in: app)
        try #require(scan.waitForExistence(timeout: 5))
        try #require(scan.label.contains("第 \(page) 页"))
    }

    private func jump(_ number: Int, in app: XCUIApplication) async throws {
        app.typeKey("g", modifierFlags: [.command, .option])
        try #require(element("reader.next", in: app).waitForExistence(timeout: 3))
        app.typeKey("a", modifierFlags: .command)
        app.typeText(String(number))
        app.typeKey(.return, modifierFlags: [])
        try await expectPage(number, in: app)
    }

    @Test func keyboardTurnsAndSkipsGaps() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        try await jump(312, in: app)
        app.typeKey(.leftArrow, modifierFlags: [])
        try await expectPage(313, in: app)
        app.typeKey(.rightArrow, modifierFlags: [])
        try await expectPage(312, in: app)
        try await jump(328, in: app)
        app.typeKey(.pageDown, modifierFlags: [])
        try await expectPage(330, in: app)
        app.typeKey(.pageUp, modifierFlags: [])
        try await expectPage(328, in: app)
        try await jump(776, in: app)
        app.typeKey(.leftArrow, modifierFlags: [])
        try await expectPage(792, in: app)
    }

    @Test func sidebarFilterIsOptionalAndKeepsTheReadingPosition() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        let toggle = element("sidebar.toggleFilter", in: app)
        let field = element("sidebar.filter", in: app)
        let search = element("reader.searchButton", in: app)
        #expect(!toggle.exists || !toggle.isHittable)
        try #require(search.waitForExistence(timeout: 3))
        #expect(!app.toolbars.buttons["打开数据集…"].exists)
        app.typeKey("f", modifierFlags: .command)
        try #require(field.waitForExistence(timeout: 3))
        app.typeText("x")
        try #require(app.staticTexts["没有匹配的目录项"].waitForExistence(timeout: 3))
        try await expectPage(310, in: app)
        app.typeKey(.escape, modifierFlags: [])
        try #require(field.waitForNonExistence(timeout: 3))
        try #require(element("sidebar.location", in: app).waitForExistence(timeout: 3))
        app.typeKey(.pageDown, modifierFlags: [])
        try await expectPage(312, in: app)
        toggle.click()
        try #require(field.waitForExistence(timeout: 3))
        toggle.click()
        try #require(field.waitForNonExistence(timeout: 3))
        #expect(search.isHittable)
    }

    @Test func managementAndCorrectionRecordsReturnToTheCurrentPage() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        try await jump(312, in: app)
        app.typeKey("d", modifierFlags: [.command, .shift])
        let done = element("dataset.done", in: app)
        try #require(done.waitForExistence(timeout: 4))
        #expect(element("dataset.downloadFolder", in: app).exists)
        app.typeKey(.escape, modifierFlags: [])
        try #require(done.waitForNonExistence(timeout: 4))
        try await expectPage(312, in: app)
        app.menuBars.menuBarItems["阅读"].click()
        app.menuItems["查看勘误记录"].click()
        let back = element("sidebar.backToContents", in: app)
        try #require(back.waitForExistence(timeout: 4))
        back.click()
        try #require(element("sidebar.location", in: app).waitForExistence(timeout: 4))
        try await expectPage(312, in: app)
        app.typeKey(.pageDown, modifierFlags: [])
        try await expectPage(313, in: app)
    }

    @Test func cancelDraftAndSearchReturnToReader() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        app.typeKey("g", modifierFlags: [.command, .option])
        try #require(element("reader.previous", in: app).waitForExistence(timeout: 3))
        #expect(!element("reader.previous", in: app).isEnabled)
        app.typeKey("a", modifierFlags: .command)
        app.typeText("329")
        app.typeKey(.leftArrow, modifierFlags: [])
        app.typeKey(.escape, modifierFlags: [])
        try await expectPage(310, in: app)
        app.typeKey("f", modifierFlags: [.command, .shift])
        let search = element("reader.search", in: app)
        try #require(search.waitForExistence(timeout: 4))
        app.typeKey(.escape, modifierFlags: [])
        try #require(search.waitForNonExistence(timeout: 4))
        app.typeKey(.pageDown, modifierFlags: [])
        try await expectPage(312, in: app)
    }

    @Test(arguments: [false, true])
    func appearanceAndAccessibility(dark: Bool) async throws {
        let app = launch(dark: dark)
        defer { app.terminate() }
        try await expectPage(310, in: app)
        for (key, id) in [("2", "reader.scan"), ("3", "reader.replica"), ("4", "reader.text"),
                          ("5", "reader.replica"), ("6", "reader.text")] {
            app.typeKey(key, modifierFlags: .command)
            try #require(element(id, in: app).waitForExistence(timeout: 5))
            try app.performAccessibilityAudit()
        }
    }
}
#endif
