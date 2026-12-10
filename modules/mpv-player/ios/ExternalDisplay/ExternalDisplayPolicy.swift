import Foundation

/// The rules for playing on an external display (a monitor or TV on a USB-C or
/// HDMI cable, a dock, AR glasses, an AirPlay receiver used as a second screen):
/// the video goes to the display and the device keeps the controls.
///
/// Kept free of UIKit so `scripts/ios/test-external-display-policy.sh` can run
/// it on macOS. The reasons, with sources, are in
/// `.claude/learned-facts/external-display-needs-scene-accessory.md`.
enum ExternalDisplayPolicy {
	/// The scene roles iOS gives an external display. The interactive one is the
	/// name iOS 13 to 15 used, read by its raw value so no deprecated symbol is
	/// spelled out.
	static let sceneRoleRawValues: Set<String> = [
		"UIWindowSceneSessionRoleExternalDisplayNonInteractive",
		"UIWindowSceneSessionRoleExternalDisplay",
	]

	static func isExternalDisplayRole(_ rawValue: String) -> Bool {
		sceneRoleRawValues.contains(rawValue)
	}

	/// Whether the video moves to the display. Only a player that draws the video
	/// itself has any (a Cast engine has none), and picture in picture owns the
	/// video while it is up.
	static func showsVideoExternally(
		displayAvailable: Bool,
		rendersLocally: Bool,
		pictureInPictureActive: Bool
	) -> Bool {
		displayAvailable && rendersLocally && !pictureInPictureActive
	}

	/// The device is the remote while the display shows the video, so its
	/// controls stay up, as VLC keeps them.
	static func allowsHidingControls(videoOnExternalDisplay: Bool) -> Bool {
		!videoOnExternalDisplay
	}

	/// A display lost while the device is locked or the app is in the background
	/// would leave playback running with nothing to watch, so it pauses. In the
	/// foreground the video simply comes back to the device. A reconnect never
	/// resumes playback on its own.
	static func pausesOnDisplayLoss(
		wasOnExternalDisplay: Bool,
		isOnExternalDisplay: Bool,
		appInBackground: Bool,
		pictureInPictureActive: Bool
	) -> Bool {
		wasOnExternalDisplay && !isOnExternalDisplay && appInBackground && !pictureInPictureActive
	}
}

/// Automatic picture in picture starts as the app leaves the foreground, and
/// would pull the video off the display. It stays off from the moment the video
/// is on a display until the app is active again without one: leaving the app
/// can disconnect the display's scene before the app is in the background, and
/// turning automatic start back on in between would let the system start it.
/// Starting picture in picture by hand is not affected.
struct AutomaticPictureInPictureGate {
	private(set) var suppressed = false

	mutating func update(videoOnExternalDisplay: Bool, appActive: Bool) {
		if videoOnExternalDisplay {
			suppressed = true
		} else if appActive {
			suppressed = false
		}
	}

	func allowsAutomaticStart(requested: Bool) -> Bool {
		requested && !suppressed
	}
}
