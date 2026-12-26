import type {
    AppSettings,
    DeviceDetails,
    DeviceSettings,
    DeviceSnapshot,
    DiscoveredDevice,
    JogDirection,
    Notice,
    Result,
    WifiNetwork,
} from './types.ts';

/** Methods the renderer can invoke in the main process. Each one is an IPC channel with the same name. */
export interface InvokeApi {
    getSettings(): Promise<AppSettings>;
    saveSettings(patch: Partial<AppSettings>): Promise<AppSettings>;

    discoverDevices(): Promise<DiscoveredDevice[]>;
    connect(address: string): Promise<Result>;
    disconnect(): Promise<void>;
    getSnapshot(): Promise<DeviceSnapshot>;

    /** Opens a file dialog and uploads the chosen file. Resolves with ok: false and an empty error if canceled. */
    chooseAndUploadJob(): Promise<Result>;
    uploadJobFile(filePath: string): Promise<Result>;
    start(): Promise<Result>;
    /** Tells whether the job was started after a start request from LightBurn. */
    answerStartRequest(started: boolean): Promise<void>;
    frame(): Promise<Result>;
    exitFrame(): Promise<Result>;
    pause(): Promise<Result>;
    resume(): Promise<Result>;
    stop(): Promise<Result>;
    resetError(): Promise<Result>;
    move(direction: JogDirection): Promise<Result>;
    setLaserSpot(on: boolean): Promise<Result>;

    getDeviceDetails(): Promise<Result<DeviceDetails>>;
    saveDeviceSetting<K extends keyof DeviceSettings>(key: K, value: DeviceSettings[K]): Promise<Result>;
    setDeviceName(name: string): Promise<Result>;
    /**
     * Moves the connected device to another WiFi network and connects to it
     * there. Resolves once the device was found again or the search timed out.
     */
    changeWifi(ssid: string, password: string): Promise<Result>;
    /** Opens a file dialog and uploads the chosen firmware. Resolves with ok: false and an empty error if canceled. */
    chooseAndUpdateFirmware(): Promise<Result>;

    /** Only for the setup mode: a scan disconnects the device from its current network. */
    scanWifiNetworks(): Promise<Result<WifiNetwork[]>>;
    setupWifi(ssid: string, password: string): Promise<Result>;
}

export const INVOKE_CHANNELS = [
    'getSettings',
    'saveSettings',
    'discoverDevices',
    'connect',
    'disconnect',
    'getSnapshot',
    'chooseAndUploadJob',
    'uploadJobFile',
    'start',
    'answerStartRequest',
    'frame',
    'exitFrame',
    'pause',
    'resume',
    'stop',
    'resetError',
    'move',
    'setLaserSpot',
    'getDeviceDetails',
    'saveDeviceSetting',
    'setDeviceName',
    'changeWifi',
    'chooseAndUpdateFirmware',
    'scanWifiNetworks',
    'setupWifi',
] as const satisfies readonly (keyof InvokeApi)[];

export const EVENT_CHANNELS = {
    snapshot: 'event:snapshot',
    notice: 'event:notice',
    startRequest: 'event:startRequest',
} as const;

export interface XtoolApi extends InvokeApi {
    onSnapshot(callback: (snapshot: DeviceSnapshot) => void): () => void;
    onNotice(callback: (notice: Notice) => void): () => void;
    /** LightBurn wants to start the uploaded job, which has to be confirmed first. */
    onStartRequest(callback: () => void): () => void;
    /** Path of a file dropped into the window. */
    getPathForFile(file: File): string;
}
