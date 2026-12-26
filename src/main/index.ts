import { BrowserWindow, Notification, app, dialog, ipcMain, net, shell } from 'electron';
import { existsSync, watch, writeFileSync } from 'node:fs';
import path from 'node:path';
import icon from '../../resources/icon.png?asset';
import { EVENT_CHANNELS, INVOKE_CHANNELS, type InvokeApi } from '../shared/api.ts';
import type { AppSettings, JobOrigin, MachineState, Notice, Result } from '../shared/types.ts';
import { CubiioBridge } from './cubiio-bridge.ts';
import { isLightBurnFrame, wrapLightBurnFrame } from './device/lightburn.ts';
import { DeviceSession } from './device/session.ts';
import { scanDevices } from './discovery.ts';
import { GrblBridge } from './grbl-bridge.ts';
import { sendJob, testWebhook } from './home-assistant.ts';
import { SettingsStore, getConfigDir } from './settings.ts';
import { scanWifiNetworks, setupWifi } from './wifi-setup.ts';

/** LightBurn saves the jobs of Cubiio profiles as .cub or .txt. */
const GCODE_EXTENSIONS = ['gcode', 'gc', 'g', 'nc', 'cub', 'txt'];
const WATCHED_FILES = ['upload.gcode', 'upload.cub'];
/** Saving the watched file triggers several change events. */
const WATCHED_FILE_DEBOUNCE_MS = 2000;

const configDir = getConfigDir();
const settings = new SettingsStore(path.join(configDir, 'config.json'));
const session = new DeviceSession({
    getSettings: () => settings.get(),
});
let mainWindow: BrowserWindow | null = null;

/** States in which a job was started and is not finished. */
const JOB_RUNNING_STATES: MachineState[] = ['workingOffline', 'paused', 'busy'];

const grblBridge = new GrblBridge({
    getState: () => {
        const { state, busy } = session.snapshot();
        if (state === 'paused') return 'Hold:0';
        return busy !== null || state === 'framing' || JOB_RUNNING_STATES.includes(state) ? 'Run' : 'Idle';
    },
    onStarted: () => {
        sendNotice({ level: 'info', title: 'Receiving from LightBurn', message: 'Please wait until the transmission is complete.' });
    },
    onJob: async gcode => {
        const upload = session.uploadJob(gcode, 'LightBurn upload', 'lightburn');
        if (!settings.get().grblStartJobs) await upload;
        else if (await startFromLightBurn(upload)) await waitForJobEnd();
    },
    // The GRBL profile already moves to the job origin that is set in LightBurn
    onFrame: gcode => void frameFromLightBurn(gcode, 'absolute'),
    onTimeout: () => {
        sendNotice({ level: 'error', title: 'LightBurn transmission failed', message: 'The job was not received completely.', desktop: true });
    },
    pause: () => void session.pause(),
    resume: () => void session.resume(),
    stop: () => {
        // LightBurn also sends this if nothing is running
        if (session.snapshot().actions.stop) void session.stop();
    },
    home: () => void moveFromLightBurn(() => session.move('home')),
    moveBy: (x, y, speed) => void moveFromLightBurn(() => session.moveBy(x, y, speed)),
    moveTo: () => notifyUnknownPosition(),
});

/** Resolves the start request that is shown in the window. */
let answerStartRequest: ((started: boolean) => void) | null = null;

/** The last upload from LightBurn, which only follows with a second request if it should be started. */
let cubiioUpload: { frame: string } | { job: Promise<Result> } | null = null;

