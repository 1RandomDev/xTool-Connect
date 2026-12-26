/**
 * Connection to one device and the single source of truth for its state.
 *
 * The firmware reports state changes on the WebSocket, but stays silent while
 * get_working_sta is 1 (WORKING_ONLINE, e.g. while jogging). The session
 * therefore also polls get_working_sta and corrects the state if a message
 * was missed. Polling doubles as the heartbeat.
 */
import { EventEmitter } from 'node:events';
import { openAsBlob } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
    AlarmKind,
    AppSettings,
    BusyKind,
    ConnectionState,
    DeviceActions,
    DeviceDetails,
    DeviceSettings,
    DeviceSnapshot,
    JobProgress,
    JobSource,
    JobSummary,
    JogDirection,
    MachineState,
    Notice,
    Result,
} from '../../shared/types.ts';
import { scanDevices } from '../discovery.ts';
import { buildFrameGcode } from './frame.ts';
import { analyzeGcode, frameBounds, normalizeGcode, type GcodeProfile } from './gcode.ts';
import { detectOffset, isZero, shiftJob } from './laser-offset.ts';
import { convertCubiioJob, isCubiioJob } from './lightburn.ts';
import { ProgressEstimator } from './progress.ts';
import { buildWifiCommand } from './wifi.ts';
import { XtoolClient, errorMessage } from './xtool-client.ts';

const POLL_INTERVAL_ACTIVE_MS = 1000;
const POLL_INTERVAL_IDLE_MS = 2000;
/** Consecutive failed polls until the connection counts as lost. */
const MAX_POLL_FAILURES = 3;
const RECONNECT_INTERVAL_MS = 5000;
const CONNECT_TIMEOUT_MS = 4000;
/** Laser spot duration in ms; the firmware has no "on until off" for M9. */
const LASER_SPOT_DURATION = 1_000_000_000_000;
/**
 * M108 clears the motion queue when it runs, so commands sent right after it
 * would be lost. In IDLE the queue is empty and M108 runs within milliseconds.
 */
const M108_SETTLE_MS = 500;
/** Time the device gets to leave the old network before the search starts. */
const WIFI_LEAVE_MS = 3000;
/** The firmware gives up connecting after 15 s; the rest is for DHCP and the discovery. */
const WIFI_SEARCH_TIMEOUT_MS = 45_000;

const STATE_BY_NAME: Record<string, MachineState> = {
    NONE: 'unknown',
    IDLE: 'idle',
    DOWNLOADING: 'downloading',
    WORKING_ONLINE: 'workingOnline',
    PAUSING: 'paused',
    ERROR: 'error',
    TMP_ERROR: 'tmpError',
    TESTING_MODE: 'testing',
    WORKING_OFFLINE: 'workingOffline',
    '': 'updating',
    WORKING_ONLINE_READY: 'workingOnlineReady',
    AP_NET_CONFIG: 'apConfig',
    WORKING_FRAME_READY: 'frameReady',
    WORKING_FRAMING: 'framing',
};

interface Alarm {
    kind: AlarmKind;
    title: string;
    message: string;
}

const ALARMS: Record<string, Alarm> = {
    'err:tiltCheck': { kind: 'tilt', title: 'Tilt detected', message: 'The job was aborted because the device was tilted.' },
    'err:movingCheck': { kind: 'moving', title: 'Movement detected', message: 'The job was aborted because the device was moved.' },
    'err:limitCheck': { kind: 'limit', title: 'Limit reached', message: 'The job was aborted because a limit switch was triggered.' },
    'err:flameCheck': {
        kind: 'flame',
        title: 'Flame detected',
        message: 'The job was aborted because a flame was detected. Check the device immediately.',
    },
    'err:motorDriverX': { kind: 'motorDriverX', title: 'Motor driver error', message: 'The X stepper driver reported an error.' },
    'err:motorDriverY': { kind: 'motorDriverY', title: 'Motor driver error', message: 'The Y stepper driver reported an error.' },
    'err:gSensor': { kind: 'gSensor', title: 'Sensor error', message: 'The accelerometer could not be initialized.' },
};

/**
 * The err: messages are not sent in WORKING_ONLINE, so an alarm while jogging
 * or homing only shows up as ok:ERROR.
 */
const UNKNOWN_ALARM: Alarm = {
    kind: 'unknown',
    title: 'Movement stopped by an alarm',
    message: 'Probably a limit switch was triggered. The device does not report the exact reason while the laser is being moved, so check the device.',
};

/** Alarms that change the state to ERROR; the other ones cannot be reset. */
const SENSOR_ALARMS: AlarmKind[] = ['tilt', 'moving', 'limit', 'flame', 'unknown'];

const JOG_VECTORS: Record<Exclude<JogDirection, 'home'>, [number, number]> = {
    up: [0, -1],
    down: [0, 1],
    left: [-1, 0],
    right: [1, 0],
};
const MAX_JOG_DISTANCE = 430;

const JOB_STATES: MachineState[] = ['workingOffline', 'paused'];
/** States in which get_working_sta is not 0. */
const WORKING_STATES: MachineState[] = ['workingOnline', 'workingOffline', 'paused', 'frameReady', 'framing', 'workingOnlineReady', 'busy'];
/** States that get_working_sta reports as 2 or 1 (see XTOOL_PROTOCOL.md). */
const STATES_WORKING_2: MachineState[] = ['workingOffline', 'paused', 'frameReady', 'framing', 'busy'];
const STATES_WORKING_1: MachineState[] = ['workingOnline', 'paused', 'frameReady', 'framing', 'workingOnlineReady'];

interface LoadedJob {
    summary: JobSummary;
    profile: GcodeProfile | null;
}

interface SessionEvents {
    snapshot: [DeviceSnapshot];
    notice: [Notice];
    jobUploaded: [JobSummary, GcodeProfile];
}

