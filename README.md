# xTool Connect
A community project designed to enable WiFi connectivity for the xTool D1 Pro and possibly other xTool devices like the D1, with LightBurn and other third-party design software.

<p float="left">
    <img width="200" src="screenshots/screenshot01.png" alt="Connect to a device" />
    <img width="200" src="screenshots/screenshot02.png" alt="Control the device while a job is running" />
    <img width="200" src="screenshots/screenshot03.png" alt="Settings" />
    <img width="200" src="screenshots/screenshot04.png" alt="WiFi setup" />
</p>

## Install & Usage
You can download the Windows and Linux versions from [Releases](https://github.com/1RandomDev/xTool-Connect/releases). \
After installation, your laser is automatically discovered and you can connect to it. The app lets you:
- upload a job (G-code) and see its size, estimated duration and dimensions,
- frame the outline of the job and start it from the app, without pressing the button on the device,
- follow the progress of the running job and pause, resume or stop it,
- move the laser head and use the laser spot,
- switch the device to another WiFi network without resetting it,
- change device settings, including the reaction to a flame (e.g. only beep for materials that glow brightly) and the sensor thresholds.

> [!CAUTION]
> Starting a job from the app bypasses the confirmation on the device. Only start jobs while you are at the device and watching it.

## Upload using LightBurn
Since LightBurn does not support external device plugins right now, this project emulates devices that LightBurn already knows. xTool Connect has to be running and connected to the laser. There are two options:

| | GRBL (recommended) | Cubiio 2 (experimental) |
| --- | --- | --- |
| Template | [xTool-D1-Pro-GRBL.lbdev](xTool-D1-Pro-GRBL.lbdev) | [xTool-D1-Pro-Cubiio.lbdev](xTool-D1-Pro-Cubiio.lbdev) |
| "Start From" and "Job Origin" in LightBurn | Yes | No, only in the settings of the app |
| Start | Uploads the job and starts it, after a confirmation in the app. Cancel to only upload it | Same |
| Send (only upload) | - | Yes |
| Frame | Uploads the frame. Press the button on the device or "Frame" in the app to trace it, as often as you like | Same |
| Pause, Stop, homing, arrow buttons | Yes | Yes |
| Progress in LightBurn | Only shows that the job is running | Yes |

> [!IMPORTANT]
> With a GRBL profile the transfer mode in the LightBurn device settings has to be "Buffered", as in the template. In "Synchronous" mode LightBurn only sends about 300 lines per second, so that large jobs take minutes instead of about a second.

Import the template in LightBurn with "Devices" -> "Import". For a Cubiio profile, also turn on "LightBurn bridge (Cubiio 2 profile)" in the settings of the app; it is off by default. The confirmation can be disabled in the settings of the app ("Ask before starting a job"); then "Start" in LightBurn starts the laser immediately.

With a GRBL profile, "Start" can also just upload the job: turn off "Start job after upload" in the settings of the app. The device then stays idle until you press its button or "Start" in the app. LightBurn regards the job as finished after the upload, so use the app or the device to pause or stop it.

If you set up the device yourself, use these scripts in the device settings:

Start GCode:
```gcode
M17 S1
M207 S1
M106 S0
M205 X430 Y400
M101
G92 X0 Y0
```
End GCode:
```gcode
M18
```
With a Cubiio profile the app moves the laser head back to where the job started, so that the job can be repeated. A move in the End GCode replaces this. With a GRBL profile LightBurn only does this if "Start From" is set to "Current Position"; otherwise add `G90` and `G0 X0 Y0` before `M18`.

### Offset between cross laser and engraving laser
If you aim with the cross laser, the job has to be shifted by the distance to the engraving laser. xTool Connect does this when a job is uploaded, depending on the positioning mode of the device. You no longer have to change anything in LightBurn when you switch between cross laser and laser dot:
1. Enter the offset in the settings of the app ("Cross laser offset"). It is off (0/0) by default. X -17.5 and Y 1 are a good starting point, but it differs between devices.
2. Turn off "Enable process offset" in the LightBurn device settings. It is already off in the templates.

The app recognizes most files that already contain an offset, including the ones from xTool Creative Space, and does not shift them twice. It cannot recognize jobs in absolute coordinates that LightBurn sends directly to the GRBL bridge. If the positioning mode is changed after the upload, the job has to be uploaded again.

### Start position with a Cubiio profile
LightBurn always uses absolute coordinates for a Cubiio 2; "Start From" and "Job Origin" are disabled. Use "Start job from" in the settings of xTool Connect instead. It selects which point of the job is placed at the current position of the laser head (by default the top left corner), for frames as well as for jobs. A change applies to the next upload.

> [!IMPORTANT]
> With a Cubiio profile LightBurn scales the laser power to 0-255 instead of 0-1000. xTool Connect recognizes these files and converts them, also if you save them and upload them by hand. Do not copy them to the device in any other way. The Cubiio emulation was developed with LightBurn 1.7.08; other versions may behave differently.

### Uploading saved files
Instead of sending jobs directly, you can save the G-code in LightBurn ("Save GCode", or "Save Cubiio file") and upload the file in the app. Additionally there are two watched files that automatically trigger an upload when overwritten: `upload.gcode` and `upload.cub` in `%AppData%\xTool-Connect\` (Windows) or `~/.local/share/xTool-Connect/` (Linux). Navigate to the file and click overwrite (the path will be remembered for the next time).

## Home Assistant Integration
When using the [HomeAssistant xTool integration](https://github.com/1RandomDev/homeassistant-xtool), xTool Connect can send its analysis of an uploaded job to HomeAssistant. Since the device does not report a usable progress, this is necessary in order to accurately show the current progress and time remaining.

Copy the webhook URL from the options of the integration in Home Assistant to "Home Assistant webhook URL" in the settings of the app.

## Development
Requires Node.js 22.18 or newer.
```bash
npm install
npm run dev        # Start the app; the UI reloads automatically, changes in src/main need a restart
npm test           # Unit tests
npm run typecheck  # TypeScript and Svelte checks
npm run dist       # Build the Windows and Linux packages
```
The app is built with Electron, TypeScript, Svelte 5 and electron-vite:
- `src/main/device/` talks to the device. `session.ts` keeps the device state, `gcode.ts` analyzes jobs, `lightburn.ts` converts LightBurn files and `progress.ts` estimates the progress.
- `src/main/cubiio-bridge.ts` and `src/main/grbl-bridge.ts` emulate the devices for LightBurn.
- `src/main/home-assistant.ts` sends job data to Home Assistant.
- `src/preload/` exposes the API defined in `src/shared/api.ts` to the renderer.
- `src/renderer/` contains the user interface.

## Currently Tested Models
- xTool D1 Pro

Don't have any other :C

## xTool API Documentation
In [XTOOL_PROTOCOL](XTOOL_PROTOCOL.md) you can find an almost complete documentation of the xTool D1 Pro HTTP and Websocket API that I reverse engineered from the official app and a binary analysis of the firmware update file.

## Credits
Icons by [Font Awesome Free](https://fontawesome.com), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
