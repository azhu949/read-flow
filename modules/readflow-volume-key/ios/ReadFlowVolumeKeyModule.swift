import AVFoundation
import ExpoModulesCore
import MediaPlayer
import UIKit

private let volumeKeyEvent = "onVolumeKey"

private struct AudioSessionConfig {
  let category: AVAudioSession.Category
  let mode: AVAudioSession.Mode
  let options: AVAudioSession.CategoryOptions
}

public class ReadFlowVolumeKeyModule: Module {
  fileprivate static var activeView: VolumeKeyVolumeView?
  private static var sessionSnapshot: AudioSessionConfig?
  private static var appliedConfig: AudioSessionConfig?
  private static var didChangeCategory = false
  private static var didActivateSession = false
  private var lifecycleObservers: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("ReadFlowVolumeKey")

    Events(volumeKeyEvent)

    OnCreate {
      self.registerLifecycleObservers()
    }

    AsyncFunction("start") { [weak self] in
      guard let self else { return }
      self.startListening()
    }
    .runOnQueue(.main)

    AsyncFunction("stop") { [weak self] (keepSessionActive: Bool) in
      guard let self else { return }
      self.stopListening(keepSessionActive: keepSessionActive)
    }
    .runOnQueue(.main)

    OnDestroy {
      self.unregisterLifecycleObservers()
      DispatchQueue.main.async {
        ReadFlowVolumeKeyModule.stopActiveView()
        ReadFlowVolumeKeyModule.releaseAudioSession()
      }
    }
  }

  private func startListening() {
    ReadFlowVolumeKeyModule.stopActiveView()

    guard let window = ReadFlowVolumeKeyModule.activeWindow() else {
      return
    }

    guard ReadFlowVolumeKeyModule.configureAudioSessionIfNeeded() else {
      return
    }

    let view = VolumeKeyVolumeView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
    view.alpha = 0.01
    view.isUserInteractionEnabled = false
    view.accessibilityElementsHidden = true
    view.onTurn = { [weak self] direction in
      self?.sendEvent(volumeKeyEvent, ["direction": direction])
    }
    window.insertSubview(view, at: 0)
    view.layoutIfNeeded()
    view.beginListeningIfPossible()
    ReadFlowVolumeKeyModule.activeView = view
  }

  private func stopListening(keepSessionActive: Bool) {
    ReadFlowVolumeKeyModule.stopActiveView()

    if !keepSessionActive {
      ReadFlowVolumeKeyModule.releaseAudioSession()
    }
  }

  fileprivate static func stopActiveView() {
    guard let view = activeView else {
      return
    }

    activeView = nil
    view.stopListening()
    view.removeFromSuperview()
  }

  /**
   * 记录并校验共享音频会话的配置：仅在当前为系统默认 soloAmbient 时切到可混音的 ambient，
   * 不改写 expo-audio 等模块已配置的类别；停止时只有配置未被外部改写且无其他播放时才停用会话。
   */
  private static func configureAudioSessionIfNeeded() -> Bool {
    if sessionSnapshot != nil {
      return true
    }

    let audio = AVAudioSession.sharedInstance()
    let previous = AudioSessionConfig(
      category: audio.category,
      mode: audio.mode,
      options: audio.categoryOptions
    )
    var applied = previous
    var changedCategory = false

    if previous.category == .soloAmbient {
      do {
        try audio.setCategory(.ambient, mode: .default, options: [])
        applied = AudioSessionConfig(category: .ambient, mode: .default, options: [])
        changedCategory = true
      } catch {
        applied = previous
      }
    }

    do {
      try audio.setActive(true)
    } catch {
      if changedCategory {
        try? audio.setCategory(previous.category, mode: previous.mode, options: previous.options)
      }
      return false
    }

    sessionSnapshot = previous
    appliedConfig = applied
    didChangeCategory = changedCategory
    didActivateSession = true
    return true
  }

  private static func releaseAudioSession() {
    guard let previous = sessionSnapshot else {
      return
    }

    let audio = AVAudioSession.sharedInstance()
    let applied = appliedConfig
    let configStillOurs: Bool
    if let applied = applied {
      configStillOurs = audio.category == applied.category && audio.mode == applied.mode && audio.categoryOptions == applied.options
    } else {
      configStillOurs = false
    }

    sessionSnapshot = nil
    appliedConfig = nil
    let changedCategory = didChangeCategory
    didChangeCategory = false
    let wasActivated = didActivateSession
    didActivateSession = false

    // 会话配置已被其他模块改写或仍有外部音频播放时，不覆盖配置也不停用会话
    guard configStillOurs, !audio.isOtherAudioPlaying else {
      return
    }

    if wasActivated {
      try? audio.setActive(false, options: .notifyOthersOnDeactivation)
    }

    if changedCategory {
      try? audio.setCategory(previous.category, mode: previous.mode, options: previous.options)
    }
  }

  private func registerLifecycleObservers() {
    let center = NotificationCenter.default
    let names: [Notification.Name] = [
      UIApplication.willTerminateNotification,
      UIApplication.didEnterBackgroundNotification,
    ]

    lifecycleObservers = names.map { name in
      center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        self?.stopListening(keepSessionActive: false)
      }
    }
  }

  private func unregisterLifecycleObservers() {
    let center = NotificationCenter.default
    lifecycleObservers.forEach { center.removeObserver($0) }
    lifecycleObservers.removeAll()
  }

  private static func activeWindow() -> UIWindow? {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let windows = scenes.flatMap { $0.windows }

    return windows.first(where: { $0.isKeyWindow }) ?? windows.first
  }
}