const cubiioBridge = new CubiioBridge({
    getStatus: () => {
        const { state, busy, progress } = session.snapshot();
        return {
            // Must stay false in WORKING_FRAME_READY, because the job is started from there
            busy: busy !== null || state === 'framing' || JOB_RUNNING_STATES.includes(state),
            paused: state === 'paused',
            progress: (progress?.percent ?? 0) / 100,
        };
    },
    upload: gcode => {
        cubiioUpload = null;
        if (!session.snapshot().actions.upload) {
            sendNotice({ level: 'warning', title: 'Upload refused', message: 'LightBurn can only send jobs while the device is ready.', desktop: true });
            return false;
        }
        cubiioUpload = isLightBurnFrame(gcode) ? { frame: gcode } : { job: session.uploadJob(gcode, 'LightBurn upload', 'lightburn') };
        return true;
    },
    run: () => {
        const upload = cubiioUpload;
        cubiioUpload = null;
        if (!upload) return false;
        void ('frame' in upload ? frameFromLightBurn(upload.frame, settings.get().cubiioJobOrigin) : startFromLightBurn(upload.job));
        return true;
    },
    pause: () => accept(session.pause()),
    resume: () => accept(session.resume()),
    stop: () => accept(session.stop()),
    home: () => accept(moveFromLightBurn(() => session.move('home'))),
    moveBy: (x, y, speed) => accept(moveFromLightBurn(() => session.moveBy(x, y, speed))),
    moveTo: () => {
        notifyUnknownPosition();
        return true;
    },
});

function notifyUnknownPosition(): void {
    sendNotice({
        level: 'warning',
        title: 'Not supported',
        message: 'The device does not know its position. Jobs always start at the current position; use the arrow buttons to move.',
        desktop: true,
    });
}

/** LightBurn does not wait for the result of an action; errors are shown as notices by the session. */
function accept(action: Promise<Result>): boolean {
    void action;
    return true;
}

/**
 * Only uploads the frame. It is started with the button on the device or in the
 * app, because the computer with LightBurn is often too far away to see it.
 */
async function frameFromLightBurn(gcode: string, origin: JobOrigin): Promise<void> {
    const { dotMode } = session.snapshot();
    const frame = wrapLightBurnFrame(gcode, { dotMode, dotPower: settings.get().laserSpotIntensity * 10, origin });
    if (!(await session.uploadFrame(frame)).ok) return;
    sendNotice({
        level: 'info',
        title: 'Frame ready',
        message: 'Press the button on the device or "Frame" in the app to trace the outline.',
        desktop: true,
    });
}

/** Starts the job after the upload. Resolves with false if it was not started, e.g. because the user declined. */
async function startFromLightBurn(upload: Promise<Result>): Promise<boolean> {
    if (!(await upload).ok) return false;
    if (!settings.get().confirmStart) return (await session.start()).ok;
    if (!mainWindow) return false;

    answerStartRequest?.(false);
    const answer = new Promise<boolean>(resolve => (answerStartRequest = resolve));
    showWindow();
    mainWindow.webContents.send(EVENT_CHANNELS.startRequest);
    return answer;
}

function waitForJobEnd(): Promise<void> {
    return new Promise(resolve => {
        const check = () => {
            const { connection, state } = session.snapshot();
            if (connection === 'connected' && JOB_RUNNING_STATES.includes(state)) return;
            session.off('snapshot', check);
            resolve();
        };
        session.on('snapshot', check);
        check();
    });
}

/** The frame mode stays active after framing from LightBurn, but it has no button to leave it. */
async function moveFromLightBurn(move: () => Promise<Result>): Promise<Result> {
    if (session.snapshot().actions.exitFrame) {
        const result = await session.exitFrame();
        if (!result.ok) return result;
    }
    return move();
}

function createWindow(): BrowserWindow {
    const window = new BrowserWindow({
        width: 500,
        height: 730,
        minWidth: 460,
        minHeight: 560,
        title: 'xTool Connect',
        icon,
        show: false,
        backgroundColor: '#313338',
        webPreferences: {
            preload: path.join(__dirname, '../preload/index.js'),
            sandbox: true,
            contextIsolation: true,
            nodeIntegration: false,
        },
    });
    if (app.isPackaged) window.removeMenu();

    window.once('ready-to-show', () => window.show());
    window.webContents.setWindowOpenHandler(({ url }) => {
        if (url.startsWith('https://')) void shell.openExternal(url);
        return { action: 'deny' };
    });
    window.webContents.on('will-navigate', (event, url) => {
        if (url !== window.webContents.getURL()) event.preventDefault();
    });

    if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
        void window.loadURL(process.env.ELECTRON_RENDERER_URL);
    } else {
        void window.loadFile(path.join(__dirname, '../renderer/index.html'));
    }
    window.on('closed', () => {
        answerStartRequest?.(false);
        if (mainWindow === window) mainWindow = null;
    });
    return window;
}

