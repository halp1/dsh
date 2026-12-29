# DSH for Android

The DSH web GUI as an Android app. It opens in Chrome's engine as a Trusted Web Activity, so passkeys and every plugin keep working. There is no second, native session view. Native Kotlin covers only what a web page cannot do:

| Feature | Behavior |
| --- | --- |
| Approvals | The notification shows the exact command, change, or plan. Approve opens the full request and asks for your fingerprint or screen lock. Deny needs an unlocked phone. The lock screen only says that something is waiting |
| Questions | Type an answer in the notification, or tap it to answer in the web GUI |
| Live status | Current step, todo progress, and elapsed time, with Pause and Stop. Android 16 can show it as a status bar chip |
| Self-clearing | A request answered on the Mac disappears from the phone |
| Channels | Approvals, failures, finished turns, live status, and connection each have their own sound and Do Not Disturb setting |
| Assistant | Set DSH as the assistant app, then hold the power button to dictate a prompt |
| Sharing | Share text, links, images, and files into a new or existing session |
| Outbox | Prompts sent from the assistant or a share wait on the phone until DSH accepts them, and are sent once |
| Widget and tiles | Waiting and running sessions, notification mode, and pause all |

## How it talks to DSH

- **Pairing.** The app opens `/auth/device` in the browser, where you sign in and approve it. It gets a token through a one-time code bound to the app with PKCE. The token reaches only the routes listed in [`dsh-plugin-pocketid-remote`](../../plugins/pocketid-remote), and is stored encrypted with a hardware-backed key. Revoke it at `/auth/devices`.
- **Push.** The host sends Web Push through Google's push service. There is no Firebase project. Messages are encrypted end to end. On a phone without Play Services, install a [UnifiedPush](https://unifiedpush.org) distributor.

## Build

Needs JDK 21 and the Android SDK (`platforms;android-37.2`, `build-tools;37.0.0`).

```sh
echo "sdk.dir=$ANDROID_HOME" > local.properties
./gradlew testDebugUnitTest assembleRelease
```

`dsh.origin` in `gradle.properties` sets the DSH address. It is compiled in, because Android verifies the web view against it.

Release builds are signed with `.signing/release.p12`, and the password is in `.signing/signing.properties`. Both are git-ignored. **Back that folder up.** Without the key, an update cannot install over the existing app. The certificate's SHA-256 fingerprint must be listed under `androidApp.sha256` in the `pocketid-remote` config, or the web GUI shows a browser bar:

```sh
keytool -list -keystore .signing/release.p12 -alias dsh
```

## Install

```sh
adb install app/build/outputs/apk/release/app-release.apk
```

Open the app and choose Pair with DSH. Settings are behind a long press on the app icon. If the browser app on this phone also has DSH notifications turned on, turn them off there under Settings > Notifications to avoid getting everything twice.

## Layout

- `data/`: API client, token vault, last known state, and the outbox
- `push/`: message parsing and the push subscription
- `notify/`: notifications and their buttons
- `work/`: background sending, syncing, and subscribing
- `ui/`: the web GUI launcher, pairing and settings, approval confirmation, and the prompt sheet
- `widget/`: the home screen widget and Quick Settings tiles
