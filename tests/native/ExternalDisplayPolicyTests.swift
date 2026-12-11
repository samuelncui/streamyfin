import Foundation

/// The external display rules of the native iOS player
/// (modules/mpv-player/ios/ExternalDisplay/ExternalDisplayPolicy.swift), played
/// through as the event sequences a device goes through: the video goes to the
/// display and the device keeps the controls, an unplug in front of the user
/// brings it back to the device, and leaving the app or locking the device and
/// losing the display stops playback without ever showing the video on the device
/// or offering picture in picture. A display that drops and comes back while
/// plugging in never pauses.
@main
enum ExternalDisplayPolicyTests {
	typealias Policy = ExternalDisplayPolicy

	static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
		precondition(condition, message())
	}

	/// The player as the coordinator drives it: inputs change, then one event.
	struct Player {
		var mode = Policy.Mode.device
		var inputs = Policy.Inputs()
		var output: Policy.Output { Policy.output(mode: mode, inputs: inputs) }

		mutating func send(_ event: Policy.Event = .changed) {
			mode = Policy.nextMode(mode, inputs: inputs, event: event)
		}

		mutating func connect() {
			inputs.displayConnected = true
			send()
		}

		mutating func disconnect() {
			inputs.displayConnected = false
			send(.displayDisconnected)
		}

		mutating func setDevice(_ state: Policy.DeviceState) {
			inputs.device = state
			send()
		}

		mutating func setPictureInPicture(_ active: Bool) {
			inputs.pictureInPictureActive = active
			send()
		}
	}

	static func main() {
		roles()
		noDisplay()
		unplugInFront()
		leavingTheApp()
		unpluggedWhileAway()
		unpluggedUnderAnOverlay()
		locked()
		plugInBounce()
		pictureInPictureFirst()
		pictureInPictureDuringTheSession()
		print("ExternalDisplayPolicyTests passed")
	}

	static func roles() {
		expect(
			Policy.isExternalDisplayRole("UIWindowSceneSessionRoleExternalDisplayNonInteractive"),
			"the non-interactive role is an external display")
		expect(
			Policy.isExternalDisplayRole("UIWindowSceneSessionRoleExternalDisplay"),
			"the role iOS 13 to 15 used is an external display")
		expect(
			!Policy.isExternalDisplayRole("UIWindowSceneSessionRoleApplication"),
			"the app's own scene is not")
	}

	static func noDisplay() {
		var player = Player()
		player.send()
		expect(player.output == .device, "without a display the player is as before")
		expect(player.output.allowsPictureInPicture, "picture in picture is offered")

		player.send(.playStarted)
		expect(player.output == .device, "playing changes nothing")

		player.setDevice(.inactive)
		expect(player.output.allowsPictureInPicture, "leaving the app keeps picture in picture, which starts then")
		player.setDevice(.background)
		expect(!player.output.pausesPlayback, "and playback goes on")
	}

	static func unplugInFront() {
		var player = Player()
		player.connect()
		expect(player.output.placement == .display, "a connected display shows the video")
		expect(!player.output.allowsPictureInPicture, "no picture in picture while the display has the video")
		expect(player.output.showsIndicator, "the device says where the video is")
		expect(!player.output.pausesPlayback, "the display plays")

		player.disconnect()
		expect(player.output == .device, "unplugged in front of the user, the video comes back to the device")
	}

	static func leavingTheApp() {
		var player = Player()
		player.connect()

		// iOS takes the display's scene once the app is no longer active, just
		// before the app reaches the background.
		player.setDevice(.inactive)
		expect(player.output.placement == .display, "inactive with the display still there, it keeps playing")
		player.disconnect()
		expect(player.output.placement == .none, "the video shows nowhere, not on the device")
		expect(!player.output.allowsPictureInPicture, "and nothing can start picture in picture")
		expect(player.output.showsIndicator, "the session is still the display's")
		player.setDevice(.background)
		expect(player.output.pausesPlayback, "in the background, playback stops")
		expect(!player.output.allowsPictureInPicture, "still with no picture in picture")

		// Back in the app: the display's scene comes back after the device is active.
		player.setDevice(.inactive)
		expect(player.output.placement == .none, "on the way back, nothing on the device")
		player.setDevice(.active)
		expect(player.output.placement == .none, "active again before the display is back, still nothing on the device")
		expect(!player.output.allowsPictureInPicture, "and still no picture in picture")
		player.connect()
		expect(player.output.placement == .display, "the video is back on the display")
		expect(!player.output.pausesPlayback, "the display may play again")
	}

	static func unpluggedWhileAway() {
		var player = Player()
		player.connect()
		player.setDevice(.inactive)
		player.disconnect()
		player.setDevice(.background)

		// Unplugged while away: back in the app there is no display to return.
		player.setDevice(.inactive)
		player.setDevice(.active)
		expect(player.output.placement == .none, "back with no display, the device stays black")
		expect(player.output.pausesPlayback, "and paused")

		player.send(.playStarted)
		expect(player.output == .device, "playing again brings the video to the device")
	}

	/// Control Center or a system alert over the app: the device is inactive
	/// without leaving it.
	static func unpluggedUnderAnOverlay() {
		var player = Player()
		player.connect()
		player.setDevice(.inactive)
		player.disconnect()
		expect(player.output.placement == .none, "unplugged under an overlay, nothing on the device")
		expect(!player.output.pausesPlayback, "not paused yet: the display may be coming back")
		player.setDevice(.active)
		expect(player.output.pausesPlayback, "the overlay gone and no display, playback stops")
		expect(player.output.placement == .none, "and the device stays black")
	}

	static func locked() {
		var player = Player()
		player.connect()
		player.setDevice(.inactive)
		player.setDevice(.background)
		expect(player.output.placement == .display, "locked, the display keeps playing")
		expect(!player.output.allowsPictureInPicture, "with no picture in picture")

		player.disconnect()
		expect(player.output.pausesPlayback, "unplugged while locked, playback stops")

		// Play from the lock screen with no display.
		player.send(.playStarted)
		expect(player.output == .device, "the lock screen's play hands the playback back to the device")
	}

	/// Plugging in, iOS connects the display's scene, drops it and connects it
	/// again within about 100 ms.
	static func plugInBounce() {
		var player = Player()
		player.connect()
		player.disconnect()
		expect(player.output == .device, "in front of the user the drop reads as an unplug")
		player.connect()
		expect(player.output.placement == .display, "and the video goes back to the display")

		var covered = Player()
		covered.setDevice(.inactive)
		covered.connect()
		covered.disconnect()
		expect(!covered.output.pausesPlayback, "under an overlay the drop does not pause")
		expect(covered.output.placement == .none, "nor show the video on the device")
		covered.connect()
		expect(covered.output.placement == .display, "the display has it again")
		expect(!covered.output.pausesPlayback, "still playing")
	}

	static func pictureInPictureFirst() {
		var player = Player()
		player.setPictureInPicture(true)
		player.connect()
		expect(player.output.placement == .device, "picture in picture keeps the video while it is up")
		expect(player.mode == .device, "and the display has no session yet")

		player.setPictureInPicture(false)
		expect(player.output.placement == .display, "closed, the video goes to the display")
		expect(player.mode == .displaySession, "which now has the session")
	}

	/// Picture in picture can be on its way up as the display connects; once it
	/// is up, the user watches on the device.
	static func pictureInPictureDuringTheSession() {
		var player = Player()
		player.connect()
		player.setPictureInPicture(true)
		expect(player.mode == .device, "the window on the device takes the session")
		expect(player.output.placement == .device, "with the video")
		player.setDevice(.inactive)
		player.disconnect()
		player.setDevice(.background)
		expect(!player.output.pausesPlayback, "losing the display does not pause the window")
		expect(!player.output.showsIndicator, "nor say the display has it")
	}
}
