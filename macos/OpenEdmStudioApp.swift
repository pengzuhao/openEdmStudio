import Cocoa
import WebKit
import Darwin

// MARK: - Free Loopback Port Finder
func findAvailablePort(preferred: UInt16 = 4321) -> UInt16 {
    func tryBind(_ port: UInt16) -> UInt16? {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return nil }
        defer { close(fd) }

        var yes: Int32 = 1
        setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = port.bigEndian
        addr.sin_addr = in_addr(s_addr: inet_addr("127.0.0.1"))

        let res = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard res == 0 else { return nil }

        var boundAddr = sockaddr_in()
        var len = socklen_t(MemoryLayout<sockaddr_in>.size)
        let gn = withUnsafeMutablePointer(to: &boundAddr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                getsockname(fd, $0, &len)
            }
        }
        guard gn == 0 else { return nil }
        return UInt16(bigEndian: boundAddr.sin_port)
    }

    if let p = tryBind(preferred) { return p }
    if let p = tryBind(0) { return p }
    return preferred
}

// MARK: - Studio Server Manager
final class StudioServer {
    let projectDir: String
    let port: UInt16
    private var process: Process?

    init(projectDir: String, port: UInt16) {
        self.projectDir = projectDir
        self.port = port
    }

    var baseURL: URL {
        URL(string: "http://127.0.0.1:\(port)/")!
    }

    private static func parseNodeVersion(_ name: String) -> [Int] {
        let trimmed = name.hasPrefix("v") || name.hasPrefix("V") ? String(name.dropFirst()) : name
        return trimmed.split(separator: ".").map { Int($0) ?? 0 }
    }

    private static func isNewerVersion(_ lhs: String, than rhs: String) -> Bool {
        let a = parseNodeVersion(lhs)
        let b = parseNodeVersion(rhs)
        let count = max(a.count, b.count)
        for i in 0..<count {
            let av = i < a.count ? a[i] : 0
            let bv = i < b.count ? b[i] : 0
            if av != bv { return av > bv }
        }
        return lhs > rhs
    }

    private func latestVersionedNode(in baseDir: String, relativeSuffix: String) -> String? {
        let fm = FileManager.default
        guard let entries = try? fm.contentsOfDirectory(atPath: baseDir) else { return nil }
        let sorted = entries.sorted { Self.isNewerVersion($0, than: $1) }
        for entry in sorted {
            let candidate = ((baseDir as NSString).appendingPathComponent(entry) as NSString)
                .appendingPathComponent(relativeSuffix)
            if fm.isExecutableFile(atPath: candidate) {
                return candidate
            }
        }
        return nil
    }

    func resolveNodeBinary() -> String {
        let fm = FileManager.default
        let home = fm.homeDirectoryForCurrentUser.path

        var candidates = [
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node",
            (home as NSString).appendingPathComponent(".volta/bin/node"),
        ]

        if let nvmNode = latestVersionedNode(
            in: (home as NSString).appendingPathComponent(".nvm/versions/node"),
            relativeSuffix: "bin/node"
        ) {
            candidates.append(nvmNode)
        }

        if let fnmNode = latestVersionedNode(
            in: (home as NSString).appendingPathComponent(".local/share/fnm/node-versions"),
            relativeSuffix: "installation/bin/node"
        ) {
            candidates.append(fnmNode)
        }

        if let fnmMacNode = latestVersionedNode(
            in: (home as NSString).appendingPathComponent("Library/Application Support/fnm/node-versions"),
            relativeSuffix: "installation/bin/node"
        ) {
            candidates.append(fnmMacNode)
        }

        for c in candidates where fm.isExecutableFile(atPath: c) {
            return c
        }
        return "/usr/bin/env"
    }

    func start() throws {
        let serverJs = (projectDir as NSString).appendingPathComponent("server.mjs")
        guard FileManager.default.fileExists(atPath: serverJs) else {
            throw NSError(
                domain: "OpenEdmStudio",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "找不到 server.mjs：\(serverJs)"]
            )
        }

