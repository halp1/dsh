# dsh-splash

A small loading window for DSH Desktop on macOS. It appears when the app launches and fades out when the main window, the sign-in window, or an error dialog opens.

DSH plugins load too late to draw this, and editing the signed app would break its signature and be lost on update. A LaunchAgent waits for the launch notification instead.

```sh
./install.sh               # build, install, and start
./install.sh --uninstall
```

To try it on another app, stop the agent and run `dsh-splash <bundle id>`.