/** Measures how long a job has been running, without pauses. */
class JobClock {
    private startedAt: number | null = null;
    private pausedAt: number | null = null;
    private pausedTotal = 0;

    get started(): boolean {
        return this.startedAt !== null;
    }

    start(alreadyElapsedSeconds = 0): void {
        this.startedAt = Date.now() - alreadyElapsedSeconds * 1000;
        this.pausedAt = null;
        this.pausedTotal = 0;
    }

    pause(): void {
        if (this.startedAt !== null && this.pausedAt === null) this.pausedAt = Date.now();
    }

    resume(): void {
        if (this.pausedAt !== null) {
            this.pausedTotal += Date.now() - this.pausedAt;
            this.pausedAt = null;
        }
    }

    reset(): void {
        this.startedAt = null;
        this.pausedAt = null;
        this.pausedTotal = 0;
    }

    seconds(): number {
        if (this.startedAt === null) return 0;
        const end = this.pausedAt ?? Date.now();
        return Math.max(0, (end - this.startedAt - this.pausedTotal) / 1000);
    }
}

export class DeviceSession extends EventEmitter<SessionEvents> {
    private readonly getSettings: () => AppSettings;

    private client: XtoolClient | null = null;
    private socket: WebSocket | null = null;
    /** Incremented on every connect and disconnect, so that late callbacks of old connections are ignored. */
    private generation = 0;
    private connection: ConnectionState = 'disconnected';
    private address: string | null = null;
    private pollTimer: NodeJS.Timeout | null = null;
    private pollFailures = 0;
    /** Polling is suspended while the HTTP server is busy with an upload. */
    private pollSuspended = 0;
    private reconnectTimer: NodeJS.Timeout | null = null;
    /** Address that is reconnected automatically after a lost connection; cleared by connect() and disconnect(). */
    private reconnectAddress: string | null = null;

    /** The device is being searched after a WiFi change; cleared by connect() and disconnect(). */
    private wifiSearchActive = false;

    private deviceName = '';
    private state: MachineState = 'unknown';
    private stateConfirmed = false;
    private alarm: AlarmKind | null = null;
    private dotMode = false;
    private laserSpotOn = false;
    /**
     * The job that was uploaded since the app was opened. It is kept when the
     * connection is lost, because it may still be running.
     */
    private job: LoadedJob | null = null;
    private busy: BusyKind | null = null;
    private stopRequested = false;
    /** Line counter seen in the state "busy"; a change means that a job is running. */
    private busyLine: number | null = null;
    private progress: JobProgress | null = null;
    private estimator: ProgressEstimator | null = null;
    private readonly clock = new JobClock();
    private readonly stateWaiters = new Set<() => void>();

    constructor(options: { getSettings: () => AppSettings }) {
        super();
        this.getSettings = options.getSettings;
    }

    // ---------------------------------------------------------------- Connection

    async connect(address: string): Promise<Result> {
        this.stopReconnecting();
        // Another device does not have the job
        if (address.trim() !== this.address) this.job = null;
        return this.open(address);
    }

    /** Disconnects and stops reconnecting. */
    disconnect(): void {
        this.stopReconnecting();
        this.close();
        this.emitSnapshot();
    }

    /**
     * @param previousState State before the connection was lost. It is kept if
     *     it fits the working state of the device, because get_working_sta alone
     *     cannot tell a running job from a paused job or the frame mode.
     */
    private async open(address: string, previousState: MachineState | null = null): Promise<Result> {
        this.close();
        const generation = ++this.generation;
        this.address = address.trim();
        this.connection = 'connecting';
        this.emitSnapshot();

        const client = new XtoolClient(this.address);
        try {
            await client.ping(CONNECT_TIMEOUT_MS);
            const socket = await openWebSocket(client.webSocketUrl, CONNECT_TIMEOUT_MS);
            if (generation !== this.generation) {
                socket.close();
                return { ok: false, error: 'Connection attempt was canceled.' };
            }
            this.client = client;
            this.attachSocket(socket, generation);

            await this.loadInitialState(client, previousState);
            if (generation !== this.generation) return { ok: false, error: 'Connection attempt was canceled.' };

            this.connection = 'connected';
            this.pollFailures = 0;
            console.log(`Connected to ${this.address}`);
            this.emitSnapshot();
            this.schedulePoll(generation);
            return { ok: true, value: undefined };
        } catch (err) {
            if (generation === this.generation) {
                this.teardown();
                this.connection = 'disconnected';
                this.emitSnapshot();
            }
            console.error(`Connecting to ${address} failed:`, err);
            return { ok: false, error: errorMessage(err) };
        }
    }

    private attachSocket(socket: WebSocket, generation: number): void {
        this.socket = socket;
        socket.addEventListener('message', event => {
            if (generation === this.generation && this.socket === socket) this.handleMessage(String(event.data));
        });
        socket.addEventListener('close', event => {
            if (generation !== this.generation || this.socket !== socket) return;
            console.warn(`WebSocket closed (code ${event.code}${event.reason ? `, ${event.reason}` : ''})`);
            this.socket = null;
            if (this.connection === 'connected') void this.reopenSocket(generation);
        });
    }

    /**
     * Opens the WebSocket again without dropping the session. Messages sent in
     * the meantime are lost; polling corrects the state.
     */
    private async reopenSocket(generation: number): Promise<void> {
        for (let attempt = 1; attempt <= 3; attempt++) {
            await sleep(attempt * 1000);
            const client = this.client;
            if (generation !== this.generation || !client) return;
            try {
                const socket = await openWebSocket(client.webSocketUrl, CONNECT_TIMEOUT_MS);
                if (generation !== this.generation) {
                    socket.close();
                    return;
                }
                this.attachSocket(socket, generation);
                console.log('WebSocket reconnected');
                return;
            } catch (err) {
                console.warn(`Reopening the WebSocket failed (attempt ${attempt}):`, errorMessage(err));
            }
        }
        if (generation === this.generation) this.connectionLost();
    }