        let nodeBin = resolveNodeBinary()
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodeBin)
        proc.arguments = nodeBin.hasSuffix("/env") ? ["node", serverJs] : [serverJs]
        proc.currentDirectoryURL = URL(fileURLWithPath: projectDir)

        var env = ProcessInfo.processInfo.environment
        let localBin = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin").path
        var pathParts = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin", localBin]
        if !nodeBin.hasSuffix("/env") {
            let nodeDir = (nodeBin as NSString).deletingLastPathComponent
            if !pathParts.contains(nodeDir) {
                pathParts.insert(nodeDir, at: 0)
            }
        }
        let extraPath = pathParts.joined(separator: ":")
        if let cur = env["PATH"], !cur.isEmpty {
            env["PATH"] = "\(extraPath):\(cur)"
        } else {
            env["PATH"] = extraPath
        }
        env["PORT"] = String(port)
        env["HOST"] = "127.0.0.1"
        proc.environment = env

        let logsDir = FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs", isDirectory: true)
        try? FileManager.default.createDirectory(at: logsDir, withIntermediateDirectories: true)
        let logURL = logsDir.appendingPathComponent("OpenEdmStudio.log")
        FileManager.default.createFile(atPath: logURL.path, contents: nil)
        if let logHandle = try? FileHandle(forWritingTo: logURL) {
            proc.standardOutput = logHandle
            proc.standardError = logHandle
        } else {
            proc.standardOutput = FileHandle.nullDevice
            proc.standardError = FileHandle.nullDevice
        }
        try proc.run()
        self.process = proc
    }

    func waitUntilReady(timeoutSec: TimeInterval = 8.0, completion: @escaping @MainActor @Sendable (Bool) -> Void) {
        let deadline = Date().addingTimeInterval(timeoutSec)
        let healthURL = URL(string: "http://127.0.0.1:\(port)/api/songs")!
        let session = URLSession(configuration: .ephemeral)

        @Sendable func poll() {
            var req = URLRequest(url: healthURL)
            req.timeoutInterval = 0.6
            session.dataTask(with: req) { _, resp, _ in
                if let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                    Task { @MainActor in completion(true) }
                    return
                }
                if Date() >= deadline {
                    Task { @MainActor in completion(false) }
                    return
                }
                DispatchQueue.global().asyncAfter(deadline: .now() + 0.12) {
                    poll()
                }
            }.resume()
        }
        poll()
    }

    func stop() {
        guard let proc = process else { return }
        if proc.isRunning {
            proc.terminate()
            let limit = Date().addingTimeInterval(1.2)
            while proc.isRunning && Date() < limit {
                usleep(30_000)
            }
            if proc.isRunning {
                kill(proc.processIdentifier, SIGKILL)
            }
        }
        process = nil
    }
}

