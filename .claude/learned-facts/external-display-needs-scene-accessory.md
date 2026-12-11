# An External Display Needs a Scene Accessory on iOS 27

**Date**: 2026-12-10
**Category**: native-modules
**Key files**: `modules/mpv-player/ios/ExternalDisplay/ExternalDisplayCoordinator.swift`, `modules/mpv-player/ios/ExternalDisplay/ExternalDisplayPolicy.swift`, `modules/mpv-player/ios/NativePlayer/NativePlayerViewController.swift`, `plugins/withExternalDisplayScene.ts`, `patches/expo-modules-core@58.0.30.patch`

## Detail

An app built with the iOS 27 SDK no longer gets the `windowExternalDisplayNonInteractive` scene from the Info.plist role. iOS connects it only for a `UISceneAccessory.externalNonInteractive(sceneConfiguration:)` registered with `registerSceneAccessory(_:)` on a view controller, and only while that controller is presented; it disconnects the scene when the controller is dismissed or the display unplugged. Without a registration the display mirrors the whole app, letterboxed (issue #1276). The returned `UISceneAccessoryRegistration` must be held, and the API exists only with the iOS 27 SDK (Swift 6.4), hence `#if compiler(>=6.4)`. Sources: Apple's "Presenting content on a connected display" (developer.apple.com/documentation/uikit/presenting-content-on-a-connected-display), VLC iOS commit 6bd62e8c, Plezy commit 23778fa (edde746/plezy#2471). The player registers it in `viewDidLoad`, as VLC does, so the display mirrors the app outside playback.

iOS 26 and earlier still use the Info.plist role (`plugins/withExternalDisplayScene.ts`), and there the scene stays connected whenever a display is plugged in. A scene with no window leaves the display mirroring, so the coordinator creates its window only while a player is attached.

That extra scene breaks lookups that start from no view: Expo's `SceneGeometry.windowScene()` / `keyWindow()` picked from every connected scene and could land on the display's, which has no app window, and `expo-screen-orientation` then lost its root view controller. `patches/expo-modules-core@58.0.30.patch` keeps those lookups on the app's own scenes; `ExternalDisplayCoordinator.applicationWindowScenes()` does the same for our own code.

Locking the device: nothing from Apple says what an external scene does then. Field evidence (VLC issue 1660, the Firecore forum, press tests of iOS 27 in November 2026) says a mirrored display goes black or freezes while an app-provided scene can keep playing. Plezy froze the last frame because it turned mpv's video track off in the background (fixed in edde746/plezy PR 3163, tested on iPadOS 27.0.1); our engine never does that on iOS. Our avfoundation VO enqueues frames with `DisplayImmediately` on mpv's own clock, not a display link tied to the built-in screen, which Apple's engineer names as the thing that stops with the screen off (forum thread 777989). Confirmed on an iPhone 16 Pro Max on iOS 27 with XREAL One Pro glasses (2026-12-11): the display shows the video alone with its subtitles, keeps playing with the phone locked, and a seek from the lock screen lands. Not yet confirmed on a device: the iOS 26 path (Info.plist role) at all, whether hiding the window returns it to mirroring, and the return to mirroring or to the device on dismiss and unplug.

Logs: `External display connected (WxH pt at Sx)`, `Video moved to the external display`, `Video back on the device`, `External display lost in the background: pausing`.
