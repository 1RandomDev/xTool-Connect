/**
 * Types shared between the main process, the preload script and the renderer.
 * Everything here must be serializable, because it crosses the IPC boundary.
 */

/** Firmware state, see "Machine states" in XTOOL_PROTOCOL.md. */
export type MachineState =
    | 'unknown'
    | 'idle'
    | 'downloading'
    | 'workingOnline'
    | 'paused'
    | 'error'
    | 'tmpError'
    | 'testing'
    | 'workingOffline'
    | 'updating'
    | 'workingOnlineReady'
    | 'apConfig'
    | 'frameReady'
    | 'framing'
    /** The device works (get_working_sta = 2), but it is unknown whether a job runs, is paused or the frame mode is active. */
    | 'busy';

export type ConnectionState = 'disconnected' | 'connecting' | 'connected' | 'lost';

/** "unknown": the device is in ERROR, but did not report which sensor was triggered. */
export type AlarmKind = 'tilt' | 'moving' | 'limit' | 'flame' | 'motorDriverX' | 'motorDriverY' | 'gSensor' | 'unknown';

/** A long-running operation started by the app; buttons are locked while it runs. */
export type BusyKind = 'uploading' | 'starting' | 'framing' | 'stopping' | 'pausing' | 'resuming' | 'updatingFirmware' | 'changingWifi';

export type JogDirection = 'up' | 'down' | 'left' | 'right' | 'home';

export type JobSource = 'app' | 'lightburn' | 'watchedFile';

/** Point of the job that is placed at the current head position, or "absolute" for the origin of the workspace. */
export const JOB_ORIGINS = [
    'absolute',
    'topLeft',
    'top',
    'topRight',
    'left',
    'center',
    'right',
    'bottomLeft',
    'bottom',
    'bottomRight',
] as const;
export type JobOrigin = (typeof JOB_ORIGINS)[number];

export interface Bounds {
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
}

export interface JobSummary {
    name: string;
    source: JobSource;
    sizeBytes: number;
    lineCount: number;
    /** Estimated run time without acceleration; real jobs usually take longer. */
    estimatedSeconds: number;
    /**
     * Bounds of the moves with the laser on (or of all moves if there are none), relative to the point the user aims at.
     * The offset between cross laser and engraving laser is not included.
     */
    bounds: Bounds | null;
    /** Positioning mode whose offset the job contains, or null if it fits both modes. */
    forDotMode?: boolean | null;
    /** Lines the firmware will ignore, e.g. lines starting with "Y" or "S" that could not be fixed. */
    ignoredLines: number;
    /** Lines that were rewritten so that the firmware does not ignore them. */
    fixedLines: number;
    /** G/M codes in the file that the firmware does not support. */
    unsupportedCommands: string[];
    uploadedAt: number;
}

export interface JobProgress {
    /** 0 to 100. */
    percent: number;
    elapsedSeconds: number;
    remainingSeconds: number | null;
    /** False if no G-code analysis is available and only the (unreliable) firmware value is shown. */
    estimated: boolean;
}

/** What the user can do right now. Computed in the main process from the device state. */
export interface DeviceActions {
    upload: boolean;
    start: boolean;
    frame: boolean;
    /** Leave WORKING_FRAME_READY. */
    exitFrame: boolean;
    pause: boolean;
    resume: boolean;
    stop: boolean;
    resetError: boolean;
    move: boolean;
    laserSpot: boolean;
}

export interface DeviceSnapshot {
    connection: ConnectionState;
    address: string | null;
    deviceName: string;
    state: MachineState;
    /** False if the state was inferred from polling instead of a WebSocket message. */
    stateConfirmed: boolean;
    alarm: AlarmKind | null;
    /** Framing uses a weak laser dot instead of the cross laser. */
    dotMode: boolean;
    laserSpotOn: boolean;
    job: JobSummary | null;
    progress: JobProgress | null;
    busy: BusyKind | null;
    actions: DeviceActions;
}

export type NoticeLevel = 'info' | 'success' | 'warning' | 'error';

/** A message for the user, shown as a toast and optionally as a desktop notification. */
export interface Notice {
    level: NoticeLevel;
    title: string;
    message: string;
    /** Also show a desktop notification (if enabled in the settings). */
    desktop?: boolean;
    critical?: boolean;
    /** Offers a button that acknowledges the alarm. The notice disappears when the alarm is over. */
    acknowledgeable?: boolean;
}

export interface AppSettings {
    deviceAddress: string;
    autoConnect: boolean;
    /** Jog speed in mm/s. */
    moveSpeed: number;
    /** Jog distance in mm. */
    moveDistance: number;
    /** Power of the laser spot in percent (1-10). */
    laserSpotIntensity: number;
    /** Emulated GRBL controller for LightBurn. */
    grblBridgeEnabled: boolean;
    /** Start jobs from the GRBL bridge after the upload. Otherwise they wait for the button on the device or in the app. */
    grblStartJobs: boolean;
    /** Emulated Cubiio 2 for LightBurn. */
    cubiioBridgeEnabled: boolean;
    /** Replaces "Start From" and "Job Origin", which LightBurn does not offer for Cubiio profiles. */
    cubiioJobOrigin: JobOrigin;
    /** Position of the cross laser relative to the engraving laser in mm. Jobs are shifted by it in cross mode. */
    laserOffsetX: number;
    laserOffsetY: number;
    desktopNotifications: boolean;
    /** Ask before a job is started from the app. */
    confirmStart: boolean;
    /** Rewrite lines that start with Y, F or S, which the firmware would ignore. */
    fixModalLines: boolean;
    /** Webhook of the xTool integration in Home Assistant, or empty. */
    homeAssistantWebhookUrl: string;
}

export interface DeviceInfo {
    deviceName: string;
    deviceModel: string;
    laserPower: number;
    laserType: 'diode' | 'infrared';
    firmwareVersion: string;
    serialNumber: string;
    macAddress: string;
    ipAddress: string;
    sdCard: boolean;
}

export interface DeviceSettings {
    /** 0 = cross laser, 1 = laser dot. */
    positioningMode: 0 | 1;
    /** 1 = high, 2 = low, 3 = off, 4 = custom thresholds. */
    flameAlarmSensitivity: 1 | 2 | 3 | 4;
    /** 1 = no reaction, 2 = buzzer only, 3 = stop and ERROR. */
    flameAlarmMode: 1 | 2 | 3;
    tiltStopFlag: boolean;
    movingStopFlag: boolean;
    limitStopFlag: boolean;
    tiltThreshold: number;
    movingThreshold: number;
}

export interface DeviceDetails {
    info: DeviceInfo;
    settings: DeviceSettings;
}

export interface DiscoveredDevice {
    name: string;
    ip: string;
    version?: string;
}

export interface WifiNetwork {
    ssid: string;
    quality: number;
}

export type Result<T = void> = { ok: true; value: T } | { ok: false; error: string };