// MARK: - Main Application Delegate
@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var server: StudioServer!
    private var projectDir: String = ""
    private var downloadDestinations: [ObjectIdentifier: URL] = [:]

    private static let projectDirDefaultsKey = "OpenEdmStudioProjectDir"

    private func isValidProjectDir(_ dir: String) -> Bool {
        guard !dir.isEmpty else { return false }
        return FileManager.default.fileExists(atPath: (dir as NSString).appendingPathComponent("server.mjs"))
    }

    func resolveProjectDir() -> String? {
        if let configured = Bundle.main.object(forInfoDictionaryKey: "OpenEdmStudioProjectDir") as? String,
           isValidProjectDir(configured) {
            return configured
        }
        // Fallback: bundle inside openEdmStudio/macos/OpenEdmStudio.app -> parent's parent
        let bundleParent = (Bundle.main.bundlePath as NSString).deletingLastPathComponent
        let grandParent = (bundleParent as NSString).deletingLastPathComponent
        if isValidProjectDir(grandParent) {
            return grandParent
        }
        // Fallback: previously chosen directory persisted in UserDefaults
        if let saved = UserDefaults.standard.string(forKey: Self.projectDirDefaultsKey),
           isValidProjectDir(saved) {
            return saved
        }
        // Fallback: ask user via NSOpenPanel instead of crashing on missing server.mjs
        return promptForProjectDir()
    }

    private func promptForProjectDir() -> String? {
        NSApp.activate(ignoringOtherApps: true)
        while true {
            let panel = NSOpenPanel()
            panel.title = "选择 OpenEdmStudio 项目目录"
            panel.message = "请选择包含 server.mjs 的 OpenEdmStudio 项目目录。"
            panel.prompt = "选择目录"
            panel.canChooseDirectories = true
            panel.canChooseFiles = false
            panel.allowsMultipleSelection = false
            panel.canCreateDirectories = false

            guard panel.runModal() == .OK, let selectedURL = panel.url else {
                return nil
            }
            let path = selectedURL.path
            if isValidProjectDir(path) {
                UserDefaults.standard.set(path, forKey: Self.projectDirDefaultsKey)
                return path
            }

            let alert = NSAlert()
            alert.messageText = "目录无效"
            alert.informativeText = "所选目录中未找到 server.mjs：\n\(path)\n\n请重新选择包含 server.mjs 的 OpenEdmStudio 项目根目录。"
            alert.alertStyle = .warning
            alert.addButton(withTitle: "重新选择")
            alert.addButton(withTitle: "取消")
            if alert.runModal() != .alertFirstButtonReturn {
                return nil
            }
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        setupMenuBar()

        guard let resolvedDir = resolveProjectDir() else {
            NSApp.terminate(nil)
            return
        }
        projectDir = resolvedDir
        let port = findAvailablePort(preferred: 4321)
        server = StudioServer(projectDir: projectDir, port: port)

        setupWindow()

        do {
            try server.start()
        } catch {
            showFatalAlert(title: "无法启动 OpenEdmStudio 音频引擎", message: error.localizedDescription)
            return
        }

        server.waitUntilReady(timeoutSec: 10.0) { [weak self] ok in
            guard let self else { return }
            if ok {
                let req = URLRequest(url: self.server.baseURL, cachePolicy: .reloadIgnoringLocalCacheData)
                self.webView.load(req)
            } else {
                self.showFatalAlert(
                    title: "本地引擎启动超时",
                    message: "请确认 Node.js 与项目目录 \(self.projectDir) 可访问。"
                )
            }
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        server?.stop()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
        return true
    }

    // MARK: - Window & WebView
    private func setupWindow() {
        let screenFrame = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1480, height: 920)
        let w = min(1540, max(1220, screenFrame.width * 0.90))
        let h = min(980, max(780, screenFrame.height * 0.90))
        let rect = NSRect(
            x: screenFrame.midX - w / 2,
            y: screenFrame.midY - h / 2,
            width: w,
            height: h
        )

        window = NSWindow(
            contentRect: rect,
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        window.title = "OpenEdmStudio"
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(red: 0.047, green: 0.051, blue: 0.067, alpha: 1.0)
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 1080, height: 680)
        window.isReleasedWhenClosed = false

        let config = WKWebViewConfiguration()
        config.mediaTypesRequiringUserActionForPlayback = []
        config.preferences.setValue(true, forKey: "developerExtrasEnabled")

        // Subtle CSS polish for desktop App feel (prevent rubber-band overscroll)
        let desktopScript = WKUserScript(
            source: """
            document.documentElement.classList.add('mac-desktop-app');
            document.documentElement.style.overscrollBehavior = 'none';
            """,
            injectionTime: .atDocumentEnd,
            forMainFrameOnly: true
        )
        config.userContentController.addUserScript(desktopScript)

        webView = WKWebView(frame: window.contentView!.bounds, configuration: config)
        webView.autoresizingMask = [.width, .height]
        webView.uiDelegate = self
        webView.navigationDelegate = self
        webView.setValue(false, forKey: "drawsBackground")

        // Clean instant dark splash while local node server boots (~100ms)
        let splash = """
        <!doctype html><html><body style="margin:0;background:#0c0d11;color:#94a3b8;font-family:-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;letter-spacing:0.04em;">
        <div style="text-align:center;">
          <div style="font-size:18px;font-weight:600;color:#f1f5f9;margin-bottom:8px;">OpenEdmStudio</div>
          <div style="font-size:13px;">正在启动 24-bit 无损音频引擎…</div>
        </div></body></html>
        """
        webView.loadHTMLString(splash, baseURL: nil)

        window.contentView?.addSubview(webView)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: - Native Menu Bar
    private func setupMenuBar() {
        let mainMenu = NSMenu()

        // App Menu
        let appMenuItem = NSMenuItem()
        let appMenu = NSMenu(title: "OpenEdmStudio")
        appMenu.addItem(withTitle: "关于 OpenEdmStudio", action: #selector(showAbout), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "隐藏 OpenEdmStudio", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        let hideOthers = appMenu.addItem(withTitle: "隐藏其他", action: #selector(NSApplication.hideOtherApplications(_:)), keyEquivalent: "h")
        hideOthers.keyEquivalentModifierMask = [.command, .option]
        appMenu.addItem(withTitle: "全部显示", action: #selector(NSApplication.unhideAllApplications(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "退出 OpenEdmStudio", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        appMenuItem.submenu = appMenu
        mainMenu.addItem(appMenuItem)

        // File Menu
        let fileMenuItem = NSMenuItem()
        let fileMenu = NSMenu(title: "文件")
        let saveItem = fileMenu.addItem(withTitle: "保存配置", action: #selector(saveConfig), keyEquivalent: "s")
        saveItem.keyEquivalentModifierMask = [.command]
        fileMenu.addItem(.separator())
        let openExports = fileMenu.addItem(withTitle: "在 Finder 中打开导出目录", action: #selector(openExportsFolder), keyEquivalent: "e")
        openExports.keyEquivalentModifierMask = [.command, .shift]
        let openStems = fileMenu.addItem(withTitle: "在 Finder 中打开分轨目录", action: #selector(openStemsFolder), keyEquivalent: "s")
        openStems.keyEquivalentModifierMask = [.command, .shift]
        fileMenu.addItem(.separator())
        fileMenu.addItem(withTitle: "刷新界面", action: #selector(reloadStudio), keyEquivalent: "r")
        fileMenu.addItem(withTitle: "关闭窗口", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        fileMenuItem.submenu = fileMenu
        mainMenu.addItem(fileMenuItem)

        // Edit Menu (essential for Cmd+C/V/X/A/Z in WebView inputs & modals!)
        let editMenuItem = NSMenuItem()
        let editMenu = NSMenu(title: "编辑")
        editMenu.addItem(withTitle: "撤销", action: #selector(smartUndo(_:)), keyEquivalent: "z")
        let redo = editMenu.addItem(withTitle: "重做", action: #selector(smartRedo(_:)), keyEquivalent: "z")
        redo.keyEquivalentModifierMask = [.command, .shift]
        editMenu.addItem(.separator())
        editMenu.addItem(withTitle: "剪切", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        editMenu.addItem(withTitle: "拷贝", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        editMenu.addItem(withTitle: "粘贴", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        editMenu.addItem(withTitle: "全选", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editMenuItem.submenu = editMenu
        mainMenu.addItem(editMenuItem)

        // Playback Menu
        let playMenuItem = NSMenuItem()
        let playMenu = NSMenu(title: "播放与混音")
        playMenu.addItem(withTitle: "播放 / 停止", action: #selector(togglePlay), keyEquivalent: "p")
        playMenu.addItem(withTitle: "切换「仅听人声干声」", action: #selector(toggleSoloVocal), keyEquivalent: "l")
        playMenu.addItem(withTitle: "编译导出当前歌曲", action: #selector(triggerExport), keyEquivalent: "e")
        playMenuItem.submenu = playMenu
        mainMenu.addItem(playMenuItem)

        // Window Menu
        let winMenuItem = NSMenuItem()
        let winMenu = NSMenu(title: "窗口")
        winMenu.addItem(withTitle: "最小化", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        winMenu.addItem(withTitle: "缩放", action: #selector(NSWindow.performZoom(_:)), keyEquivalent: "")
        winMenu.addItem(.separator())
        let fs = winMenu.addItem(withTitle: "进入全屏", action: #selector(NSWindow.toggleFullScreen(_:)), keyEquivalent: "f")
        fs.keyEquivalentModifierMask = [.command, .control]
        winMenuItem.submenu = winMenu
        mainMenu.addItem(winMenuItem)

        NSApp.mainMenu = mainMenu
    }

    // MARK: - Menu Actions
    @objc private func showAbout() {
        let alert = NSAlert()
        alert.messageText = "OpenEdmStudio"
        alert.informativeText = "原生 macOS 多轨音频与超清母带工作站\n\n• 48 kHz 无损分轨混音 · 48k WAV / 96k & 192k 24-bit FLAC 母带导出（含升采样与空间精修）\n• 逐词 .lrc 实时同步歌词\n• 本地工作目录：\(projectDir)"
        alert.alertStyle = .informational
        alert.runModal()
    }

    @objc private func saveConfig() {
        webView?.evaluateJavaScript("document.getElementById('btn-save')?.click();", completionHandler: nil)
    }

    @objc private func smartUndo(_ sender: Any?) {
        performSmartHistoryAction(isRedo: false, sender: sender)
    }

    @objc private func smartRedo(_ sender: Any?) {
        performSmartHistoryAction(isRedo: true, sender: sender)
    }

    private func performSmartHistoryAction(isRedo: Bool, sender: Any?) {
        let nativeSelector = Selector((isRedo ? "redo:" : "undo:"))
        let fallbackButtonId = isRedo ? "btn-redo" : "btn-undo"

        // Sheets, panels, or native NSText responders always take native undo/redo.
        if let keyWin = NSApp.keyWindow, keyWin !== window {
            NSApp.sendAction(nativeSelector, to: nil, from: sender)
            return
        }
        if let fr = window?.firstResponder, fr is NSText {
            NSApp.sendAction(nativeSelector, to: nil, from: sender)
            return
        }
        guard let webView else {
            NSApp.sendAction(nativeSelector, to: nil, from: sender)
            return
        }

        let js = """
        (() => {
          let el = document.activeElement;
          while (el && el.shadowRoot && el.shadowRoot.activeElement) {
            el = el.shadowRoot.activeElement;
          }
          if (!el) return false;
          const tag = el.tagName.toLowerCase();
          if (tag === 'textarea' || tag === 'select' || el.isContentEditable) return true;
          if (tag === 'input') {
            const t = (el.getAttribute('type') || 'text').toLowerCase();
            return !['range', 'checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'color'].includes(t);
          }
          return false;
        })();
        """

        webView.evaluateJavaScript(js) { [weak self] result, error in
            guard let self else { return }
            if error != nil {
                NSApp.sendAction(nativeSelector, to: nil, from: nil)
                return
            }
            if let isEditable = result as? Bool, isEditable {
                NSApp.sendAction(nativeSelector, to: nil, from: nil)
            } else {
                self.webView?.evaluateJavaScript(
                    "document.getElementById('\(fallbackButtonId)')?.click();",
                    completionHandler: nil
                )
            }
        }
    }

    @objc private func openExportsFolder() {
        let dir = (projectDir as NSString).appendingPathComponent("exports")
        try? FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
        NSWorkspace.shared.open(URL(fileURLWithPath: dir))
    }

    @objc private func openStemsFolder() {
        let dir = (projectDir as NSString).appendingPathComponent("stems")
        NSWorkspace.shared.open(URL(fileURLWithPath: dir))
    }

    @objc private func reloadStudio() {
        webView.reloadFromOrigin()
    }

    @objc private func togglePlay() {
        webView.evaluateJavaScript("document.getElementById('btn-play')?.click();", completionHandler: nil)
    }

    @objc private func toggleSoloVocal() {
        webView.evaluateJavaScript("document.getElementById('btn-solo-vocal')?.click();", completionHandler: nil)
    }

    @objc private func triggerExport() {
        webView.evaluateJavaScript("document.getElementById('btn-compile')?.click();", completionHandler: nil)
    }

    private func showFatalAlert(title: String, message: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = message
        alert.alertStyle = .critical
        alert.runModal()
        NSApp.terminate(nil)
    }

    // MARK: - WKUIDelegate (Native File Picker + Alert / Confirm / Prompt)
    func webView(
        _ webView: WKWebView,
        runOpenPanelWith parameters: WKOpenPanelParameters,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping ([URL]?) -> Void
    ) {
        let panel = NSOpenPanel()
        panel.canChooseFiles = true
        panel.canChooseDirectories = parameters.allowsDirectories
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping () -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "OpenEdmStudio"
        alert.informativeText = message
        alert.addButton(withTitle: "好")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (Bool) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "确认操作"
        alert.informativeText = message
        alert.addButton(withTitle: "继续")
        alert.addButton(withTitle: "取消")
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn)
        }
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping (String?) -> Void
    ) {
        let alert = NSAlert()
        alert.messageText = "OpenEdmStudio"
        alert.informativeText = prompt
        let input = NSTextField(frame: NSRect(x: 0, y: 0, width: 320, height: 24))
        input.stringValue = defaultText ?? ""
        alert.accessoryView = input
        alert.addButton(withTitle: "确定")
        alert.addButton(withTitle: "取消")
        alert.window.initialFirstResponder = input
        alert.beginSheetModal(for: window) { resp in
            completionHandler(resp == .alertFirstButtonReturn ? input.stringValue : nil)
        }
    }

    // MARK: - WKNavigationDelegate + WKDownloadDelegate (Native Save / Export)
    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        preferences: WKWebpagePreferences,
        decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
    ) {
        if navigationAction.shouldPerformDownload {
            decisionHandler(.download, preferences)
            return
        }
        if let url = navigationAction.request.url,
           url.host == "127.0.0.1",
           url.path.hasPrefix("/exports/") {
            decisionHandler(.download, preferences)
            return
        }
        decisionHandler(.allow, preferences)
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(
        _ download: WKDownload,
        decideDestinationUsing response: URLResponse,
        suggestedFilename: String,
        completionHandler: @escaping (URL?) -> Void
    ) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.beginSheetModal(for: window) { [weak self] resp in
            guard resp == .OK, let dest = panel.url else {
                completionHandler(nil)
                return
            }
            if FileManager.default.fileExists(atPath: dest.path) {
                try? FileManager.default.removeItem(at: dest)
            }
            self?.downloadDestinations[ObjectIdentifier(download)] = dest
            completionHandler(dest)
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        let key = ObjectIdentifier(download)
        if let dest = downloadDestinations.removeValue(forKey: key) {
            NSWorkspace.shared.activateFileViewerSelecting([dest])
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloadDestinations.removeValue(forKey: ObjectIdentifier(download))
    }
}

// MARK: - Entry Point
@main
@MainActor
struct OpenEdmStudioMain {
    static let delegate = AppDelegate()
    static func main() {
        let app = NSApplication.shared
        app.setActivationPolicy(.regular)
        app.delegate = delegate
        app.run()
    }
}