private final class VolumeKeyVolumeView: MPVolumeView {
  var onTurn: ((Int) -> Void)?

  private var observation: NSKeyValueObservation?
  private var originalVolume: Float?
  private var referenceVolume: Float = 0.5
  private var lastTurnUptime: TimeInterval = 0

  private var slider: UISlider? {
    subviews.compactMap { $0 as? UISlider }.first
  }

  deinit {
    observation?.invalidate()
    restoreOriginalVolume()
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()

    if window == nil {
      stopListening()
    } else {
      beginListeningIfPossible()
    }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    beginListeningIfPossible()
  }

  func beginListeningIfPossible() {
    guard window != nil, observation == nil, slider != nil else {
      return
    }

    let audio = AVAudioSession.sharedInstance()
    originalVolume = audio.outputVolume
    // 在音量档位两端各留一档，保证加、减按键都能触发变化
    referenceVolume = min(max(audio.outputVolume, 1.0 / 16.0), 15.0 / 16.0)
    observation = audio.observe(\.outputVolume, options: [.new]) { [weak self] _, change in
      guard let level = change.newValue else {
        return
      }

      Task { @MainActor in
        self?.volumeChanged(level)
      }
    }

    if let original = originalVolume, original != referenceVolume {
      setVolumeLevel(referenceVolume)
    }
  }

  private func volumeChanged(_ level: Float) {
    guard originalVolume != nil, abs(level - referenceVolume) > 0.005 else {
      return
    }

    setVolumeLevel(referenceVolume)

    // iOS 公共 API 无法区分硬件按键与其他来源的音量变化，用短间隔节流避免连续拖动重复翻页
    let now = ProcessInfo.processInfo.systemUptime

    if now - lastTurnUptime < 0.15 {
      return
    }

    lastTurnUptime = now
    // 音量减键：下一页（1）；音量加键：上一页（-1）
    onTurn?(level < referenceVolume ? 1 : -1)
  }

  private func setVolumeLevel(_ level: Float) {
    slider?.setValue(level, animated: false)
    slider?.sendActions(for: .valueChanged)
    slider?.sendActions(for: .touchUpInside)
  }

  func stopListening() {
    observation?.invalidate()
    observation = nil
    restoreOriginalVolume()
  }

  private func restoreOriginalVolume() {
    guard let level = originalVolume else {
      return
    }

    originalVolume = nil
    let audio = AVAudioSession.sharedInstance()

    if abs(audio.outputVolume - level) > 0.005 {
      setVolumeLevel(level)
    }
  }
}
