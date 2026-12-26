# xTool D1 Pro Protocol

This document describes the network protocol of the xTool D1 Pro. It is based on the official app (XCS), on testing with a real device, and on a static analysis of firmware **V40.31.006.01 B2**. Behavior derived from the firmware that has been verified on a device is marked with (tested), behavior that has not been verified yet with *(untested)*. Unmarked findings from the firmware analysis have not been verified either.

#### Ports
| Port      | Function                           |
| --------- | ---------------------------------- |
| 8080/tcp  | HTTP API                           |
| 8081/tcp  | WebSocket (status messages only)   |
| 20000/udp | Discovery                          |

#### General behavior of the HTTP API
- **All errors use HTTP status 200.** An error response always has the content type `text/plain` and the body `{"result":"fail"}`. The firmware has internal error texts (`BAD ARGS`, `BAD PATH`, `NOT DIR`), but they are never sent to the client.
- Successful responses use the content type `text/json`.
- Most endpoints do not check the current state of the machine. A `{"result":"ok"}` usually only means that the request was accepted, not that something was executed.
- Some requests are answered twice, and some not at all. The affected cases are listed with each endpoint.

#### Machine states
The firmware is built around a state machine. Every state change is announced on the WebSocket as `ok:<NAME>` (see [WebSocket API](#websocket-api)).

| ID | Name                 | Description |
| -- | -------------------- | ----------- |
| 0  | NONE                 | Initial state after boot. |
| 1  | IDLE                 | Ready. |
| 3  | DOWNLOADING          | Never set by the firmware itself, only reachable via `M8 N3` / `M2004 S3`. |
| 4  | WORKING_ONLINE       | G-code that does not come from a file is executed (`/cmd`, `/framing`, USB streaming). Entered when `M16` or `M17` is executed in IDLE. |
| 5  | PAUSING              | Job paused. |
| 6  | ERROR                | Sensor alarm (flame, tilt, movement or limit switch). |
| 7  | TMP_ERROR            | Temporary error, e.g. the start button was pressed without a valid job file, or there is no SD card (see `/peripherystatus`). |
| 8  | TESTING_MODE         | Factory test mode. Only reachable via `M8 N8` / `M2004 S8`. In this state the button and **all safety sensors are ignored**, and jobs do not change the state. Leave it with `M8 N1` or a reboot. |
| 9  | WORKING_OFFLINE      | A file from the SD card is executed (started via the button or `/read`). |
| 10 | *(no name)*          | Firmware update via `/upgrade` in progress. The WebSocket message is just `ok:`. The machine reboots after a successful update. |
| 11 | WORKING_ONLINE_READY | Only used for USB streaming. Waits for the button and then sends `start:workingOnline` over USB. |
| 12 | AP_NET_CONFIG        | WiFi setup mode. |
| 13 | WORKING_FRAME_READY  | A frame file was uploaded (`filetype=0`); waiting for the button. |
| 14 | WORKING_FRAMING      | The frame file is executed. Returns to WORKING_FRAME_READY when finished. |

State changes are triggered by events:

| Event | Trigger |
| ----- | ------- |
| 1     | Short press of the button, `M23`, `M8 N101` |
| 2     | Holding the button for ~3 s, `M8 N102` |
| 3     | Limit switch (see [Safety sensors](#safety-sensors)) |
| 4     | Flame sensor (see [Safety sensors](#safety-sensors)) |
| 5     | Movement sensor (see [Safety sensors](#safety-sensors)) |
| 6     | Tilt sensor (see [Safety sensors](#safety-sensors)) |
| 7     | Motion started (`M16`, `M17`) |
| 8     | Motion stopped |
| 9     | File job finished: the firmware closes the file and executes `G92 X0 Y0` and `M18` |
| 10    | No SD card (triggered by `/peripherystatus`) |
| 11    | Holding the button for ~5 s |
| 12    | Accelerometer (g-sensor) initialization failed |
| 13    | Stepper driver error |

How the states react to events (events not listed are ignored in that state):

| State                | Event → result |
| -------------------- | -------------- |
| IDLE                 | **1:** if the last upload used `filetype=1` and the file exists, run it → WORKING_OFFLINE, otherwise → TMP_ERROR<br>**7:** → WORKING_ONLINE (WORKING_OFFLINE if a file is being executed)<br>**11:** → AP_NET_CONFIG (ignored for 3 s after a job ended) |
| WORKING_ONLINE       | **1:** → PAUSING<br>**2:** stop → IDLE<br>**8:** → IDLE<br>**3–6:** → ERROR |
| PAUSING              | **1:** resume, back to the previous state (only once the machine has stopped completely)<br>**2:** stop, sends `WORK_STOPED` → IDLE<br>**8:** → IDLE |
| ERROR, TMP_ERROR     | **1:** reset → IDLE |
| WORKING_OFFLINE      | **1:** → PAUSING<br>**2:** stop, sends `WORK_STOPED` → IDLE<br>**8:** → IDLE<br>**3–6:** → ERROR |
| WORKING_ONLINE_READY | **1:** sends `start:workingOnline` over USB<br>**2:** → IDLE<br>**7:** → WORKING_ONLINE<br>**3, 6:** → ERROR |
| AP_NET_CONFIG        | **2:** → IDLE |
| WORKING_FRAME_READY  | **1:** if the last upload used `filetype=0` and the file exists, run it → WORKING_FRAMING, otherwise → TMP_ERROR<br>**7:** → WORKING_FRAMING<br>**2, 8:** → IDLE |
| WORKING_FRAMING      | **8:** → WORKING_FRAME_READY<br>**3–6:** → ERROR<br>The button (events 1 and 2) is ignored. |

"→ ERROR" for the events 3–6 only applies if the sensor is enabled, see the next section.

#### Safety sensors
The sensors are configured via [`/system`](#get-system) and read via [`/peripherystatus`](#get-peripherystatus). Changes are saved permanently and take effect immediately.

Each option is checked at a different point:

| Sensor          | Event | Option | Where it is checked |
| --------------- | ----- | ------ | ------------------- |
| Limit switch    | 3     | `limitStopFlag` | When the event is created: if disabled, the event is never triggered. |
| Flame sensor    | 4     | `flameAlarmSensitivity`, `flameAlarmMode` | `flameAlarmSensitivity=3` turns the sensor off. Otherwise `flameAlarmMode` decides what happens (see below). |
| Movement sensor | 5     | `movingStopFlag`, `movingThreshold` | The event is triggered whenever the threshold is exceeded. If the option is disabled, the state handler ignores it. |
| Tilt sensor     | 6     | `tiltStopFlag`, `tiltThreshold` | Same as the movement sensor. |

If an alarm is enabled, the machine stops, switches on the buzzer, changes to ERROR and sends `err:<sensor>Check` on the WebSocket. Over USB it also sends `ALARM:1` (limit switch), `ALARM:50` (flame), `ALARM:51` (tilt) or `ALARM:52` (movement). In WORKING_ONLINE (e.g. while jogging with `/cmd`) the `err:` message is missing and only `ok:ERROR` arrives (tested with the limit switch), so the sensor is unknown.

> [!IMPORTANT]
> Alarms are only evaluated in WORKING_ONLINE, WORKING_OFFLINE, WORKING_FRAMING and AP_NET_CONFIG. This also means they are inactive in TESTING_MODE, even while the machine is moving. WORKING_ONLINE_READY only reacts to the limit switch and the tilt sensor. In IDLE, PAUSING and WORKING_FRAME_READY all sensors are ignored.

The flame sensor is a light sensor. It is sampled every 20 ms and smoothed (`new = 0.1 * sample + 0.9 * old`). The value drops when it gets brighter, so the firmware uses two thresholds:
- **Value above the upper threshold:** no flame. This is reported every 20 ms and switches the buzzer off in mode 2.
- **Value below the lower threshold:** flame, but at most once every 3 s. The 3 s are counted from the last time the value was above the upper threshold or a flame was reported, so a flame is detected about 3 s after it appears.
- **Value between the thresholds:** nothing happens. The buzzer keeps its last state.

In mode 2 the buzzer beeps at 4 kHz; nothing is sent on the WebSocket *(untested)*. In mode 3/4, `err:flameCheck` is sent only once, because the machine is in ERROR afterwards.

| `flameAlarmSensitivity` | Thresholds (lower/upper) |
| ----------------------- | ------------------------ |
| 1 (default)             | 300 / 1200 (high sensitivity) |
| 2                       | 213 / 800 (low sensitivity) |
| 3                       | Sensor off |
| 4                       | Custom thresholds stored in the EEPROM. They cannot be set via the API; default 300 / 1200. |

| `flameAlarmMode` | Reaction to a flame |
| ---------------- | ------------------- |
| 1                | None |
| 2                | Buzzer only, as long as the flame is detected. The job continues. |
| 3 (default), 4   | Alarm: stop, buzzer, ERROR |

#### Starting jobs and framing via the API
> [!CAUTION]
> These methods bypass the confirmation on the device that normally ensures someone is standing next to the laser. Only use them while you are supervising the machine.

There is no dedicated endpoint for the start button, but the button can be simulated with the M-code `M23` (or `M8 N101`), which triggers the same event as a short press (tested):

```bash
# Upload the job: filetype=1 stores it as /tmp.gcode and sets the state to IDLE
curl -F "file=@job.gcode" "http://<ip>:8080/upload?filetype=1"

# Press the start button
curl "http://<ip>:8080/cmd?cmd=M23"
```

Because this goes through the state machine, it behaves like the physical button: it starts a job in IDLE and clears ERROR/TMP_ERROR.

To clear an error, `M8 N1` is safer: it forces the state IDLE, which also switches the buzzer off, and cannot start a job if the error was already cleared *(from the firmware code, untested)*. The motion is already stopped when the machine changes to ERROR.

> [!IMPORTANT]
> Unlike the physical button, `M23` and `M8 N102` **cannot pause or stop a running job**. Like all commands sent via `/cmd`, they go through the motion queue (see [`GET /cmd`](#get-cmd)). They are either dropped or only executed after the queued moves, which can start the job again. To control a running job, use [`/cnc/data`](#get-cnc-data) (pause, resume, stop), which takes effect immediately.

Alternatively, `/read?file=/tmp.gcode` executes a file directly. It bypasses the state machine completely, see [`/read`](#get-read) for the consequences.

Framing works the same way (tested):

```bash
# Upload the frame: filetype=0 stores it as /frame.gcode and sets the state to WORKING_FRAME_READY
curl -F "file=@frame.gcode" "http://<ip>:8080/upload?filetype=0"

# Run the frame once; the machine returns to WORKING_FRAME_READY afterwards and can frame again
curl "http://<ip>:8080/cmd?cmd=M23"

# Leave the frame mode (same as holding the button)
curl "http://<ip>:8080/cmd?cmd=M8%20N102"
```

For a plain rectangle there is also [`/framing`](#get-framing), which needs no upload at all.

The frame can also be kept in RAM instead of on the SD card with `M206` (tested). The G-code lines are separated by `:`, the whole command may have at most 1023 characters, and the machine changes to WORKING_FRAME_READY right away:

```bash
# M206 G0 X0 Y0:G1 X50 F3000 S10:G1 Y30:G1 X0:G1 Y0
curl "http://<ip>:8080/cmd?cmd=M206%20G0%20X0%20Y0:G1%20X50%20F3000%20S10:G1%20Y30:G1%20X0:G1%20Y0"
curl "http://<ip>:8080/cmd?cmd=M23"
```

As long as a RAM frame exists, the button runs it in WORKING_FRAME_READY instead of `/frame.gcode`, even after a new upload with `filetype=0`. It is only deleted by `M108` or a stop via `/cnc/data?action=stop`. `M108` also aborts the current job and sets the button target back to `/tmp.gcode`, so the job can be started after framing without uploading it again:

```bash
curl "http://<ip>:8080/cmd?cmd=M8%20N102"   # leave WORKING_FRAME_READY
curl "http://<ip>:8080/cmd?cmd=M108"        # button target = /tmp.gcode again
sleep 0.5                                   # M108 clears the queue when it runs
curl "http://<ip>:8080/cmd?cmd=M23"         # start the job
```

Without the pause, `M23` can be queued before `M108` runs and is then deleted together with the queue (tested: nothing happens).

`M8 N102` (holding the button) also leaves WORKING_FRAME_READY, where `/cnc/data?action=stop` fails.

#### HTTP API
##### GET `/progress`
Returns info about the current working state of the machine.
###### Response:
```js
{
	"progress": 100.00, // Progress of the current job
	"working": 56197,   // Time since the last file was opened in milliseconds
	"line": 0           // Number of lines read from the file
}
```
> [!NOTE]
> - `progress` is only an estimate: the firmware calculates `(line + 1) * 100 / (fileSize / 16 + 1)`, which assumes 16 bytes per line. Depending on the average line length it can exceed 100 while the file is read.
> - `line` counts every `\n` the file reader has read, including empty lines and comments. The reader stays ahead of the execution by up to 512 queued commands.
> - As soon as the reader reaches the end of the file, `line` is set to `fileSize / 16` and `progress` jumps to 100 (tested with a 62-byte file: `line` = 3). The queued commands are still being executed at that point, so 100 % does not mean that the job is done; wait for `ok:IDLE`.
> - `working` keeps counting after the job has ended. It is only reset when the next file is opened.
> - All values only refer to jobs executed from the SD card.

##### GET `/ping`
Always returns okay if the device is reachable.
###### Response:
```js
{
	"result": "ok"
}
```

##### GET `/getmachinetype`
Returns type of the current machine. The value is hardcoded in the firmware.
###### Response:
```js
{
	"result": "ok",
	"type": "xTool D1Pro"
}
```

##### GET `/getlaserpowertype`
Returns the maximum power of the installed laser module.
###### Response:
```js
{
	"result": "ok",
	"power": 10      // 10W, 0 if no module was detected
}
```

##### GET `/getlaserpowerinfo`
Returns information about the installed laser module, similar to `/getlaserpowertype`.
###### Response:
```js
{
	"result": "ok",
	"type": 0,       // 0 = diode laser (455 nm), 1 = infrared laser (1064 nm)
	"power": 10      // 10W
}
```
###### Module detection
Both endpoints measure the module on every request. The module has an ID resistor that is read via the ADC on GPIO 36 (average of 10 readings):

| Voltage         | type | power |
| --------------- | ---- | ----- |
| 0.35 – 0.75 V   | 1    | 2     |
| 0.91 – 1.31 V   | 0    | 5     |
| 1.45 – 1.85 V   | 0    | 40    |
| 2.00 – 2.40 V   | 0    | 10    |
| 2.56 – 2.96 V   | 0    | 20    |
| anything else   | 0    | 0     |

> [!NOTE]
> - `/getlaserpowertype` does not tell the 2 W infrared module apart from a diode module. Use `/getlaserpowerinfo` to check `type`.
> - If no module is detected, both endpoints still answer with `"result":"ok"` and `power` 0.

##### GET `/peripherystatus`
Returns current status of the machine and current configuration.
###### Response:
```js
{
	"result": "ok",
	"status": "normal",         // Always "normal"
	"sdCard": 1,                // 1 = card inserted, 0 = no card
	"flameAlarmMode": 3,        // Reaction to a flame: 1 = none, 2 = buzzer only, 3/4 = stop + ERROR. Not accessible via XCS.
	"tiltStopFlag": 1,          // 1 = on, 0 = off, set by XCS together with movingStopFlag
	"movingStopFlag": 1,        // 1 = on, 0 = off, set by XCS together with tiltStopFlag
	"limitStopFlag": 1,         // 1 = on, 0 = off
	"tiltThreshold": 15,        // Threshold for the tilt sensor, not accessible via XCS
	"movingThreshold": 40,      // Threshold for the movement sensor, not accessible via XCS
	"flameAlarmSensitivity": 1  // 1 = high, 2 = low, 3 = off, 4 = custom thresholds
}
```
> [!WARNING]
> This endpoint has a side effect: if no SD card is inserted and the machine is not working, every request puts the machine into the state TMP_ERROR.

##### GET `/system`
Used for querying and changing settings of the machine.
###### Parameters:
| Name                  | Description |
| --------------------- | ----------- |
| action                | Action the user wants to perform.<br>Supported actions: mac, version, get_working_sta, offset, dotMode, set_dev_name, get_dev_name, setLimitStopSwitch, setTiltStopSwitch, setMovingStopSwitch, setTiltCheckThreshold, setMovingCheckThreshold, setFlameAlarmMode, setFlameAlarmSensitivity |
| name                  | Must be used together with `action=set_dev_name` and should contain the new name of the device. |
| limitStopSwitch       | Must be used together with `action=setLimitStopSwitch`.<br>Supported values: 1 = on, 0 = off |
| tiltStopSwitch        | Must be used together with `action=setTiltStopSwitch`.<br>Supported values: 1 = on, 0 = off |
| movingStopSwitch      | Must be used together with `action=setMovingStopSwitch`.<br>Supported values: 1 = on, 0 = off |
| tiltCheckThreshold    | Must be used together with `action=setTiltCheckThreshold`.<br>Supported values: 0 - 255 (stored as one byte, larger values wrap around); Default: 15 |
| movingCheckThreshold  | Must be used together with `action=setMovingCheckThreshold`.<br>Supported values: 0 - 255 (stored as one byte, larger values wrap around); Default: 40 |
| flameAlarmMode        | Must be used together with `action=setFlameAlarmMode`.<br>Supported values: 1 = no reaction, 2 = buzzer only, 3 = stop + ERROR, 4 = same as 3; Default: 3<br>Other values are ignored, but the response is still `ok`. |
| flameAlarmSensitivity | Must be used together with `action=setFlameAlarmSensitivity`.<br>Supported values: 1 = high, 2 = low, 3 = off, 4 = custom thresholds; Default: 1<br>Other values are ignored, but the response is still `ok`. |
###### Response:
```json5
// action=mac
{
	"result": "ok",
	"mac": "XX:XX:XX:XX:XX:XX"
}
// action=version
{
	"result": "ok",
	"sn": "XXXXXXXXXXXXXXX",
	"version": "V40.31.006.01 B2"
}
// action=get_working_sta
{
	"result": "ok",
	"working": "0"   // String! 0 = not working, 1 = WORKING_ONLINE, 2 = WORKING_OFFLINE (see notes)
}
// action=offset
{
	"result": "ok",
	"x": 0.0,        // Offset in mm with one decimal place, set with M98 X... Y... (see GCODE)
	"y": 0.0
}
// action=dotMode
{
	"result": "ok",
	"dotMode": 0     // 1 = framing with a weak laser dot instead of the cross laser (see /framing), set with M97 S0/S1
}
// action=get_dev_name
{
	"result": "ok",
	"name": "My xTool D1 Pro"
}
```
> [!NOTE]
> - The `set*` actions read the value from the **second query parameter by position**. `?action=setLimitStopSwitch&limitStopSwitch=1` works; with the parameters in the opposite order the request fails.
> - For the switches only the value `1` means on. Every other value turns the switch off.
> - A missing or unknown `action` is answered with `{"result":"ok"}`.
> - The `set*` actions send `{"result":"ok"}` twice on the same connection. Strict HTTP clients may complain about the extra data.
> - `get_working_sta` does not tell how a job was started:
>   - `1` = WORKING_ONLINE, `2` = WORKING_OFFLINE (both the button and `/read` result in `2`)
>   - PAUSING returns the value of the state before the pause (normally `1` or `2`)
>   - WORKING_FRAME_READY and WORKING_FRAMING return `2` if the button target is a frame file (last upload with `filetype=0`) and `1` if it is still a job file, e.g. after `M206` following an upload with `filetype=1`. With `1` the WebSocket stays silent in these states (see [WebSocket API](#websocket-api)).
>   - all other states return `0`

##### GET `/cmd`
Execute a single GCODE command.
###### Parameters:
| Name | Required | Description                    |
| ---- | -------- | ------------------------------ |
| cmd  | Yes      | GCODE that should be executed. |
###### Response:
```js
{
	"result": "ok"
}
```
> [!NOTE]
> - The response is always `ok`, whether the command is valid or not.
> - While a file from the SD card is still being read (WORKING_OFFLINE, WORKING_FRAMING, after `/read`), the command is **silently dropped**. Once the rest of the file fits into the queue, commands are accepted again, but they are only executed after the remaining moves of the file (tested). Short files are read completely right away.
> - In ERROR and TMP_ERROR all G-codes are dropped; M-codes are still executed.
> - Commands are appended to the motion queue (512 entries) and only run after the moves already in the queue.
> - Output of M-codes (e.g. `M8` without parameters) goes to the USB serial port, not to HTTP or the WebSocket.

##### POST `/cmd`
Execute multiple GCODE commands.
###### Body (plain text):
```
G1
G2
M1
...
```
> [!NOTE]
> - Unlike GET, POST does not check whether a file is being executed: the commands are mixed into a running job.
> - Lines are split at `\n`. A line may have at most 255 characters, because the length counter is only 8 bits wide.
> - End the body with `\n`, otherwise the last line may get lost.
> - The firmware does not check whether the motion queue (512 entries) is full, so sending a lot of G-code at once can overwrite queued commands *(untested)*.

##### GET `/read`
Read and immediately execute GCODE file from SD card.
###### Parameters:
| Name | Required | Description                      |
| ---- | -------- | -------------------------------- |
| file | Yes      | Path of the file on the SD card. |
###### Response:
```js
{
	"result": "ok" // or "fail" if the file cannot be found
}
```
> [!NOTE]
> - The state is not checked at all. Calling `/read` during a running job reopens the file and starts over.
> - The state only changes when the file executes `M16` or `M17` (the usual `M17 S1` header). Without it the machine stays in IDLE while it is working.
> - In WORKING_FRAME_READY the job is reported as WORKING_FRAMING, so `/cnc/data` can neither pause nor stop it.
> - In ERROR and TMP_ERROR all G-codes of the file are dropped. This is why the request sometimes returns `ok` while nothing happens: reset the error with `M23` or the button first.
> - `file=/` skips the existence check and is accepted.

##### GET `/list`
Returns list of files on the SD card.
###### Parameters:
| Name | Required | Description |
| ---- | -------- | ----------- |
| dir  | No       | Path to directory that should be listed, defaults to root of the SD card. |
###### Response:
```js
{
	"type": "dir",
	"name": [
		"/frame.gcode",
		"/tmp.gcode",
		//...
	]
}
```
> [!NOTE]
> - `type` describes the **first entry** of the list (`dir` or `file`), not the listed directory.
> - For an empty directory the body is only `]}`, which is not valid JSON.
> - A path that does not exist or is not a directory returns `fail`.

##### GET `/delete`
Delete a file from the SD card.
###### Parameters:
| Name | Required | Description |
| ---- | -------- | ----------- |
| file | Yes | Path of file or directory that should be deleted. Directories can only be deleted once they are empty. |
###### Response:
```js
{
	"result": "ok" // or "fail" if the file cannot be found
}
```
> [!NOTE]
> - The firmware uses the **first query parameter**, whatever its name is.
> - `/` returns `fail`.
> - The result of the deletion is not checked: a directory that is not empty returns `ok` without being deleted.

##### POST `/upload` or POST `/cnc/data`
Upload a file to the SD card.
###### Parameters:
| Name     | Required | Description |
| -------- | -------- | ----------- |
| filetype | No       | Type of the GCODE file, see the notes.<br>0 = frame (/frame.gcode), 1 = program (/tmp.gcode) |
| filename | No       | Full path where the uploaded file should be placed. Directories need to exist prior to upload.<br>Default: depends on `filetype` |
###### Body (multipart form):
| Name | Required | Description |
| ---- | -------- | ----------- |
| file | Yes      | File that should be uploaded. The name of the form field is not checked. |
###### Response:
```js
{
	"result": "ok" // even if something went wrong
}
```
> [!NOTE]
> - Without an SD card the upload is ignored, but the response is still `ok`.
> - The data is first written to `/tran.gcode` and renamed when the upload is complete. An aborted upload leaves `/tran.gcode` behind and does not touch the previous file.
> - `filetype` changes the state as soon as the upload starts, even during a running job:
>   - `0` (and any non-numeric value): WORKING_FRAME_READY, default name `/frame.gcode`
>   - `1`: IDLE, default name `/tmp.gcode`
>   - `2` or higher: IDLE, but the target name is not updated, so the file is saved under the name of the previous upload
>   - missing: the state does not change, default name `/tmp.gcode`
> - `filename` is only used if it contains a `/`. Otherwise the default name is used.
> - The type of the last upload decides what the start button does (see [Machine states](#machine-states)).
> - Progress is reported over USB as `uploading:<bytes>` and `file:ok`, not on the WebSocket.

##### GET `/cnc/data`
Pause, resume, stop current job.
###### Parameters:
| Name   | Required | Description |
| ------ | -------- | ----------- |
| action | Yes      | Action the user wants to perform.<br>Supported actions: pause, resume, stop |
###### Response:
```js
{
	"result": "ok" // or "fail" if the action is not possible in the current state
}
```
> [!NOTE]
> - `pause` only works in WORKING_OFFLINE, i.e. for jobs from the SD card, and not while a pause is already in progress.
> - `resume` only works in PAUSING, and only once the machine has stopped completely: during the first ~0.2 s after `pause` it returns `fail` (tested).
> - `stop` only works in WORKING_OFFLINE and PAUSING and takes effect immediately (tested). In WORKING_ONLINE, WORKING_FRAME_READY or WORKING_FRAMING it returns `fail`. There, `M8 N102` is the only alternative, but it is only executed after the queued moves.
> - An unknown or missing `action` gets **no response at all**; the client waits until it times out.

##### GET `/framing`
Frames a rectangle immediately, without an upload and without pressing the button.
###### Parameters:
| Name   | Required | Description |
| ------ | -------- | ----------- |
| w      | Yes      | Width |
| h      | Yes      | Height |
| f      | Yes      | Feed rate |
| s      | Yes      | Laser power (S value) |
| x      | No       | Used for `G92` and the return move, default 0 |
| y      | No       | Used for `G92` and the return move, default 0 |
| r      | No       | Default 1. With `1` the origin is set, the cross laser is switched on (off in dot mode, where the frame is drawn with the laser at power `s`) and the head returns at the end. With any other value only the rectangle is drawn. |
| rotate | No       | If not 0, `y` is scaled for rotary mode in the `G92` command. |
| l      | No       | Parsed, but not used. |
###### Response:
```js
{
	"result": "ok" // or "fail" if w, h, f or s is missing
}
```
The firmware executes these commands (`r=1`):
```
M17 S1
M106 S1          ; M106 S0 if dot mode is active
G92 X{x} Y{y}
G90
G0 X0 Y0
G1 X{w} F{f} S{s}
G1 Y{h}
G1 X{-w}
G1 Y{-h}
G0 X{x} Y{y}
M106 S1          ; only if dot mode is not active
M18
```
> [!NOTE]
> - The rectangle is drawn only once. It is a closed w×h rectangle starting at the origin (tested), although the commands above suggest otherwise.
> - With `r=1` the cross laser stays on afterwards (tested).
> - While a file from the SD card is executed, the request is ignored but still answered with `ok`.
> - The state changes to WORKING_ONLINE because of `M17`, so no WebSocket messages are sent while framing (see [WebSocket API](#websocket-api)).

##### GET `/updater`
Simple web interface that lets the user upload a custom firmware update.

##### POST `/upgrade`
Endpoint for uploading firmware update. Used by the web based updater and XCS.
###### Body (multipart form):
| Name | Required | Description           |
| ---- | -------- | --------------------- |
| file | Yes      | Firmware binary file. |

##### Response:
`OK` or `FAIL` in plain Text

> [!WARNING]
> The state is not checked: an update can be started during a running job. During the update the machine is in state 10, and the progress is reported over USB (`begin updater`, `hasError:`, `Update Success! Rebooting...`).

##### `/unpack`
Registered by the firmware, but the handler is empty: the request is never answered and the client has to wait until it times out. Probably a leftover.

#### WiFi Setup
When holding down the power button for 5 seconds in idle, the machine will enter WiFi setup mode. To access the following API endpoints the user must be connected to the AP starting with `xTool_D1P_`. The xTool will be accessible via the ip `192.168.40.1`.
##### POST `http://192.168.40.1:8080/net?action=connsta`
Set WiFi configuration.
###### Body (plain text):
```
<SSID> <PASSWORD>
```
###### Response:
```js
{
	"result": "ok"
}
```
> [!NOTE]
> - The body is split at the **first** space: the SSID cannot contain spaces, the password can.
> - SSID and password are copied into 64-byte buffers without a length check. Keep both below 64 characters.
> - Any other `action` returns `fail`.

##### GET `http://192.168.40.1:8080/net?action=aplist`
Returns the WiFi networks found by a scan as plain text, one network per line:
```
<SSID>:<quality>
```
`quality` is `(RSSI + 100) * 2`, i.e. 0–100 for an RSSI of -100 to -50 dBm and higher for stronger networks. The list is sorted by signal strength and ends at the first network with a quality below 20 (RSSI below -90 dBm). Quotes in the SSID are escaped as `\"`. If the scan fails, the response is `fail`.

> [!NOTE]
> The actions `ifconfig` and `getssid` are accepted, but never answered.

##### GET `http://192.168.40.1:8080/setwifi`
Returns a simple HTML form for SSID and password. It is broken: the form is sent to `wifidata`, which does not exist on the device.

##### Setting the WiFi without AP mode
The command `M2001 "<SSID>" "<PASSWORD>"` sets the WiFi configuration and connects. It can also be sent via `/cmd` while the machine is connected to a network, which switches the network without the setup mode *(untested)*.
> [!NOTE]
> - The command runs as soon as it is received, not through the motion queue. The machine disconnects from the current network right away, so the HTTP response usually gets lost.
> - SSID and password may contain spaces. Quotes have to be escaped as `\"`. The SSID may have at most 32 bytes and the password at most 64.
> - The values are stored before the connection is established. If they are wrong, the machine gives up after 15 s and stays offline. It does not return to the old network, not even after a restart.
> - An empty password connects to an open network, but the network is not stored.
> - `/net` is only available in WiFi setup mode. There is no safe way to scan for networks outside of it: a scan (`aplist`) disconnects the machine from its network first.

#### WebSocket API
The WebSocket server listens on port 8081 with the path `/`. It only sends messages: everything the client sends is ignored. Every message ends with `\n` (tested).

> [!IMPORTANT]
> Messages are only sent while `get_working_sta` is not `1`. In WORKING_ONLINE (e.g. during `/framing` or G-code sent via `/cmd`) the WebSocket stays silent, including the message `ok:WORKING_ONLINE` itself. This also suppresses the `err:` messages of the sensors; `ok:ERROR` is sent, because the state has already changed by then.

##### Messages from the machine
| Name                 | Description |
| -------------------- | ----------- |
| ok:\<STATE\>         | Sent on every state change, with the name of the new state (see [Machine states](#machine-states)), e.g. `ok:IDLE`, `ok:WORKING_OFFLINE`, `ok:PAUSING`, `ok:TMP_ERROR`. |
| WORK_STOPED          | Sic. Current job has been canceled by holding the power button for 3s. |
| err:tiltCheck        | Tilt sensor exceeded threshold. |
| err:movingCheck      | Movement sensor exceeded threshold. |
| err:limitCheck       | Limit switch was activated. |
| err:flameCheck       | Flame was detected. |
| err:motorDriverX     | Error of the X stepper driver. |
| err:motorDriverY     | Error of the Y stepper driver. |
| err:gSensor          | The accelerometer could not be initialized. |
| ok\n[MSG:Pgm End]    | `M2`/`M18` was executed after `M17 S1`/`M17 S2` (see [GCODE](#gcode)). |

#### USB serial
When the machine is connected via USB, it additionally sends these messages over the serial port:

| Message                | Description |
| ---------------------- | ----------- |
| M314 N2                | Short press of the button |
| M314 N3                | Button held for ~3 s |
| M314 N4                | Button held for ~5 s |
| start:workingOnline    | Button pressed in WORKING_ONLINE_READY |
| uploading:\<bytes\>    | Progress of an HTTP upload |
| file:ok                | HTTP upload complete |
| M2001 \<ip\>           | The machine connected to WiFi and got this IP address |

The responses of M-codes sent via `/cmd` are also sent here.

For compatibility with GRBL software the firmware also understands a few GRBL commands:

| Command | Reply |
| ------- | ----- |
| `?`     | `<MPos:x,y,z,...>` with the current position |
| `$I`    | `[xTool D1Pro:ver <version>]` |
| `$$`    | A fixed list of GRBL settings (`$0=1`, `$1=0.03`, ...) |
| `$H`    | Homing (same as `M28`) |

> [!WARNING]
> `$I`, `$H` and `$$` switch the firmware into "USB mode". In this mode no `ok:<STATE>` messages are sent on the WebSocket (tested), the button can no longer pause or stop jobs started via `/cmd`, and `M4` behaves like `M5`. Do not send them via `/cmd`, or send `M17` or `M112 N0` afterwards to leave USB mode.

#### Discovery
##### UDP Broadcast
> [!IMPORTANT]
> After receiving the UDP request on port 20000, the device will first try to reply on TCP port 20001 and only then send the same response on UDP port 20000. If TCP port 20001 is blocked by a firewall the device will wait until the connection timed out before using UDP, creating a 20 second delay.

Besides broadcasts, the device also listens on the multicast group `224.0.1.77`, port 20000.

Broadcast message:
```js
{
  "ip": "192.168.178.211",  // optional, address of the current computer
  "port": 20000,            // optional
  "requestId": 123456       // Request ID (will be included in the response for identification)
}
```

Example:
```bash
$ echo '{"requestId":123456}' | socat - UDP-DATAGRAM:255.255.255.255:20000,broadcast

{
	"requestId":	123456,
	"ip":	"192.168.178.229",
	"name":	"xTool D1 Pro",
	"version":	"40.31.006.01"
}
```


#### GCODE
##### Parser rules
- A line must start with an uppercase `G`, `X` or `M`. **All other lines are silently ignored** (tested), including lines that start with `Y`, `F`, `S`, a space or a comment. A line that starts with `X` repeats the last `G0`/`G1`.
- At most 8 parameters per line are read. Only the letters `X`, `Y`, `Z`, `A`, `F`, `S`, `N` and `U` are recognized.
- Coordinates are in mm and `F` is in mm/min. `G20` (inches) only works in USB mode.
- `G0` and `G1` keep separate feed rates: an `F` on a `G0` line only changes the speed of `G0` moves, and vice versa.
- `S` on a `G1` line is the laser power from 0 to 1000 (0–100 %). On M-code lines the value is used as it is.
- All commands go through the motion queue (512 entries). M-codes are executed in order, after the moves before them.
- In ERROR and TMP_ERROR all G-codes are dropped; M-codes are still executed.
- M-code replies go to the source of the command. For `/cmd` this is the USB serial port, so HTTP clients never see them.

##### G-codes
| Code              | Description |
| ----------------- | ----------- |
| G0 X... Y... F... | Rapid move |
| G1 X... Y... F... S... | Move with the laser on |
| G1.1 X... Y...    | Relative move by X/Y, regardless of `G90`/`G91` *(untested)* |
| G27               | Move to X0 Y0 at 1800 mm/min |
| G90 / G91         | Absolute / relative coordinates |
| G92 X... Y...     | Set the current position (only the given axes) |
| G20 / G21         | Inch / mm, only in USB mode |

Other G-codes (arcs `G2`/`G3`, dwell `G4`, `G28`, ...) are not supported.

##### M-codes
Values in brackets are optional. If a code has a reply, it is sent as listed. Codes with `N`/`S` that set a value report the current value afterwards.

**Jobs and states**
| Code              | Description |
| ----------------- | ----------- |
| M0                | Laser off and stop motion |
| M2, M18           | End of program: laser off, stop motion. After `M17 S1`/`M17 S2` or in USB mode the reply is `ok` + `[MSG:Pgm End]`, also on the WebSocket |
| M16               | Start motion. In IDLE the state changes to WORKING_ONLINE (WORKING_OFFLINE if a file is executed) |
| M17 [S1/S2]       | Same as `M16`, and also sets the "host mode" (0 without `S`) and leaves USB mode |
| M23               | Simulates a short press of the button (event 1) |
| M24               | Executes `/tmp.gcode`, same as `/read?file=/tmp.gcode` |
| M25               | Closes the running file. Commands already in the queue are still executed |
| M108              | Aborts the job, deletes the RAM frame (`M206`), sets the button target back to `/tmp.gcode` and runs `G92 X0 Y0` and `M18`. It **clears the motion queue**: commands queued behind it before it runs are lost (tested) |
| M206 \<lines\>    | Stores a frame in RAM, lines separated by `:`, at most 1023 characters, and changes to WORKING_FRAME_READY. Reply `M206:ok` or `M206:fail` |
| M8 N\<n\>         | n < 100: force the state n (see [Machine states](#machine-states)) without any checks. n ≥ 100: trigger event n - 100 (see the event table), e.g. `M8 N101` = short press, `M8 N102` = holding the button. Afterwards, and also without `N`, the current state is reported as `M8 N<state>` |
| M2004 [S\<n\>]    | Force the state n, same as `M8 N<n>` with n < 100, but without a reply. Without `S` the current state is reported as `M2004 S<state>`. Cannot trigger events |
| M30 [N0/1/2]      | Sets the host mode like `M17 S`, without starting motion. Reply `M30 N<n>` |
| M112 [N0/1]       | USB mode off/on. Reply `M112 N<n>` |
| M15 [N\<n\>]      | Sets an internal flag of the state machine, purpose unknown. Reply `M15 N<n>` |
| M1000 N\<ms\>     | Pauses the command processing for n ms. This blocks the main loop |

**Laser**
| Code              | Description |
| ----------------- | ----------- |
| M3 S\<0–1000\>    | Laser power, constant mode: the laser stays on between moves |
| M4 S\<0–1000\>    | Laser power, dynamic mode: the laser is switched off when the machine stops. In USB mode the same as `M5` |
| M5                | Laser off |
| M9 S\<0–1000\> N\<ms\> | **Fires the laser immediately, without moving**, with power S for n ms. Without `N` the laser is switched off again right away, except in TESTING_MODE, where it stays on for up to 24 h (until `M9 S0` or `M5`) |
| M106 S0/S1        | Cross laser off (`S0`) / on (`S1`) |
| M107              | Reply `M107 <n>`: state of the cross laser output (1 = off) |
| M97 [S0/S1]       | Sets `dotMode` (saved permanently) and switches the cross laser on (`S0`) or off (`S1`). Reply `M97 S<n>` |
| M116              | Reply `M116 X<type> Y<power>`: detected laser module (see [`/getlaserpowerinfo`](#get-getlaserpowerinfo)) |
| M313              | Reply `M313 <voltage>`: voltage of the module ID resistor |
| M324 [N0/1]       | Laser module enable output (GPIO 12). Reply `M324 N<n>` |
| M10 [F\<n\>]      | Unknown laser parameter. Reply `M10 F<n>` |
| M2009 [N\<0–16384\>] [S1] | Unknown laser parameter on the internal 14-bit power scale. `S1` saves it permanently. Reply `M2009 N<n>` |
| M2010 [N\<n\>] [S\<n\>] | Two values from 1000 to 20000, purpose unknown (maybe PWM frequencies). Reply `M2010 N<n> S<n>` |
| M323 [N\<n\>]     | Unknown value. Reply `M323 N<n>` |

**Motion and machine**
| Code              | Description |
| ----------------- | ----------- |
| M28               | Homing. Reply `M28` |
| M101              | Flat surface mode |
| M102 [S\<factor\>] | Rotary mode: Y values are multiplied by the factor (default 0.6), and all moves use the lower rotary acceleration (see `M204`). Not needed if the software already scales Y, as LightBurn does; the factor would be applied on top |
| M98 [X... Y...]   | Offset in mm, saved permanently (see `/system?action=offset`). Reply `M98 X<x> Y<y>` |
| M205 X... Y... [S1] | Working area in mm. `S1` saves it permanently. Reply `M205 X<x> Y<y>` |
| M204 [X... Y... F...] | Accelerations in mm/s², not saved *(untested)*. `X` (default 2500): moves without Y faster than 80 mm/s. `Y` (default 300): all other moves. `F` (default 100): all moves in rotary mode. Reply `M204 X<x> Y<y> U<f>` |
| M6 X0/1 Y0/1      | Enables the limit switches per axis until the next `M319` |
| M19 S\<n\>        | Configures the stepper drivers with the value n. On failure `err:motorDriverX`/`Y` is sent |
| M2008 N\<n\>      | Stepper driver setting for both axes |
| M311              | Reply `M311 L<n> R<n> U<n> D<n>`: four switch inputs, probably the limit switches |
| M125, M126        | Reply `M125 X<n> Y<n>` / `M126 X<n> Y<n>`: unknown values per axis |
| M11               | Reply `M11 X<n>`: state of input GPIO 39 |

**Sensors and settings** (all saved permanently, same as the [`/system`](#get-system) actions)
| Code              | Description |
| ----------------- | ----------- |
| M309 [N1–4]       | `flameAlarmSensitivity`. Reply `M309 N<n>` |
| M310 [N1–4]       | `flameAlarmMode`. Reply `M310 N<n>` |
| M320 [X... Y...]  | Custom thresholds of the flame sensor for sensitivity 4 (lower/upper, at most 3000). Reply `M320 X<n> Y<n>` |
| M321              | Reply `M321 N<n>`: current (smoothed) value of the flame sensor |
| M315 [N0–90]      | `tiltThreshold`. Unlike `/system`, values above 90 are limited to 90. Reply `M315 N<n>` |
| M316 [N0–255]     | `movingThreshold`. Reply `M316 N<n>` |
| M317 [N0/1]       | `tiltStopFlag`. Reply `M317 N<n>` |
| M318 [N0/1]       | `movingStopFlag`. Reply `M318 N<n>` |
| M319 [N0/1]       | `limitStopFlag`. Reply `M319 N<n>` |
| M312 [N\<≤5000\>] | Buzzer frequency setting, plays the tone for 1 s. Reply `M312 N<n>` |
| M314              | Reply `M314 N<n>`: button state |

**Information and connectivity**
| Code              | Description |
| ----------------- | ----------- |
| M99               | Reply `M99 V<version>` |
| M304              | Reply `M304 <serial number>` |
| M100 ["\<name\>"] | Sets the device name (at most 64 characters). Reply `M100 <name>` |
| M2002             | Reply `M2002 <text>` from the network module, probably the IP address |
| M113              | Reply `M113 N<n>`: unknown network status |
| M2000 [N1/N2]     | WiFi scan. The result is sent over USB as `M2000 <count> ...`, the format depends on `N` |
| M2001 "\<SSID\>" "\<PASSWORD\>" | Sets the WiFi configuration and connects (see [WiFi Setup](#wifi-setup)) |
| M2005 \<baud\>    | Sets the baud rate of the USB serial port |
| M2006 [N\<baud\>] [S1] | Sets the baud rate of the USB serial port to 230400, 460800 or 921600. `S1` saves it permanently. Reply `M2006 N<baud>` |
| M2003, M302       | Internals of a serial port, purpose unknown |

**Do not use**
| Code              | Description |
| ----------------- | ----------- |
| M303 \<serial\>   | Overwrites the serial number |
| M2007 [N\<n\>]    | Overwrites `/tmp.gcode` with a test file (`M17S1`, `G91` and n test lines, default 1024). Reply `M2007 N<n>` |
| M322 \<data\>     | Sends data to an internal UART and returns the answer for 1 s (debugging) |
| M103 S, M104 S, M105 X Y, M301 X Y Z | Switch internal outputs directly (I/O expander and GPIOs, `M301` probably the status LED) |

`M1`, `M7`, `M20`, `M21` are accepted and ignored. `M22` is dropped by the parser.