    private close(): void {
        this.generation++;
        if (this.connection === 'connected') console.log(`Disconnected from ${this.address}`);
        this.teardown();
        this.connection = 'disconnected';
    }

    snapshot(): DeviceSnapshot {
        return {
            connection: this.connection,
            address: this.address,
            deviceName: this.deviceName,
            state: this.state,
            stateConfirmed: this.stateConfirmed,
            alarm: this.alarm,
            dotMode: this.dotMode,
            laserSpotOn: this.laserSpotOn,
            job: this.job?.summary ?? null,
            progress: this.progress,
            busy: this.busy,
            actions: this.computeActions(),
        };
    }

    private async loadInitialState(client: XtoolClient, previousState: MachineState | null): Promise<void> {
        this.deviceName = await client.getDeviceName();
        this.dotMode = await client.getDotMode();
        const working = await client.getWorkingState();

        this.state = 'unknown';
        this.stateConfirmed = false;
        this.alarm = null;
        this.laserSpotOn = false;
        this.busy = null;
        this.clock.reset();
        this.estimator = null;
        this.progress = null;

        const fitsWorkingState = (state: MachineState | null) =>
            state !== null && (working === 2 ? STATES_WORKING_2 : STATES_WORKING_1).includes(state);

        if (working === 0) {
            this.state = 'idle';
        } else if (fitsWorkingState(previousState)) {
            this.state = previousState!;
        } else if (working === 2) {
            // A job runs, is paused, or the frame mode is active; see poll() for how this is resolved
            this.state = 'busy';
        } else {
            this.state = 'workingOnline';
        }
        this.busyLine = null;
        if (this.state === 'workingOffline') await this.updateProgress(client);
    }

    private connectionLost(): void {
        if (this.connection !== 'connected') return;
        const address = this.address;
        const lastState = this.state;
        this.generation++;
        this.teardown();
        this.connection = 'lost';
        console.warn(`Connection to ${address} lost`);
        this.notify({
            level: 'error',
            title: 'Connection lost',
            message: 'The connection to the device was lost. Check that it is turned on and connected to the network.',
            desktop: true,
        });
        this.emitSnapshot();
        if (address && this.getSettings().autoConnect) this.scheduleReconnect(address, lastState);
    }

    private scheduleReconnect(address: string, lastState: MachineState | null = null): void {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectAddress = address;
        this.reconnectTimer = setTimeout(async () => {
            this.reconnectTimer = null;
            if (this.reconnectAddress !== address) return;
            const result = await this.open(address, lastState);
            if (this.reconnectAddress !== address) return;
            if (result.ok) {
                this.reconnectAddress = null;
                this.notify({ level: 'success', title: 'Reconnected', message: 'The connection to the device was restored.' });
            } else {
                // open() resets the state; keep showing the lost connection while retrying
                this.connection = 'lost';
                this.emitSnapshot();
                this.scheduleReconnect(address, lastState);
            }
        }, RECONNECT_INTERVAL_MS);
    }

    private stopReconnecting(): void {
        if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
        this.reconnectAddress = null;
        this.wifiSearchActive = false;
    }

    private teardown(): void {
        if (this.pollTimer) clearTimeout(this.pollTimer);
        this.pollTimer = null;
        if (this.socket) {
            try {
                this.socket.close();
            } catch {
                // Ignore errors of a socket that is already broken
            }
        }
        this.socket = null;
        this.client = null;
        this.busy = null;
        this.pollSuspended = 0;
        this.clock.reset();
        this.estimator = null;
        this.progress = null;
        this.laserSpotOn = false;
        for (const wake of this.stateWaiters) wake();
    }

    // ---------------------------------------------------------------- State tracking

    private schedulePoll(generation: number): void {
        const active = JOB_STATES.includes(this.state) || this.state === 'workingOnline' || this.state === 'framing';
        this.pollTimer = setTimeout(() => void this.poll(generation), active ? POLL_INTERVAL_ACTIVE_MS : POLL_INTERVAL_IDLE_MS);
    }

    private async poll(generation: number): Promise<void> {
        const client = this.client;
        if (generation !== this.generation || !client) return;

        if (this.pollSuspended === 0) {
            try {
                const stateBefore = this.state;
                const working = await client.getWorkingState();
                if (generation !== this.generation) return;
                this.pollFailures = 0;
                // An answer from before a state change is outdated; it would e.g. hide an alarm
                if (this.state === stateBefore) this.reconcile(working);
                if (this.state === 'workingOffline') await this.updateProgress(client);
                else if (this.state === 'busy') await this.checkBusy(client);
            } catch (err) {
                if (generation !== this.generation) return;
                this.pollFailures++;
                console.warn(`Polling failed (${this.pollFailures}/${MAX_POLL_FAILURES}):`, errorMessage(err));
                if (this.pollFailures >= MAX_POLL_FAILURES) {
                    this.connectionLost();
                    return;
                }
            }
        }

        if (generation === this.generation) this.schedulePoll(generation);
    }

    /** Corrects the state if a WebSocket message was missed or never sent. */
    private reconcile(working: 0 | 1 | 2): void {
        const s = this.state;
        if (working === 0) {
            if (WORKING_STATES.includes(s) || s === 'unknown') this.setState('idle', false);
        } else if (s === 'idle' || s === 'unknown' || s === 'error' || s === 'tmpError') {
            this.setState(working === 1 ? 'workingOnline' : 'busy', false);
        } else if (s === 'workingOnline' && working === 2) {
            this.setState('busy', false);
        }
    }

