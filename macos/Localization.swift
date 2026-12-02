import AppKit
import Foundation

/// UI language choice stored in UserDefaults under "language".
enum AppLanguage: String, CaseIterable, Identifiable {
    case system, chinese, english

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system: tr("跟随系统", "System")
        case .chinese: "中文"
        case .english: "English"
        }
    }

    /// Whether this choice shows English text.
    var usesEnglish: Bool {
        switch self {
        case .chinese: false
        case .english: true
        case .system: !(Locale.preferredLanguages.first ?? "").lowercased().hasPrefix("zh")
        }
    }
}

private let antigravityPhrases: [String: String] = [
    "已停止": "Stopped",
    "正在取消": "Canceling",
    "任务进行中": "Running",
    "当前空闲": "Idle",
    "最近一次请求": "Latest request",
    "任务状态未知": "Status unknown",
    "任务进行中 · 等待用量": "Running · waiting for usage",
    "上次": "Last",
    "Antigravity 对话": "Antigravity conversation",
]

/// Light / dark appearance choice stored in UserDefaults under "theme".
/// "system" follows macOS, including its automatic light/dark switching.
enum AppTheme: String, CaseIterable, Identifiable {
    case system, light, dark

    var id: String { rawValue }

    var title: String {
        switch self {
        case .system: tr("跟随系统", "System")
        case .light: tr("浅色", "Light")
        case .dark: tr("深色", "Dark")
        }
    }

    /// nil lets every window follow the system appearance.
    var appearance: NSAppearance? {
        switch self {
        case .system: nil
        case .light: NSAppearance(named: .aqua)
        case .dark: NSAppearance(named: .darkAqua)
        }
    }
}

enum Localization {
    static let defaultsKey = "language"

    /// Resolved once at launch and updated by MeterPreferences.setLanguage.
    static var isEnglish: Bool = (UserDefaults.standard.string(forKey: defaultsKey)
        .flatMap(AppLanguage.init(rawValue:)) ?? .system).usesEnglish

    /// Fixed phrases produced by the meters, which stay Chinese internally.
    static func monitorText(_ text: String) -> String {
        guard isEnglish else { return text }
        if text == "其他工作区" { return "Other workspace" }
        if let phrase = antigravityPhrases[text] { return phrase }
        if text.hasPrefix("对话 · ") { return "Conversation · " + String(text.dropFirst("对话 · ".count)) }
        return text
    }
}

/// Picks the Chinese or English string for the current UI language.
func tr(_ chinese: String, _ english: String) -> String {
    Localization.isEnglish ? english : chinese
}
