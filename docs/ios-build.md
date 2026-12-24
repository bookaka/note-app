# Building the iOS app with EAS Build

EAS Build is Expo's build service: it compiles the app on a Mac in the cloud, so a Windows or Linux
computer is enough. The iOS app has never been compiled yet; expect the first build to show something
to fix. The build settings are in `apps/mobile/eas.json`.

Run the commands on your own computer (they ask you to sign in), in `apps/mobile` of a checkout with this
file in it, after `pnpm install` at the root of the repository.

## 1. Link the Expo project (once)

Needs a free Expo account (https://expo.dev/signup).

```
npx eas-cli login
npx eas-cli init
```

`init` writes `extra.eas.projectId` (and `owner`) into `app.json`. Commit that: every build needs it, and
it also makes the app register for push notifications. The id is not a secret.

## 2. Check that it compiles (no Apple account needed)

```
npx eas-cli build --platform ios --profile simulator
```

The result only runs in the iOS Simulator of a Mac, but it shows for free whether the code compiles. If it
fails, the log of the failed step on expo.dev says why.

## 3. Install it on an iPhone through TestFlight

Needs a paid Apple Developer account (https://developer.apple.com/programs/).

```
npx eas-cli build --platform ios --profile production --auto-submit
```

- Sign in with the Apple account when asked and let EAS make the certificate and the profiles. It
  asks twice: for the app (`me.calmnote.app`) and for its widget (`me.calmnote.app.widget`). Both use the App
  Group `group.me.calmnote.app`.
- Answer yes when it offers to set up push notifications: that makes the push key.
- The build number is counted by EAS (`appVersionSource: remote`), so every upload has a new one. The
  version people see is `version` in `app.json`.
- The first upload creates the app in App Store Connect. If the name "calmnote" is taken there, choose
  another one; the name under the icon stays.
- After Apple has processed the build, add yourself as an internal tester in App Store Connect →
  TestFlight, and install it with the TestFlight app.

To install without TestFlight: `npx eas-cli device:create` to register the iPhone, then
`--profile preview`, and open the link of the build on the phone.

## 4. What to try first on a real iPhone

Sign in and sync; write in the editor with the keyboard open; a reminder with the app closed; a place
reminder; Face ID on a locked note; dictation; the widget and a tick on it; the app after the phone was
restarted and unlocked once; a push after a change on the web (needs `PHONE_PUSH=true` on the server,
see [runbook.md](runbook.md)).

## Before the App Store (not needed for TestFlight with internal testers)

- **Sign-in rule (guideline 4.8).** The app offers Google sign-in, so Apple may ask for an equivalent
  option that lets people hide their email, such as Sign in with Apple. The app has none yet: add
  it, or leave the Google button out on iOS.
- **Encryption.** `usesNonExemptEncryption` is `false` in `app.json`: the app uses only the encryption of the
  system and of HTTPS. Change it if the app ever encrypts notes itself.
- **App privacy form.** Use the same answers as the Data safety table in [play-store.md](play-store.md).
- **Account deletion** is in the app, as Apple requires. Give the review a test account.
