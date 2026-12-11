#if os(iOS) && !targetEnvironment(macCatalyst)
import UIKit
import os

/// The presented native player, which shows the video where the coordinator says.
protocol ExternalDisplayClient: AnyObject {
	/// The scene the player is in, once its view is in a window.
	var deviceScene: UIWindowScene? { get }
	/// Applies the policy's answer: where the video goes, whether picture in picture
	/// may exist, what the controls show, and a pause when `pausesPlayback` turns on.
	/// Also called again with the same answer when the display's window lays out.
	func applyExternalDisplay(_ output: ExternalDisplayPolicy.Output, previous: ExternalDisplayPolicy.Output)
}

/// Owns the window on an external display and the state the player shows from:
/// the inputs and the mode of `ExternalDisplayPolicy`. The player reports what
/// only it knows (picture in picture, playback starting) and applies the output.
///
/// How the scene reaches the app depends on the SDK the app was built with, so both
/// paths end here:
/// - Built with the iOS 27 SDK and running on iOS 27, the scene connects only for the
///   scene accessory the player registers, and only while the player is presented
///   (`NativePlayerViewController.registerExternalDisplayAccessory`). Outside the
///   player the system mirrors the device. Leaving the app disconnects it too, and
///   coming back connects it again.
/// - On iOS 26 and earlier the scene comes from the Info.plist role that
///   `plugins/withExternalDisplayScene.ts` writes, and stays connected as long as the
///   display is plugged in. A scene with no window leaves the display mirrored, so the
///   window exists only while a player is attached.
///
/// Main thread only, as UIKit's scene callbacks are.
final class ExternalDisplayCoordinator {
	static let shared = ExternalDisplayCoordinator()

	private weak var scene: UIWindowScene?
	private var window: UIWindow?
	private weak var client: ExternalDisplayClient?

	private var mode = ExternalDisplayPolicy.Mode.device
	private var inputs = ExternalDisplayPolicy.Inputs()
	private(set) var output = ExternalDisplayPolicy.Output.device

	/// Every line carries a sequence number and the uptime, and goes to the
	/// system log too: the app's own log is written late in the background and
	/// keeps whole seconds only, and the order of these events is the evidence.
	private var sequence = 0
	private static let systemLog = os.Logger(
		subsystem: Bundle.main.bundleIdentifier ?? "streamyfin", category: "ExternalDisplay")

	private init() {
		let center = NotificationCenter.default
		let deviceSceneEvents: [(Notification.Name, String)] = [
			(UIScene.willDeactivateNotification, "device will deactivate"),
			(UIScene.didActivateNotification, "device did activate"),
			(UIScene.didEnterBackgroundNotification, "device did enter background"),
			(UIScene.willEnterForegroundNotification, "device will enter foreground"),
		]
		for (name, description) in deviceSceneEvents {
			center.addObserver(forName: name, object: nil, queue: .main) { [weak self] notification in
				self?.deviceSceneChanged(notification, name: name, description: description)
			}
		}
	}

	/// Where the video goes: the root view of the display's window. Nil when there is no
	/// display, or no player to show on it.
	var videoHost: UIView? { window?.rootViewController?.view }

	static func isExternalDisplay(_ scene: UIScene) -> Bool {
		ExternalDisplayPolicy.isExternalDisplayRole(scene.session.role.rawValue)
	}

	/// The app's own window scenes, the display's left out. Lookups that start from no
	/// view would otherwise land on the display's scene while it is connected.
	static func applicationWindowScenes() -> [UIWindowScene] {
		UIApplication.shared.connectedScenes
			.compactMap { $0 as? UIWindowScene }
			.filter { !isExternalDisplay($0) }
	}

	// MARK: - The player

	/// A new player starts from the device: the display takes the session once its
	/// scene is there.
	func attach(_ client: ExternalDisplayClient) {
		self.client = client
		if scene == nil {
			scene = UIApplication.shared.connectedScenes
				.first { Self.isExternalDisplay($0) } as? UIWindowScene
		}
		mode = .device
		inputs = ExternalDisplayPolicy.Inputs(
			displayConnected: false,
			device: Self.deviceState(UIApplication.shared.applicationState),
			pictureInPictureActive: false
		)
		output = .device
		updateWindow()
		update(.changed, "player attached")
	}

	/// The player takes its video back before it lets go, so no frame is left on the
	/// display.
	func detach(_ client: ExternalDisplayClient) {
		guard self.client === client else { return }
		let previous = output
		mode = .device
		output = .device
		log("player detached")
		client.applyExternalDisplay(output, previous: previous)
		self.client = nil
		updateWindow()
	}

	func pictureInPictureDidChange(_ active: Bool) {
		guard client != nil, inputs.pictureInPictureActive != active else { return }
		inputs.pictureInPictureActive = active
		update(.changed, "picture in picture \(active ? "started" : "stopped")")
	}

	func playbackDidStart() {
		guard client != nil else { return }
		update(.playStarted, "playback started")
	}

	// MARK: - The scenes

	fileprivate func connect(_ scene: UIWindowScene) {
		self.scene = scene
		updateWindow()
		update(.changed, "display connected (\(Self.describe(scene)))")
	}

	fileprivate func disconnect(_ scene: UIScene) {
		guard scene === self.scene else { return }
		self.scene = nil
		updateWindow()
		update(.displayDisconnected, "display disconnected")
	}

