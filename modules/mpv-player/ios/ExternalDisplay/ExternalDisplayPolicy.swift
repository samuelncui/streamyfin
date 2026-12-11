import Foundation

/// The rules for playing on an external display (a monitor or TV on a USB-C or
/// HDMI cable, a dock, AR glasses, an AirPlay receiver used as a second screen):
/// the video goes to the display and the device keeps the controls.
///
/// One function computes everything the player shows from a few inputs and a
/// single remembered fact, the mode. Where the video sits, whether picture in
/// picture may exist and whether playback has to stop all come from the same
/// answer, so no two of them can disagree about the device's state.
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

	/// Who the playback belongs to. `displaySession` holds from the moment the
	/// display shows the video until the user is back on the device: the display
	/// unplugged in front of them, or playback started again with no display.
	/// Leaving the app also takes the display's scene away (iOS mirrors the next
	/// app there), and the mode is what tells that apart from an unplug.
	enum Mode: String {
		case device
		case displaySession
	}

	enum Placement: String {
		case device
		case display
		/// In no window: the display's scene is gone but the session is still
		/// the display's, so the video does not show up on the device.
		case none
	}

	struct Inputs: Equatable {
		/// The display's scene is connected and has a window for the video.
		var displayConnected = false
		/// The scene the player is in is foreground active.
		var deviceActive = true
		var pictureInPictureActive = false
	}

	enum Event: String {
		/// Any input changed.
		case changed
		/// The display's scene went away. `inputs.displayConnected` is already false.
		case displayDisconnected
		/// Playback started.
		case playStarted
	}

	struct Output: Equatable {
		let placement: Placement
		/// Playback must stop: the session is the display's and nothing shows it.
		let pausesPlayback: Bool
		/// The device stands in for the display: the controls stay up and say
		/// where the video is.
		let showsIndicator: Bool

		/// A picture in picture controller exists only for a video in the
		/// device's window. Without one, the system has nothing to start on its
		/// own, early or late, and the button has nothing to start either.
		var allowsPictureInPicture: Bool { placement == .device }

		static let device = Output(placement: .device, pausesPlayback: false, showsIndicator: false)
	}

	static func nextMode(_ mode: Mode, inputs: Inputs, event: Event) -> Mode {
		if inputs.displayConnected && !inputs.pictureInPictureActive {
			return .displaySession
		}
		switch event {
		case .displayDisconnected where inputs.deviceActive:
			// The app was in front of the user: the display was unplugged.
			return .device
		case .playStarted where !inputs.displayConnected:
			return .device
		default:
			return mode
		}
	}

	static func output(mode: Mode, inputs: Inputs) -> Output {
		let placement: Placement
		if inputs.pictureInPictureActive {
			placement = .device
		} else if inputs.displayConnected {
			placement = .display
		} else {
			placement = mode == .device ? .device : .none
		}
		return Output(
			placement: placement,
			pausesPlayback: mode == .displaySession && !inputs.displayConnected,
			showsIndicator: mode == .displaySession
		)
	}
}
