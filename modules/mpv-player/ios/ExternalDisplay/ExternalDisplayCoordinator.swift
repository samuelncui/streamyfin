#if os(iOS) && !targetEnvironment(macCatalyst)
import UIKit

/// The presented native player, which moves its video to the display and back.
protocol ExternalDisplayClient: AnyObject {
	/// The display's video host appeared, went away or changed size.
	func externalDisplayDidChange()
}

/// Owns the window on an external display, and hands its root view to the player as
/// the place for the video.
///
/// How the scene reaches the app depends on the SDK the app was built with, so both
/// paths end here:
/// - Built with the iOS 27 SDK and running on iOS 27, the scene connects only for the
///   scene accessory the player registers, and only while the player is presented
///   (`NativePlayerViewController.registerExternalDisplayAccessory`). Outside the
///   player the system mirrors the device.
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

	private init() {}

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

	func attach(_ client: ExternalDisplayClient) {
		self.client = client
		if scene == nil {
			scene = UIApplication.shared.connectedScenes
				.first { Self.isExternalDisplay($0) } as? UIWindowScene
		}
		updateWindow()
	}

	/// The player takes its video back before it lets go, so no frame is left on the
	/// display.
	func detach(_ client: ExternalDisplayClient) {
		guard self.client === client else { return }
		self.client = nil
		updateWindow()
	}

	// MARK: - The scene

	fileprivate func connect(_ scene: UIWindowScene) {
		self.scene = scene
		Logger.shared.log("External display connected (\(Self.describe(scene)))", type: "Info")
		updateWindow()
	}

	fileprivate func disconnect(_ scene: UIScene) {
		guard scene === self.scene else { return }
		self.scene = nil
		Logger.shared.log("External display disconnected", type: "Info")
		updateWindow()
	}

	fileprivate func hostDidLayout() {
		guard let client else {
			// The player went without detaching (it was never presented): the
			// display goes back to mirroring.
			updateWindow()
			return
		}
		client.externalDisplayDidChange()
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
		client?.externalDisplayDidChange()
	}

	private static func describe(_ scene: UIWindowScene) -> String {
		let size = scene.coordinateSpace.bounds.size
		return "\(Int(size.width))x\(Int(size.height)) pt at \(scene.traitCollection.displayScale)x"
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