	private func deviceSceneChanged(_ notification: Notification, name: Notification.Name, description: String) {
		guard client != nil,
			let scene = notification.object as? UIWindowScene,
			!Self.isExternalDisplay(scene),
			client?.deviceScene.map({ $0 === scene }) ?? true
		else { return }
		// Taken from the announcement, not read from the scene: the display's
		// scene can go before the device's state reads inactive.
		switch name {
		case UIScene.willDeactivateNotification, UIScene.willEnterForegroundNotification:
			inputs.device = .inactive
		case UIScene.didEnterBackgroundNotification: inputs.device = .background
		case UIScene.didActivateNotification: inputs.device = .active
		default: break
		}
		update(.changed, description)
	}

	fileprivate func hostDidLayout() {
		guard let client else {
			// The player went without detaching (it was never presented): the
			// display goes back to mirroring.
			updateWindow()
			return
		}
		client.applyExternalDisplay(output, previous: output)
	}

	// MARK: - State

	private func update(_ event: ExternalDisplayPolicy.Event, _ description: String) {
		guard let client else {
			log(description)
			return
		}
		inputs.displayConnected = videoHost != nil
		mode = ExternalDisplayPolicy.nextMode(mode, inputs: inputs, event: event)
		let previous = output
		output = ExternalDisplayPolicy.output(mode: mode, inputs: inputs)
		log(description)
		client.applyExternalDisplay(output, previous: previous)
	}

	private func updateWindow() {
		let target = client == nil ? nil : scene
		if let window, target == nil || window.windowScene !== target {
			window.isHidden = true
			self.window = nil
		}
		if window == nil, let target {
			let host = ExternalDisplayHostViewController()
			host.onLayout = { [weak self] in self?.hostDidLayout() }
			let window = UIWindow(windowScene: target)
			window.backgroundColor = .black
			window.rootViewController = host
			window.isHidden = false
			self.window = window
		}
	}

	// MARK: - Log

	private func log(_ event: String) {
		sequence += 1
		let uptime = String(format: "%.3f", ProcessInfo.processInfo.systemUptime)
		let scene = client?.deviceScene.map { Self.describe($0.activationState) } ?? "none"
		let sessions = UIApplication.shared.openSessions
			.map { Self.describe($0.role) }
			.sorted()
			.joined(separator: ",")
		// Without a player the inputs and the output are the last player's.
		let state = client == nil
			? "no player"
			: "in display=\(inputs.displayConnected) device=\(inputs.device.rawValue)"
				+ " pip=\(inputs.pictureInPictureActive)"
				+ " | mode=\(mode.rawValue) video=\(output.placement.rawValue)"
				+ " pipAllowed=\(output.allowsPictureInPicture) pause=\(output.pausesPlayback)"
		let line = "External display #\(sequence) @\(uptime)s: \(event)"
			+ " | scene=\(scene) screens=\(Self.screenCount) sessions=[\(sessions)] | \(state)"
		Logger.shared.log(line, type: "Info")
		Self.systemLog.notice("\(line, privacy: .public)")
	}

	/// The displays the device drives, the scene system aside: whether a display
	/// is still plugged in while its scene is gone. Deprecated since iOS 16, read
	/// for the log only.
	private static var screenCount: Int { UIScreen.screens.count }

	private static func describe(_ scene: UIWindowScene) -> String {
		let size = scene.coordinateSpace.bounds.size
		return "\(Int(size.width))x\(Int(size.height)) pt at \(scene.traitCollection.displayScale)x"
	}

	private static func deviceState(_ state: UIApplication.State) -> ExternalDisplayPolicy.DeviceState {
		switch state {
		case .active: return .active
		case .inactive: return .inactive
		case .background: return .background
		@unknown default: return .inactive
		}
	}

	private static func describe(_ state: UIScene.ActivationState) -> String {
		switch state {
		case .unattached: return "unattached"
		case .foregroundActive: return "foregroundActive"
		case .foregroundInactive: return "foregroundInactive"
		case .background: return "background"
		@unknown default: return "unknown"
		}
	}

	private static func describe(_ role: UISceneSession.Role) -> String {
		switch role.rawValue {
		case "UIWindowSceneSessionRoleApplication": return "app"
		case let raw where ExternalDisplayPolicy.isExternalDisplayRole(raw): return "display"
		case let raw: return raw
		}
	}
}

/// A black root view for the display's window; the player puts its video container in
/// it. Its layout reaches the player, so the video follows a display that changes mode.
private final class ExternalDisplayHostViewController: UIViewController {
	var onLayout: (() -> Void)?

	override func viewDidLoad() {
		super.viewDidLoad()
		view.backgroundColor = .black
	}

	override func viewDidLayoutSubviews() {
		super.viewDidLayoutSubviews()
		onLayout?()
	}
}

/// The delegate of the external display's scene, for both paths above. Its Objective-C
/// name is the one the Info.plist role names; it sits in this file so the linker keeps
/// it along with the coordinator.
@objc(StreamyfinExternalDisplaySceneDelegate)
final class ExternalDisplaySceneDelegate: UIResponder, UIWindowSceneDelegate {
	/// What `plugins/withExternalDisplayScene.ts` writes into the Info.plist role.
	static let objcName = "StreamyfinExternalDisplaySceneDelegate"
	static let configurationName = "External Display"

	func scene(
		_ scene: UIScene,
		willConnectTo session: UISceneSession,
		options connectionOptions: UIScene.ConnectionOptions
	) {
		guard let windowScene = scene as? UIWindowScene,
			ExternalDisplayCoordinator.isExternalDisplay(windowScene)
		else { return }
		ExternalDisplayCoordinator.shared.connect(windowScene)
	}

	func sceneDidDisconnect(_ scene: UIScene) {
		ExternalDisplayCoordinator.shared.disconnect(scene)
	}
}
#endif