    /** In "busy", a moving line counter shows that a job is running (and not paused or framing). */
    private async checkBusy(client: XtoolClient): Promise<void> {
        const fw = await client.getProgress();
        if (this.state !== 'busy') return;
        if (this.busyLine !== null && fw.line !== this.busyLine) {
            this.setState('workingOffline', false);
            await this.updateProgress(client);
        }
        this.busyLine = fw.line;
    }

    private async updateProgress(client: XtoolClient): Promise<void> {
        const fw = await client.getProgress();
        if (this.state !== 'workingOffline') return;
        if (!this.clock.started) this.clock.start(fw.working / 1000);
        this.estimator ??= new ProgressEstimator(this.job?.profile ?? null);
        this.progress = this.estimator.update(fw, this.clock.seconds());
        this.emitSnapshot();
    }

    private handleMessage(data: string): void {
        const message = data.trim();
        console.log(`WebSocket message: ${JSON.stringify(message)}`);

        // "ok\n[MSG:Pgm End]" is sent when M18 runs after M17 S1; the state change follows separately
        if (message.includes('[MSG:Pgm End]')) return;

        for (const line of message.split('\n').map(l => l.trim())) {
            if (line.startsWith('ok:')) {
                const state = STATE_BY_NAME[line.slice(3)];
                if (state) this.setState(state, true);
            } else if (line === 'WORK_STOPED') {
                if (!this.stopRequested) {
                    this.notify({ level: 'warning', title: 'Job stopped', message: 'The job was stopped on the device.' });
                }
                this.stopRequested = true;
            } else if (line in ALARMS) {
                this.raiseAlarm(ALARMS[line]!);
                this.emitSnapshot();
            }
        }
    }

    private raiseAlarm(alarm: Alarm): void {
        this.alarm = alarm.kind;
        this.notify({
            level: 'error',
            title: alarm.title,
            message: alarm.message,
            desktop: true,
            critical: true,
            acknowledgeable: SENSOR_ALARMS.includes(alarm.kind),
        });
    }

    private setState(next: MachineState, confirmed: boolean): void {
        const prev = this.state;
        this.state = next;
        this.stateConfirmed = confirmed;

        if (prev !== next) {
            console.log(`State: ${prev} -> ${next}${confirmed ? '' : ' (inferred)'}`);

            if (next === 'workingOffline') {
                if (prev === 'paused') {
                    this.clock.resume();
                } else {
                    // A reported start begins now; an inferred one is timed from the device's counter (see updateProgress)
                    if (confirmed) this.clock.start();
                    else this.clock.reset();
                    this.estimator = new ProgressEstimator(this.job?.profile ?? null);
                    this.progress = { percent: 0, elapsedSeconds: 0, remainingSeconds: this.job?.profile?.estimatedSeconds ?? null, estimated: !!this.job?.profile };
                    this.stopRequested = false;
                }
                this.laserSpotOn = false;
            } else if (next === 'paused') {
                this.clock.pause();
            } else if (JOB_STATES.includes(prev)) {
                if (next === 'idle' && !this.stopRequested) {
                    this.notify({ level: 'success', title: 'Job finished', message: 'The job has been completed.', desktop: true });
                }
                this.clock.reset();
                this.estimator = null;
                this.progress = null;
                this.stopRequested = false;
            }

            // The frame ends with M18, which switches the laser off
            if (prev === 'framing' && next === 'frameReady') void this.restoreLaserSpot();
            if (next === 'busy') this.busyLine = null;
            if (next !== 'error') this.alarm = null;
            // The err: message of a sensor always arrives before ok:ERROR
            else if (!this.alarm || !SENSOR_ALARMS.includes(this.alarm)) this.raiseAlarm(UNKNOWN_ALARM);
            if (next === 'tmpError' && prev !== 'tmpError') {
                this.notify({
                    level: 'error',
                    title: 'No job to start',
                    message: 'The device has no valid job file. Upload the job again.',
                });
            }
        }

        this.emitSnapshot();
        for (const wake of this.stateWaiters) wake();
    }

    /** Resolves with true as soon as the predicate holds, or false after the timeout or on disconnect. */
    private waitFor(predicate: (state: MachineState) => boolean, timeoutMs: number): Promise<boolean> {
        if (predicate(this.state)) return Promise.resolve(true);
        const generation = this.generation;
        return new Promise(resolve => {
            const finish = (result: boolean) => {
                clearTimeout(timer);
                this.stateWaiters.delete(check);
                resolve(result);
            };
            const check = () => {
                if (generation !== this.generation) finish(false);
                else if (predicate(this.state)) finish(true);
            };
            const timer = setTimeout(() => finish(false), timeoutMs);
            this.stateWaiters.add(check);
        });
    }

    private computeActions(): DeviceActions {
        const connected = this.connection === 'connected';
        const free = connected && this.busy === null;
        const s = this.state;
        const hasBounds = !!this.job?.summary.bounds;
        // A job that was uploaded for the other positioning mode would be displaced
        const fitsMode = (this.job?.summary.forDotMode ?? this.dotMode) === this.dotMode;

        return {
            // An upload with filetype=1 also leaves WORKING_FRAME_READY
            upload: free && (s === 'idle' || s === 'error' || s === 'tmpError' || s === 'frameReady'),
            start: free && this.job !== null && fitsMode && (s === 'idle' || s === 'frameReady'),
            frame: free && ((s === 'idle' && hasBounds) || s === 'frameReady'),
            exitFrame: free && s === 'frameReady',
            pause: free && (s === 'workingOffline' || s === 'busy'),
            resume: free && (s === 'paused' || s === 'busy'),
            stop: connected && this.busy !== 'stopping' && (s === 'workingOffline' || s === 'paused' || s === 'frameReady' || s === 'busy'),
            resetError: free && (s === 'error' || s === 'tmpError'),
            move: free && s === 'idle',
            laserSpot: free && this.dotMode && (s === 'idle' || s === 'frameReady' || this.laserSpotOn),
        };
    }