/** Notifications of the current alarm. The reference also keeps their buttons working. */
const alarmNotifications = new Set<Notification>();

/** Closes the notifications once the alarm was acknowledged, in the app or on the device. */
function closeAlarmNotifications(): void {
    for (const notification of alarmNotifications) notification.close();
    alarmNotifications.clear();
}

function showWindow(): void {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
}

function sendNotice(notice: Notice): void {
    mainWindow?.webContents.send(EVENT_CHANNELS.notice, notice);

    // Desktop notifications are only needed when the window is not in front, except for alarms
    const inFront = mainWindow?.isFocused() && mainWindow.isVisible();
    if (notice.desktop && settings.get().desktopNotifications && (!inFront || notice.critical) && Notification.isSupported()) {
        const notification = new Notification({
            title: notice.title,
            body: notice.message,
            icon,
            urgency: notice.critical ? 'critical' : 'normal',
            actions: notice.acknowledgeable ? [{ type: 'button', text: 'Acknowledge alarm' }] : [],
        });
        notification.on('click', showWindow);
        if (notice.acknowledgeable) {
            notification.on('action', () => {
                if (session.snapshot().actions.resetError) void session.resetError();
            });
            alarmNotifications.add(notification);
        }
        notification.show();
    }
}

function updateBridges(current: AppSettings = settings.get()): void {
    const connected = session.snapshot().connection === 'connected';
    for (const [bridge, enabled] of [
        [grblBridge, current.grblBridgeEnabled],
        [cubiioBridge, current.cubiioBridgeEnabled],
    ] as const) {
        const shouldRun = enabled && connected;
        if (shouldRun && !bridge.running) bridge.start();
        else if (!shouldRun && bridge.running) bridge.stop();
    }
}

/** Uploads the job whenever LightBurn overwrites this file ("Save GCode"). */
function watchUploadFile(name: string): void {
    const file = path.join(configDir, name);
    if (!existsSync(file)) writeFileSync(file, '');
    let debounce: NodeJS.Timeout | null = null;
    watch(file, event => {
        if (event !== 'change' || debounce) return;
        debounce = setTimeout(() => {
            debounce = null;
            if (session.snapshot().connection === 'connected') void session.uploadJobFile(file, 'watchedFile');
        }, WATCHED_FILE_DEBOUNCE_MS);
    });
}

/** Uses the network stack of Chromium, which accepts certificates that are trusted by the system. */
const fetchWithSystemCertificates = (url: string, init: RequestInit) => net.fetch(url, init);

async function checkWebhook(url: string): Promise<void> {
    if (!url) return;
    const result = await testWebhook(fetchWithSystemCertificates, url);
    sendNotice(
        result.ok
            ? { level: 'success', title: 'Connected to Home Assistant', message: 'Uploaded jobs will be reported from now on.' }
            : { level: 'error', title: 'Home Assistant not connected', message: result.error },
    );
}

function canceled(): Result {
    return { ok: false, error: '' };
}

