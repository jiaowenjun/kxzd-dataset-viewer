import Foundation
import Testing
import XCUIAutomation

#if DEBUG
/// 同一个应用只能有一个前台键盘焦点。每例重新启动独立样书，禁止依赖用户的书签和网络。
@Suite(.serialized) @MainActor
struct KangxiDictionaryUITests {
    private func launch(dark: Bool = false, partial: Bool = false) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["KXZD_UI_SAMPLE"] = "1"
        app.launchEnvironment["KXZD_UI_DARK"] = dark ? "1" : "0"
        app.launchEnvironment["KXZD_UI_PARTIAL"] = partial ? "1" : "0"
        app.launchArguments = ["-ApplePersistenceIgnoreState", "YES"]
        app.launch()
        return app
    }

    private func element(_ id: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(identifier: id).firstMatch
    }

    private func expectValue(_ value: String, for id: String, in app: XCUIApplication) async throws {
        let field = element(id, in: app)
        try #require(field.waitForExistence(timeout: 5))
        let deadline = ContinuousClock.now + .seconds(5)
        while field.value as? String != value, .now < deadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        try #require(field.value as? String == value)
    }

    private func expectPage(_ page: Int, in app: XCUIApplication) async throws {
        try await expectValue(String(page), for: "reader.page", in: app)
        try expectScan(page, in: app)
    }

    // 全屏时页码会隐藏，多窗口时前台窗口也未必是查询结果中的第一个。
    private func expectScan(_ page: Int, in app: XCUIApplication) throws {
        let match = NSPredicate(format: "identifier == %@ AND label CONTAINS %@", "reader.scan", "第 \(page) 页")
        let scan = app.descendants(matching: .any).matching(match).firstMatch
        try #require(scan.waitForExistence(timeout: 6))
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
        // 启动后直接翻页，避免先跳页把焦点交还给阅读区而掩盖初始焦点丢失。
        app.typeKey(.leftArrow, modifierFlags: [])
        try await expectPage(312, in: app)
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

    @Test func clearingFilterAfterCrossingCollectionsRevealsCurrentVolume() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        try await jump(313, in: app)
        app.typeKey("f", modifierFlags: .command)
        let filter = element("sidebar.filter", in: app)
        try #require(filter.waitForExistence(timeout: 4))
        let radical = element("sidebar.radical-312", in: app)
        try #require(radical.waitForExistence(timeout: 4))
        #expect(radical.label.contains("一部") && radical.label.contains("312"))
        #expect(element("reader.scan", in: app).label.contains("一部 · 第 313 页"))
        app.typeText("x")
        try #require(app.staticTexts["没有匹配的目录项"].waitForExistence(timeout: 3))
        try await jump(792, in: app)
        element("sidebar.toggleFilter", in: app).click()
        try #require(filter.waitForNonExistence(timeout: 4))
        let volume = element("sidebar.volume-792", in: app)
        try #require(volume.waitForExistence(timeout: 4))
        #expect(volume.label.contains("丑集上") && volume.label.contains("792"))
        try await expectPage(792, in: app)
        app.typeKey(.pageUp, modifierFlags: [])
        try await expectPage(776, in: app)
        try #require(element("sidebar.radical-776", in: app).waitForExistence(timeout: 4))
        try await jump(313, in: app)
        radical.click()
        try await expectPage(312, in: app)
    }

    @Test func selectedTextSearchNavigatesBothPapersAndReadsBodyOnlyOnce() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        app.typeKey("5", modifierFlags: .command)
        try await expectValue("100%", for: "reader.scan", in: app)
        try await expectValue("100%\n一二", for: "reader.replica", in: app)
        let scan = element("reader.scan", in: app)
        scan.click()
        app.typeKey("a", modifierFlags: .command)
        element("reader.replica", in: app).rightClick()
        let search = app.menuItems["搜索所选文字"]
        try #require(search.waitForExistence(timeout: 3))
        #expect(!app.menuItems["复制连续正文"].exists)
        #expect(!app.menuItems["常用比例"].exists)
        search.click()
        try await expectValue("一二", for: "reader.search", in: app)
        let result = element("reader.hit.312", in: app)
        try #require(result.waitForExistence(timeout: 5))
        #expect(result.label.contains("一部"))
        result.click()
        try await expectPage(312, in: app)
        #expect(element("reader.replica", in: app).label.contains("第 312 页"))
        app.typeKey(.escape, modifierFlags: [])
        app.typeKey(.pageDown, modifierFlags: [])
        try await expectPage(313, in: app)
    }

    @Test func zoomAndFocusSurviveTextModeAndDatasetManagement() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        let zoom = element("reader.zoom", in: app)
        try #require(zoom.waitForExistence(timeout: 4))
        zoom.click()
        let fit = app.menuItems["适合整页"]
        try #require(fit.waitForExistence(timeout: 3))
        #expect(app.menuItems["适合版框"].exists && app.menuItems["实际尺寸"].exists)
        #expect(!app.menuItems["常用比例"].exists)
        fit.click()
        app.typeKey("-", modifierFlags: .command)
        try await expectValue("90%\n一二", for: "reader.scan", in: app)
        app.typeKey("4", modifierFlags: .command)
        try #require(element("reader.text", in: app).waitForExistence(timeout: 4))
        try #require(zoom.waitForNonExistence(timeout: 4))
        app.typeKey("0", modifierFlags: .command)
        app.typeKey("6", modifierFlags: .command)
        try await expectValue("90%", for: "reader.scan", in: app)
        try #require(zoom.waitForExistence(timeout: 4))
        app.typeKey("d", modifierFlags: [.command, .shift])
        let done = element("dataset.done", in: app)
        try #require(done.waitForExistence(timeout: 4))
        done.click()
        try #require(done.waitForNonExistence(timeout: 4))
        app.typeKey(.pageDown, modifierFlags: [])
        try await expectPage(312, in: app)
        try await expectValue("90%", for: "reader.scan", in: app)
        app.typeKey("0", modifierFlags: .command)
        try await expectValue("100%", for: "reader.scan", in: app)
    }

    @Test func managementAndCorrectionRecordsReturnToTheCurrentPage() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        try await jump(312, in: app)
        app.typeKey("d", modifierFlags: [.command, .shift])
        let done = element("dataset.done", in: app)
        try #require(done.waitForExistence(timeout: 4))
        // 样书只有阅读来源。打开面板不自动把阅读目录设为下载目录。
        #expect(element("dataset.readingPath", in: app).exists)
        #expect(!element("dataset.downloadPath", in: app).exists)
        #expect(element("dataset.downloadFolder", in: app).exists)
        #expect(!app.buttons["检查数据集更新…"].exists)
        #expect(!app.buttons["开始下载…"].exists)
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

    @Test func invalidJumpAndLastPageRespectKeyboardBoundaries() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        app.typeKey("g", modifierFlags: [.command, .option])
        try #require(element("reader.next", in: app).waitForExistence(timeout: 3))
        app.typeKey("a", modifierFlags: .command)
        app.typeText("329")
        app.typeKey(.return, modifierFlags: [])
        let warning = element("reader.pageError", in: app)
        try #require(warning.waitForExistence(timeout: 4))
        #expect(warning.label.contains("空白页"))
        #expect(!app.alerts.firstMatch.exists)
        #expect(element("reader.page", in: app).value as? String == "329")
        try expectScan(310, in: app)
        app.typeKey(.escape, modifierFlags: [])
        try #require(warning.waitForNonExistence(timeout: 4))
        try await expectPage(310, in: app)
        app.typeKey(.pageDown, modifierFlags: [])
        try await expectPage(312, in: app)
        try await jump(7731, in: app)
        app.typeKey("g", modifierFlags: [.command, .option])
        let next = element("reader.next", in: app)
        try #require(next.waitForExistence(timeout: 3))
        #expect(!next.isEnabled)
        app.typeKey(.escape, modifierFlags: [])
        app.typeKey(.pageDown, modifierFlags: [])
        app.typeKey(.pageUp, modifierFlags: [])
        try await expectPage(792, in: app)
    }

    @Test func pageErrorClearsOnEditOrClickingThePaper() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        let page = element("reader.page", in: app)
        let warning = element("reader.pageError", in: app)
        let scan = element("reader.scan", in: app)
        let initialFrame = page.frame
        app.typeKey("g", modifierFlags: [.command, .option])
        try #require(element("reader.next", in: app).waitForExistence(timeout: 3))
        app.typeKey("a", modifierFlags: .command)
        app.typeText("0")
        app.typeKey(.return, modifierFlags: [])
        try #require(warning.waitForExistence(timeout: 4))
        #expect(warning.label.contains("正整数"))
        #expect(page.frame == initialFrame)
        // 不再按 ⌘A，直接替换错误输入。输入期间不校验。
        app.typeText("9999")
        try #require(warning.waitForNonExistence(timeout: 3))
        #expect(page.value as? String == "9999")
        app.typeKey(.return, modifierFlags: [])
        try #require(warning.waitForExistence(timeout: 4))
        #expect(warning.label.contains("不可读"))
        scan.click()
        try #require(warning.waitForNonExistence(timeout: 3))
        try await expectPage(310, in: app)
        app.typeKey(.leftArrow, modifierFlags: [])
        try await expectPage(312, in: app)
    }

    @Test func newWindowDoesNotChangeTheFirstPageModeOrFilter() async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        try await jump(776, in: app)
        app.typeKey("-", modifierFlags: .command)
        try await expectValue("90%\n一二", for: "reader.scan", in: app)
        app.typeKey("f", modifierFlags: .command)
        let field = element("sidebar.filter", in: app)
        try #require(field.waitForExistence(timeout: 4))
        app.typeText("x")
        try #require(app.staticTexts["没有匹配的目录项"].waitForExistence(timeout: 3))
        app.typeKey("n", modifierFlags: .command)
        try expectScan(310, in: app)
        app.typeKey(.leftArrow, modifierFlags: [])
        try expectScan(312, in: app)
        app.typeKey("9", modifierFlags: .command)
        app.typeKey("3", modifierFlags: .command)
        let replica = element("reader.replica", in: app)
        try #require(replica.waitForExistence(timeout: 4))
        app.typeKey("w", modifierFlags: .command)
        try #require(replica.waitForNonExistence(timeout: 4))
        try await expectPage(776, in: app)
        try await expectValue("90%\n一二", for: "reader.scan", in: app)
        try #require(field.waitForExistence(timeout: 3))
        #expect(field.value as? String == "x")
        element("sidebar.toggleFilter", in: app).click()
        app.typeKey(.pageDown, modifierFlags: [])
        try await expectPage(792, in: app)
    }

    @Test(arguments: [false, true])
    func fullScreenRevealsPageControlsForKeyboardAndPointer(comparing: Bool) async throws {
        let app = launch()
        defer { app.terminate() }
        try await expectPage(310, in: app)
        let scan = element("reader.scan", in: app)
        let page = element("reader.page", in: app)
        let center = CGVector(dx: 0.5, dy: 0.5)
        scan.coordinate(withNormalizedOffset: center).hover()
        let replica = element("reader.replica", in: app)
        if comparing {
            app.typeKey("5", modifierFlags: .command)
            try #require(replica.waitForExistence(timeout: 4))
        }
        app.typeKey("9", modifierFlags: .command)
        app.typeKey("f", modifierFlags: [.control, .command])
        try #require(page.waitForNonExistence(timeout: 8))
        app.typeKey(.pageDown, modifierFlags: [])
        try expectScan(312, in: app)
        if comparing { #expect(replica.label.contains("第 312 页")) }
        let value = try #require(scan.value as? String)
        #expect(value.contains("%") && !value.hasPrefix("100%"))
        app.typeKey("g", modifierFlags: [.command, .option])
        try #require(page.waitForExistence(timeout: 4))
        app.typeKey("a", modifierFlags: .command)
        app.typeText("329")
        app.typeKey(.return, modifierFlags: [])
        let warning = element("reader.pageError", in: app)
        try #require(warning.waitForExistence(timeout: 4))
        try expectScan(312, in: app)
        #expect(!page.waitForNonExistence(timeout: 1))
        app.typeText("328")
        try #require(warning.waitForNonExistence(timeout: 3))
        app.typeKey(.return, modifierFlags: [])
        try expectScan(328, in: app)
        try #require(page.waitForNonExistence(timeout: 4))
        scan.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.97)).hover()
        try #require(element("reader.next", in: app).waitForExistence(timeout: 4))
        scan.coordinate(withNormalizedOffset: center).hover()
        try #require(page.waitForNonExistence(timeout: 4))
        app.typeKey("f", modifierFlags: [.control, .command])
        try #require(page.waitForExistence(timeout: 8))
        try await expectPage(328, in: app)
        app.typeKey("0", modifierFlags: .command)
        try await expectValue(comparing ? "100%" : "100%\n一二", for: "reader.scan", in: app)
        if comparing { try await expectValue("100%\n一二", for: "reader.replica", in: app) }
    }

    @Test func disablingSupplementationReturnsToLastLocalPage() async throws {
        let app = launch(partial: true)
        defer { app.terminate() }
        func toggleOnline() throws {
            app.typeKey("d", modifierFlags: [.command, .shift])
            let toggle = element("dataset.online", in: app)
            try #require(toggle.waitForExistence(timeout: 4))
            toggle.click()
            try #require(toggle.waitForNonExistence(timeout: 4))
        }
        try await expectPage(310, in: app)
        try await jump(776, in: app)
        app.typeKey("-", modifierFlags: .command)
        try await expectValue("90%\n一二", for: "reader.scan", in: app)
        try toggleOnline()
        try await expectPage(776, in: app)
        app.typeKey(.pageDown, modifierFlags: [])
        try await expectPage(792, in: app)
        app.typeKey("0", modifierFlags: .command)
        try await expectValue("100%\n一二", for: "reader.scan", in: app)
        try toggleOnline()
        try await expectPage(776, in: app)
        try await expectValue("90%\n一二", for: "reader.scan", in: app)
        app.typeKey("g", modifierFlags: [.command, .option])
        let next = element("reader.next", in: app)
        try #require(next.waitForExistence(timeout: 4))
        #expect(!next.isEnabled)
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