    private emitSnapshot(): void {
        this.emit('snapshot', this.snapshot());
    }

    private notify(notice: Notice): void {
        this.emit('notice', notice);
    }

    // ---------------------------------------------------------------- Actions

    /** Reads, analyzes and uploads a G-code file as the job (/tmp.gcode). */
    async uploadJobFile(filePath: string, source: JobSource): Promise<Result> {
        let text: string;
        try {
            text = await readFile(filePath, 'utf8');
        } catch (err) {
            return { ok: false, error: `The file could not be read: ${errorMessage(err)}` };
        }
        return this.uploadJob(text, path.basename(filePath), source);
    }

    async uploadJob(gcode: string, name: string, source: JobSource): Promise<Result> {
        if (!this.computeActions().upload) return this.refuse('A job can only be uploaded while the device is ready.');
        const client = this.client!;

        const settings = this.getSettings();

        try {
            // May have been changed with another app
            this.dotMode = await client.getDotMode();
        } catch (err) {
            return this.fail('Upload failed', err);
        }
        if (!this.computeActions().upload) return this.refuse('A job can only be uploaded while the device is ready.');

        const configured = { x: settings.laserOffsetX, y: settings.laserOffsetY };
        const included = detectOffset(gcode, configured);
        // Applies to files saved by hand as well, whose laser power would be wrong otherwise
        let text = isCubiioJob(gcode) ? convertCubiioJob(gcode, settings.cubiioJobOrigin) : gcode;
        let fixedLines = 0;
        if (settings.fixModalLines) {
            ({ text, fixedLines } = normalizeGcode(text));
        }
        // The frame shows the job without any offset, because it is traced with the laser the user aims with
        const withoutOffset = shiftJob(text, { x: -included.x, y: -included.y });
        const bounds = frameBounds(analyzeGcode(withoutOffset));
        if (this.dotMode) text = withoutOffset;
        else if (isZero(included)) text = shiftJob(text, configured);
        const profile = analyzeGcode(text);
        const summary: JobSummary = {
            name,
            source,
            sizeBytes: profile.sizeBytes,
            lineCount: profile.lineCount,
            estimatedSeconds: profile.estimatedSeconds,
            bounds,
            forDotMode: isZero(configured) && isZero(included) ? null : this.dotMode,
            ignoredLines: profile.ignoredLines,
            fixedLines,
            unsupportedCommands: profile.unsupportedCommands,
            uploadedAt: Date.now(),
        };

        const result = await this.runBusy('uploading', async () => {
            await this.withPollingSuspended(() => client.upload(text, 1));
        });
        if (!result.ok) {
            this.notify({ level: 'error', title: 'Upload failed', message: result.error, desktop: source !== 'app' });
            return result;
        }

        this.job = { summary, profile };
        this.emit('jobUploaded', summary, profile);
        // filetype=1 sets the state to IDLE; there is no message if it already was IDLE
        this.setState('idle', true);

        const warnings: string[] = [];
        if (profile.ignoredLines > 0) warnings.push(`${profile.ignoredLines} lines will be ignored by the firmware.`);
        if (profile.unsupportedCommands.length > 0) warnings.push(`Unsupported commands: ${profile.unsupportedCommands.join(', ')}.`);
        this.notify({
            level: warnings.length > 0 ? 'warning' : 'success',
            title: 'Upload complete',
            message: [`"${name}" is ready to start.`, ...warnings].join(' '),
            desktop: source !== 'app',
        });
        return result;
    }

    /** Uploads a frame file (/frame.gcode); the device changes to WORKING_FRAME_READY. */
    async uploadFrame(gcode: string): Promise<Result> {
        if (!this.computeActions().upload) return this.refuse('A frame can only be uploaded while the device is ready.');
        const client = this.client!;
        const text = this.getSettings().fixModalLines ? normalizeGcode(gcode).text : gcode;
        const result = await this.runBusy('uploading', async () => {
            await this.withPollingSuspended(() => client.upload(text, 0));
        });
        if (result.ok) {
            this.setState('frameReady', false);
        } else {
            this.notify({ level: 'error', title: 'Frame upload failed', message: result.error, desktop: true });
        }
        return result;
    }

    /**
     * Starts the job with M23 (simulated button press). In WORKING_FRAME_READY
     * the frame mode is left first.
     */
    async start(): Promise<Result> {
        if (!this.computeActions().start) return this.refuse('There is no job that can be started.');
        const client = this.client!;

        return this.runBusy('starting', async () => {
            if (this.laserSpotOn) {
                // The spot must not stay on during the travel moves of the job
                await client.commands(['M9 S0 N0']);
                this.laserSpotOn = false;
                this.emitSnapshot();
            }
            if (this.state === 'frameReady') await this.leaveFrameMode(client, false);
            await client.command('M23');
            const started = await this.waitFor(s => s === 'workingOffline' || s === 'tmpError', 3000);
            if (this.state === 'tmpError') {
                this.job = null;
                await client.command('M23'); // Reset TMP_ERROR
                throw new Error('The device has no valid job file. Upload the job again.');
            }
            if (!started) {
                // The WebSocket message may have been missed; ask the device directly
                const working = await client.getWorkingState();
                this.reconcile(working);
                if (working === 0) throw new Error('The device did not start the job. Try again.');
            }
        });
    }