const handlers: InvokeApi = {
    getSettings: async () => settings.get(),
    saveSettings: async patch => {
        const previousWebhookUrl = settings.get().homeAssistantWebhookUrl;
        const updated = settings.update(patch);
        updateBridges(updated);
        if (updated.homeAssistantWebhookUrl !== previousWebhookUrl) void checkWebhook(updated.homeAssistantWebhookUrl);
        return updated;
    },

    discoverDevices: () => scanDevices(),
    connect: async address => {
        settings.update({ deviceAddress: address.trim() });
        return session.connect(address);
    },
    disconnect: async () => session.disconnect(),
    getSnapshot: async () => session.snapshot(),

    chooseAndUploadJob: async () => {
        const options = {
            title: 'Upload job',
            filters: [{ name: 'G-code', extensions: GCODE_EXTENSIONS }],
            properties: ['openFile' as const],
        };
        const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
        const file = result.filePaths[0];
        if (result.canceled || !file) return canceled();
        return session.uploadJobFile(file, 'app');
    },
    uploadJobFile: async filePath => {
        const extension = path.extname(String(filePath)).slice(1).toLowerCase();
        if (!GCODE_EXTENSIONS.includes(extension)) {
            const error = `Only G-code files (${GCODE_EXTENSIONS.map(e => `.${e}`).join(', ')}) can be uploaded.`;
            sendNotice({ level: 'error', title: 'Unsupported file type', message: error });
            return { ok: false, error };
        }
        return session.uploadJobFile(filePath, 'app');
    },
    start: () => session.start(),
    answerStartRequest: async started => {
        answerStartRequest?.(started);
        answerStartRequest = null;
    },
    frame: () => session.frame(),
    exitFrame: () => session.exitFrame(),
    pause: () => session.pause(),
    resume: () => session.resume(),
    stop: () => session.stop(),
    resetError: () => session.resetError(),
    move: direction => session.move(direction),
    setLaserSpot: on => session.setLaserSpot(Boolean(on)),

    getDeviceDetails: () => session.getDeviceDetails(),
    saveDeviceSetting: (key, value) => session.saveDeviceSetting(key, value),
    setDeviceName: name => session.setDeviceName(String(name)),
    changeWifi: async (ssid, password) => {
        const result = await session.changeWifi(String(ssid), String(password));
        if (!result.ok) return result;
        settings.update({ deviceAddress: result.value });
        return { ok: true, value: undefined };
    },
    chooseAndUpdateFirmware: async () => {
        const options = {
            title: 'Select firmware file',
            filters: [{ name: 'Firmware', extensions: ['bin'] }],
            properties: ['openFile' as const],
        };
        const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
        const file = result.filePaths[0];
        if (result.canceled || !file) return canceled();
        return session.updateFirmware(file);
    },

    scanWifiNetworks: () => scanWifiNetworks(),
    setupWifi: (ssid, password) => setupWifi(String(ssid), String(password)),
};

if (!app.requestSingleInstanceLock()) {
    app.quit();
} else {
    app.on('second-instance', showWindow);

    app.whenReady().then(() => {
        if (process.platform === 'win32') app.setAppUserModelId('xtool-connect');

        for (const channel of INVOKE_CHANNELS) {
            const handler = handlers[channel] as (...args: unknown[]) => unknown;
            ipcMain.handle(channel, (_event, ...args: unknown[]) => handler(...args));
        }

        session.on('snapshot', snapshot => {
            mainWindow?.webContents.send(EVENT_CHANNELS.snapshot, snapshot);
            updateBridges();
            if (snapshot.alarm === null) closeAlarmNotifications();
        });
        session.on('notice', sendNotice);
        session.on('jobUploaded', async (summary, profile) => {
            const url = settings.get().homeAssistantWebhookUrl;
            if (!url) return;
            const result = await sendJob(fetchWithSystemCertificates, url, summary, profile);
            if (!result.ok) sendNotice({ level: 'warning', title: 'Job not sent to Home Assistant', message: result.error });
        });

        mainWindow = createWindow();
        for (const name of WATCHED_FILES) watchUploadFile(name);

        const { autoConnect, deviceAddress } = settings.get();
        if (autoConnect && deviceAddress) void session.connect(deviceAddress);

        app.on('activate', () => {
            if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
        });
    });

    app.on('window-all-closed', () => {
        session.disconnect();
        grblBridge.stop();
        cubiioBridge.stop();
        if (process.platform !== 'darwin') app.quit();
    });
}
