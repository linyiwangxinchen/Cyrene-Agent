# OpenSky for Cyrene

[OpenSky v0.9.19](https://github.com/saadkamal/opensky/tree/5d243b03eb13c60502d82429456b4be5155cf2e1) · MIT · see LICENSE in this directory.

The desktop build copies the Windows main-process modules under `src/main/opensky/vendor`. The files `cost.js` and the control mapping portions of `map.js` are from upstream `app/controls/`. The reduced `commands.js` contains the action validation, one-use reference checks, next observation and repetition rules from `app/commands.js`, plus `toScreen` from `app/headless/runner.js`. It omits global input, shortcuts that need OS focus, clipboard, recording, app dispatch, UI and network providers. Cyrene adds bounded background drag, window selection, lookup and sketch actions. The host resolves apps, checks effect permissions, and re-observes before another input.

The existing Windows background IPC driver remains responsible for target binding and local input. Cyrene owns the model transport, credentials, and emergency stop. The driver never receives API credentials.