    /** Frames the bounds of the current job, or frames again in WORKING_FRAME_READY. */
    async frame(): Promise<Result> {
        if (!this.computeActions().frame) return this.refuse('Framing is not possible right now.');
        const client = this.client!;

        return this.runBusy('framing', async () => {
            // The spot is switched on again when the frame is done (see setState)
            if (this.laserSpotOn) await client.commands(['M9 S0 N0']);
            if (this.state === 'idle') {
                const bounds = this.job?.summary.bounds;
                if (!bounds) throw new Error('The job has no moves to frame.');
                const settings = this.getSettings();
                const gcode = buildFrameGcode(bounds, {
                    feed: settings.moveSpeed * 60,
                    dotMode: this.dotMode,
                    dotPower: clampSpotIntensity(settings.laserSpotIntensity) * 10,
                });
                await this.withPollingSuspended(() => client.upload(gcode, 0));
                this.setState('frameReady', false);
            }
            await client.command('M23');
            if (!(await this.waitFor(s => s === 'framing', 3000))) {
                console.warn('No confirmation that framing started');
            }
        });
    }

    /** Leaves WORKING_FRAME_READY and makes the job the target of the start button again. */
    async exitFrame(): Promise<Result> {
        if (!this.computeActions().exitFrame) return this.refuse('The device is not in frame mode.');
        const client = this.client!;
        return this.runBusy('stopping', () => this.leaveFrameMode(client));
    }

    async pause(): Promise<Result> {
        if (!this.computeActions().pause) return this.refuse('Only a running job can be paused.');
        const client = this.client!;
        const wasBusy = this.state === 'busy';
        return this.runBusy('pausing', async () => {
            if (!(await client.jobAction('pause'))) {
                throw new Error(wasBusy ? 'No running job to pause; it may already be paused.' : 'The device refused to pause.');
            }
            if (!(await this.waitFor(s => s === 'paused', 3000))) this.setState('paused', false);
        });
    }

    async resume(): Promise<Result> {
        if (!this.computeActions().resume) return this.refuse('Only a paused job can be resumed.');
        const client = this.client!;
        const wasBusy = this.state === 'busy';
        return this.runBusy('resuming', async () => {
            // The firmware refuses to resume until the machine has stopped completely (~0.2 s after pausing)
            for (let attempt = 0; attempt < (wasBusy ? 1 : 10); attempt++) {
                if (await client.jobAction('resume')) {
                    if (!(await this.waitFor(s => s === 'workingOffline', 3000))) this.setState('workingOffline', false);
                    return;
                }
                await sleep(200);
            }
            throw new Error(wasBusy ? 'No paused job to resume.' : 'The device refused to resume.');
        });
    }

    async stop(): Promise<Result> {
        if (!this.computeActions().stop) return this.refuse('There is nothing to stop.');
        const client = this.client!;
        // Stop must work even while a pause or resume is in progress, so it does not wait for other actions
        this.busy = 'stopping';
        this.emitSnapshot();
        try {
            if (this.state === 'frameReady') {
                await this.leaveFrameMode(client);
            } else {
                this.stopRequested = true;
                if (!(await client.jobAction('stop'))) {
                    // In "busy" the device may be in the frame mode, where /cnc/data cannot stop
                    if (this.state !== 'busy') throw new Error('The device refused to stop.');
                    await this.leaveFrameMode(client);
                    return { ok: true, value: undefined };
                }
                // M9 S0 makes sure the laser is off, M108 resets the start button to the job file.
                // M9 must come first, because M108 clears the queue.
                await client.commands(['M9 S0 N0', 'M108']);
                this.laserSpotOn = false;
                await this.waitFor(s => s === 'idle', 3000);
            }
            return { ok: true, value: undefined };
        } catch (err) {
            this.stopRequested = false;
            this.notify({ level: 'error', title: 'Stop failed', message: errorMessage(err) });
            return { ok: false, error: errorMessage(err) };
        } finally {
            this.busy = null;
            this.emitSnapshot();
        }
    }

    /**
     * Clears ERROR or TMP_ERROR and switches the buzzer off. Forces the state IDLE
     * instead of simulating the button (M23), which would start the job if the
     * error was already reset on the device.
     */
    async resetError(): Promise<Result> {
        if (!this.computeActions().resetError) return this.refuse('There is no error to reset.');
        const client = this.client!;
        return this.runBusy('stopping', async () => {
            await client.command('M8 N1');
            // There is no message if the device already was in IDLE
            if (!(await this.waitFor(s => s === 'idle', 3000))) this.setState('idle', false);
        });
    }

    /** Moves by the distance and with the speed from the settings, or homes. */
    async move(direction: JogDirection): Promise<Result> {
        if (direction === 'home') return this.runMove(['M17 S1', 'M207 S0', 'M28', 'M18']);
        const { moveDistance, moveSpeed } = this.getSettings();
        const [x, y] = JOG_VECTORS[direction];
        return this.moveBy(x * moveDistance, y * moveDistance, moveSpeed);
    }

    /** Moves by a distance in mm with a speed in mm/s. */
    async moveBy(x: number, y: number, speed: number): Promise<Result> {
        const limit = (value: number) => toFixedNumber(Math.min(Math.max(value, -MAX_JOG_DISTANCE), MAX_JOG_DISTANCE), 2);
        const feed = Math.round(Math.min(Math.max(speed, 1), 400) * 60);
        const power = this.laserSpotOn ? clampSpotIntensity(this.getSettings().laserSpotIntensity) * 10 : 0;
        return this.runMove([
            'M17 S1',
            'M207 S0',
            'M101',
            'G91',
            `G1 X${limit(x)} Y${limit(y)} F${feed} S${power}`,
            'G90',
            // The new position becomes the origin for jobs and frames
            'G92 X0 Y0',
            'M18',
        ]);
    }

    private async runMove(lines: string[]): Promise<Result> {
        if (!this.computeActions().move) return this.refuse('The laser can only be moved while the device is ready.');
        const client = this.client!;
        // M18 switches the laser off, so the spot has to be switched on again
        if (this.laserSpotOn) lines.push(this.laserSpotCommand());

        try {
            await client.commands(lines);
            return { ok: true, value: undefined };
        } catch (err) {
            return this.fail('Moving failed', err);
        }
    }

