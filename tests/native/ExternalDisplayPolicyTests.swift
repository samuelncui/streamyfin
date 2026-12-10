import Foundation

/// The external display rules of the native iOS player
/// (modules/mpv-player/ios/ExternalDisplay/ExternalDisplayPolicy.swift): the video
/// goes to the display and the device keeps the controls, a display lost while the
/// device is locked pauses, and automatic picture in picture stays off while the
/// display shows the video, through the app switch that can drop the display's
/// scene before the app is in the background.
@main
enum ExternalDisplayPolicyTests {
	static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
		precondition(condition, message())
	}

	static func main() {
		roles()
		whereTheVideoGoes()
		controls()
		displayLoss()
		automaticPictureInPicture()
		print("ExternalDisplayPolicyTests passed")
	}

	static func roles() {
		expect(
			ExternalDisplayPolicy.isExternalDisplayRole("UIWindowSceneSessionRoleExternalDisplayNonInteractive"),
			"the non-interactive role is an external display")
		expect(
			ExternalDisplayPolicy.isExternalDisplayRole("UIWindowSceneSessionRoleExternalDisplay"),
			"the role iOS 13 to 15 used is an external display")
		expect(
			!ExternalDisplayPolicy.isExternalDisplayRole("UIWindowSceneSessionRoleApplication"),
			"the app's own scene is not")
	}

	static func whereTheVideoGoes() {
		expect(
			ExternalDisplayPolicy.showsVideoExternally(
				displayAvailable: true, rendersLocally: true, pictureInPictureActive: false),
			"a local video goes to a connected display")
		expect(
			!ExternalDisplayPolicy.showsVideoExternally(
				displayAvailable: false, rendersLocally: true, pictureInPictureActive: false),
			"no display, the video stays on the device")
		expect(
			!ExternalDisplayPolicy.showsVideoExternally(
				displayAvailable: true, rendersLocally: false, pictureInPictureActive: false),
			"a Cast engine has no video to move")
		expect(
			!ExternalDisplayPolicy.showsVideoExternally(
				displayAvailable: true, rendersLocally: true, pictureInPictureActive: true),
			"picture in picture keeps the video while it is up")
	}

	static func controls() {
		expect(
			!ExternalDisplayPolicy.allowsHidingControls(videoOnExternalDisplay: true),
			"the device is the remote while the display shows the video")
		expect(
			ExternalDisplayPolicy.allowsHidingControls(videoOnExternalDisplay: false),
			"on the device the controls hide as before")
	}

	static func displayLoss() {
		expect(
			ExternalDisplayPolicy.pausesOnDisplayLoss(
				wasOnExternalDisplay: true, isOnExternalDisplay: false,
				appInBackground: true, pictureInPictureActive: false),
			"unplugged while locked, playback pauses")
		expect(
			!ExternalDisplayPolicy.pausesOnDisplayLoss(
				wasOnExternalDisplay: true, isOnExternalDisplay: false,
				appInBackground: false, pictureInPictureActive: false),
			"unplugged in the foreground, the video comes back to the device and plays on")
		expect(
			!ExternalDisplayPolicy.pausesOnDisplayLoss(
				wasOnExternalDisplay: false, isOnExternalDisplay: true,
				appInBackground: true, pictureInPictureActive: false),
			"a reconnect never changes playback")
		expect(
			!ExternalDisplayPolicy.pausesOnDisplayLoss(
				wasOnExternalDisplay: true, isOnExternalDisplay: false,
				appInBackground: true, pictureInPictureActive: true),
			"picture in picture still shows the video")
	}

	static func automaticPictureInPicture() {
		var gate = AutomaticPictureInPictureGate()
		expect(gate.allowsAutomaticStart(requested: true), "without a display, automatic start follows the setting")
		expect(!gate.allowsAutomaticStart(requested: false), "the setting off stays off")

		gate.update(videoOnExternalDisplay: true, appActive: true)
		expect(!gate.allowsAutomaticStart(requested: true), "the display shows the video: no automatic start")

		// Leaving the app: the display's scene can go before the app is in the background.
		gate.update(videoOnExternalDisplay: false, appActive: false)
		expect(!gate.allowsAutomaticStart(requested: true), "still off until the app is active again")

		gate.update(videoOnExternalDisplay: false, appActive: true)
		expect(gate.allowsAutomaticStart(requested: true), "back in the app with no display, it returns")
	}
}