    async setLaserSpot(on: boolean): Promise<Result> {
        if (!this.computeActions().laserSpot) return this.refuse('The laser spot is only available in dot mode while the device is ready.');
        const client = this.client!;
        try {
            await client.commands(['M112 N0', on ? this.laserSpotCommand() : 'M9 S0 N0']);
            this.laserSpotOn = on;
            this.emitSnapshot();
            return { ok: true, value: undefined };
        } catch (err) {
            return this.fail('Laser spot failed', err);
        }
    }

    private laserSpotCommand(): string {
        const power = clampSpotIntensity(this.getSettings().laserSpotIntensity) * 10;
        return `M9 S${power} N${LASER_SPOT_DURATION}`;
    }

    /** Switches the spot on again after M18 (end of a frame, M108) switched the laser off. */
    private async restoreLaserSpot(): Promise<void> {
        const client = this.client;
        if (!client || !this.laserSpotOn || !this.dotMode) return;
        try {
            await client.commands([this.laserSpotCommand()]);
        } catch (err) {
            console.error('Restoring the laser spot failed:', err);
        }
    }

    async getDeviceDetails(): Promise<Result<DeviceDetails>> {
        const client = this.client;
        if (!client) return this.refuse('Not connected.');
        try {
            // Sequential on purpose: the device handles one request at a time
            const deviceName = await client.getDeviceName();
            const deviceModel = await client.getMachineType();
            const laser = await client.getLaserPowerInfo();
            const periphery = await client.getPeripheryStatus();
            const version = await client.getVersion();
            const macAddress = await client.getMacAddress();
            const dotMode = await client.getDotMode();
            this.dotMode = dotMode;
            this.deviceName = deviceName;
            this.emitSnapshot();

            return {
                ok: true,
                value: {
                    info: {
                        deviceName,
                        deviceModel,
                        laserPower: laser.power,
                        laserType: laser.type === 1 ? 'infrared' : 'diode',
                        firmwareVersion: version.version,
                        serialNumber: version.sn,
                        macAddress,
                        ipAddress: client.address,
                        sdCard: periphery.sdCard === 1,
                    },
                    settings: {
                        positioningMode: dotMode ? 1 : 0,
                        flameAlarmSensitivity: clampChoice(periphery.flameAlarmSensitivity, [1, 2, 3, 4], 1),
                        flameAlarmMode: clampChoice(periphery.flameAlarmMode === 4 ? 3 : periphery.flameAlarmMode, [1, 2, 3], 3),
                        tiltStopFlag: periphery.tiltStopFlag === 1,
                        movingStopFlag: periphery.movingStopFlag === 1,
                        limitStopFlag: periphery.limitStopFlag === 1,
                        tiltThreshold: periphery.tiltThreshold,
                        movingThreshold: periphery.movingThreshold,
                    },
                },
            };
        } catch (err) {
            return this.fail('Loading device settings failed', err);
        }
    }

    async saveDeviceSetting<K extends keyof DeviceSettings>(key: K, value: DeviceSettings[K]): Promise<Result> {
        const client = this.client;
        if (!client) return this.refuse('Not connected.');
        try {
            switch (key) {
                case 'positioningMode':
                    await client.command(`M97 S${value === 1 ? 1 : 0}`);
                    this.dotMode = value === 1;
                    if (!this.dotMode) this.laserSpotOn = false;
                    this.emitSnapshot();
                    break;
                case 'flameAlarmSensitivity':
                    await client.setSystem('setFlameAlarmSensitivity', value as number);
                    break;
                case 'flameAlarmMode':
                    await client.setSystem('setFlameAlarmMode', value as number);
                    break;
                case 'tiltStopFlag':
                    await client.setSystem('setTiltStopSwitch', value ? 1 : 0);
                    break;
                case 'movingStopFlag':
                    await client.setSystem('setMovingStopSwitch', value ? 1 : 0);
                    break;
                case 'limitStopFlag':
                    await client.setSystem('setLimitStopSwitch', value ? 1 : 0);
                    break;
                case 'tiltThreshold':
                    await client.setSystem('setTiltCheckThreshold', clampInt(value as number, 0, 255));
                    break;
                case 'movingThreshold':
                    await client.setSystem('setMovingCheckThreshold', clampInt(value as number, 0, 255));
                    break;
            }
            return { ok: true, value: undefined };
        } catch (err) {
            return this.fail('Saving the setting failed', err);
        }
    }

    async setDeviceName(name: string): Promise<Result> {
        const client = this.client;
        if (!client) return this.refuse('Not connected.');
        const trimmed = name.trim().slice(0, 64);
        if (!trimmed) return this.refuse('The device name must not be empty.');
        try {
            await client.setDeviceName(trimmed);
            this.deviceName = trimmed;
            this.emitSnapshot();
            return { ok: true, value: undefined };
        } catch (err) {
            return this.fail('Renaming the device failed', err);
        }
    }

    /** Moves the device to another WiFi network. Resolves with its new address. */
    async changeWifi(ssid: string, password: string): Promise<Result<string>> {
        const client = this.client;
        if (!client || this.busy !== null || this.state !== 'idle') {
            return this.refuse('The WiFi network can only be changed while the device is ready.');
        }
        const command = buildWifiCommand(ssid, password);
        if (!command.ok) return command;

        const oldAddress = client.address;
        let mac = '';
        const prepared = await this.runBusy('changingWifi', async () => {
            // Identifies the device in the new network, where it may get another address
            mac = await client.getMacAddress();
        });
        if (!prepared.ok) return prepared;
        if (client !== this.client) return { ok: false, error: '' };

        // From here on the connection is expected to break
        this.stopReconnecting();
        this.wifiSearchActive = true;
        this.close();
        const showSearch = () => {
            this.connection = 'connecting';
            this.busy = 'changingWifi';
            this.emitSnapshot();
        };
        showSearch();

        try {
            await client.commands([command.value]);
        } catch (err) {
            // The device usually leaves the network before it can answer
            console.log('No response to the WiFi change:', errorMessage(err));
        }
        await sleep(WIFI_LEAVE_MS);

        const deadline = Date.now() + WIFI_SEARCH_TIMEOUT_MS;
        while (this.wifiSearchActive && Date.now() < deadline) {
            const address = await findDeviceByMac(mac, oldAddress);
            if (!address || !this.wifiSearchActive) continue;
            const result = await this.open(address);
            if (!this.wifiSearchActive) break;
            if (result.ok) {
                this.wifiSearchActive = false;
                this.notify({ level: 'success', title: 'WiFi changed', message: `The device is connected again at ${address}.`, desktop: true });
                return { ok: true, value: address };
            }
            // The servers of the device may still be starting
            showSearch();
        }
        if (!this.wifiSearchActive) return { ok: false, error: '' };

        this.wifiSearchActive = false;
        this.close();
        this.emitSnapshot();
        const error =
            'The device was not found after the WiFi change. If this computer is in a different network, connect it to the same one. ' +
            'Otherwise the name or password was probably wrong: set up the WiFi again with the setup mode of the device.';
        this.notify({ level: 'error', title: 'Device not found', message: error, desktop: true, critical: true });
        return { ok: false, error };
    }

    async updateFirmware(filePath: string): Promise<Result> {
        if (!this.computeActions().upload || this.state !== 'idle') return this.refuse('The firmware can only be updated while the device is ready.');
        const client = this.client!;
        const address = this.address;
        let success = false;
        const result = await this.runBusy('updatingFirmware', async () => {
            const image = await openAsBlob(filePath);
            success = await this.withPollingSuspended(() => client.upgradeFirmware(image));
            if (!success) throw new Error('The device rejected the firmware file.');
        });
        if (success) {
            this.notify({
                level: 'success',
                title: 'Firmware updated',
                message: 'The device is restarting. Reconnect once it is back online.',
                desktop: true,
            });
            this.close();
            if (address && this.getSettings().autoConnect) {
                this.connection = 'lost';
                this.scheduleReconnect(address);
            }
            this.emitSnapshot();
        }
        return result;
    }

    // ---------------------------------------------------------------- Helpers

    private async leaveFrameMode(client: XtoolClient, restoreSpot = true): Promise<void> {
        await client.command('M8 N102'); // Same as holding the button
        await this.waitFor(s => s === 'idle', 3000);
        // Makes /tmp.gcode the target of the start button again. It also runs M18 and clears the queue.
        await client.command('M108');
        await sleep(M108_SETTLE_MS);
        if (this.state !== 'idle') this.setState('idle', false);
        if (restoreSpot) await this.restoreLaserSpot();
    }

    private async runBusy(kind: BusyKind, task: () => Promise<void>): Promise<Result> {
        this.busy = kind;
        this.emitSnapshot();
        try {
            await task();
            return { ok: true, value: undefined };
        } catch (err) {
            const error = errorMessage(err);
            console.error(`Action "${kind}" failed:`, err);
            if (kind !== 'uploading') this.notify({ level: 'error', title: 'Action failed', message: error });
            return { ok: false, error };
        } finally {
            if (this.busy === kind) this.busy = null;
            this.emitSnapshot();
        }
    }

    private async withPollingSuspended<T>(task: () => Promise<T>): Promise<T> {
        this.pollSuspended++;
        try {
            return await task();
        } finally {
            this.pollSuspended = Math.max(0, this.pollSuspended - 1);
        }
    }

    /** An action that is not possible in the current state; normally the UI prevents this. */
    private refuse<T>(error: string): Result<T> {
        this.notify({ level: 'warning', title: 'Not possible right now', message: error });
        return { ok: false, error };
    }

    private fail<T>(title: string, err: unknown): Result<T> {
        const error = errorMessage(err);
        console.error(`${title}:`, err);
        this.notify({ level: 'error', title, message: error });
        return { ok: false, error };
    }
}

/** Looks for a device with this MAC address at its last address and via discovery. */
async function findDeviceByMac(mac: string, lastAddress: string): Promise<string | null> {
    const found = await scanDevices();
    for (const address of new Set([...found.map(device => device.ip), lastAddress])) {
        try {
            if ((await new XtoolClient(address).getMacAddress()) === mac) return address;
        } catch {
            // Not reachable (yet)
        }
    }
    return null;
}

function openWebSocket(url: string, timeoutMs: number): Promise<WebSocket> {
    return new Promise((resolve, reject) => {
        const socket = new WebSocket(url);
        const timer = setTimeout(() => {
            socket.close();
            reject(new Error('The WebSocket connection timed out.'));
        }, timeoutMs);
        socket.addEventListener('open', () => {
            clearTimeout(timer);
            resolve(socket);
        });
        socket.addEventListener('error', () => {
            clearTimeout(timer);
            reject(new Error('The WebSocket connection failed.'));
        });
    });
}

function clampSpotIntensity(value: number): number {
    return clampInt(value, 1, 10);
}

function clampInt(value: number, min: number, max: number): number {
    return Math.min(Math.max(Math.round(Number(value) || 0), min), max);
}

function clampChoice<T extends number>(value: number, choices: T[], fallback: T): T {
    return choices.includes(value as T) ? (value as T) : fallback;
}

function toFixedNumber(value: number, digits: number): string {
    return String(Number((Number(value) || 0).toFixed(digits)));
}

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}
