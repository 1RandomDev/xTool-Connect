/**
 * Thin wrapper around the HTTP API of the xTool D1 Pro (port 8080).
 * See XTOOL_PROTOCOL.md for the quirks handled here.
 */
import type { FirmwareProgress } from './progress.ts';

export const HTTP_PORT = 8080;
export const WEBSOCKET_PORT = 8081;
const DEFAULT_TIMEOUT_MS = 4000;
const UPLOAD_TIMEOUT_MS = 10 * 60 * 1000;

export class XtoolError extends Error {}

export interface PeripheryStatus {
    sdCard: number;
    flameAlarmMode: number;
    tiltStopFlag: number;
    movingStopFlag: number;
    limitStopFlag: number;
    tiltThreshold: number;
    movingThreshold: number;
    flameAlarmSensitivity: number;
}

export type SystemSetting =
    | 'setLimitStopSwitch'
    | 'setTiltStopSwitch'
    | 'setMovingStopSwitch'
    | 'setTiltCheckThreshold'
    | 'setMovingCheckThreshold'
    | 'setFlameAlarmMode'
    | 'setFlameAlarmSensitivity';

const SYSTEM_SETTING_PARAMS: Record<SystemSetting, string> = {
    setLimitStopSwitch: 'limitStopSwitch',
    setTiltStopSwitch: 'tiltStopSwitch',
    setMovingStopSwitch: 'movingStopSwitch',
    setTiltCheckThreshold: 'tiltCheckThreshold',
    setMovingCheckThreshold: 'movingCheckThreshold',
    setFlameAlarmMode: 'flameAlarmMode',
    setFlameAlarmSensitivity: 'flameAlarmSensitivity',
};

type Query = [string, string | number][];

export class XtoolClient {
    readonly address: string;

    constructor(address: string) {
        this.address = address;
    }

    get webSocketUrl(): string {
        return `ws://${this.address}:${WEBSOCKET_PORT}/`;
    }

    async ping(timeoutMs?: number): Promise<void> {
        await this.getJson('/ping', [], timeoutMs);
    }

    /** 0 = not working, 1 = WORKING_ONLINE (or a frame state with a job target), 2 = WORKING_OFFLINE. */
    async getWorkingState(): Promise<0 | 1 | 2> {
        const res = await this.getJson<{ working: string }>('/system', [['action', 'get_working_sta']]);
        const value = Number(res.working);
        return value === 1 || value === 2 ? value : 0;
    }

    async getProgress(): Promise<FirmwareProgress> {
        const res = await this.getJson<FirmwareProgress>('/progress');
        return { progress: Number(res.progress) || 0, working: Number(res.working) || 0, line: Number(res.line) || 0 };
    }

    async getDeviceName(): Promise<string> {
        return (await this.getJson<{ name: string }>('/system', [['action', 'get_dev_name']])).name;
    }

    async setDeviceName(name: string): Promise<void> {
        await this.getJson('/system', [['action', 'set_dev_name'], ['name', name]]);
    }

    async getMachineType(): Promise<string> {
        return (await this.getJson<{ type: string }>('/getmachinetype')).type;
    }

    async getLaserPowerInfo(): Promise<{ type: number; power: number }> {
        return this.getJson('/getlaserpowerinfo');
    }

    async getPeripheryStatus(): Promise<PeripheryStatus> {
        return this.getJson('/peripherystatus');
    }

    async getVersion(): Promise<{ version: string; sn: string }> {
        return this.getJson('/system', [['action', 'version']]);
    }

    async getMacAddress(): Promise<string> {
        return (await this.getJson<{ mac: string }>('/system', [['action', 'mac']])).mac;
    }

    async getDotMode(): Promise<boolean> {
        return (await this.getJson<{ dotMode: number }>('/system', [['action', 'dotMode']])).dotMode === 1;
    }

    /** The value must be the second query parameter, the firmware reads it by position. */
    async setSystem(action: SystemSetting, value: number): Promise<void> {
        await this.getJson('/system', [['action', action], [SYSTEM_SETTING_PARAMS[action], value]]);
    }

    /**
     * Sends one command via GET /cmd. It is queued behind running moves and
     * dropped while a file is being read.
     */
    async command(gcode: string): Promise<void> {
        await this.getJson('/cmd', [['cmd', gcode]]);
    }

    /** Sends several commands via POST /cmd. Each line may have at most 255 characters. */
    async commands(lines: string[]): Promise<void> {
        await this.request('/cmd', [], {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: lines.join('\n') + '\n',
        });
    }

    /**
     * Uploads a file. filetype 1 stores it as /tmp.gcode (start button runs
     * the job), filetype 0 as /frame.gcode (start button frames).
     */
    async upload(content: string, filetype: 0 | 1): Promise<void> {
        const form = new FormData();
        form.set('file', new Blob([content], { type: 'text/plain' }), filetype === 1 ? 'tmp.gcode' : 'frame.gcode');
        await this.getJson('/upload', [['filetype', filetype]], UPLOAD_TIMEOUT_MS, { method: 'POST', body: form });
    }

    /** Pause, resume or stop a job from the SD card. Returns false if the firmware refused. */
    async jobAction(action: 'pause' | 'resume' | 'stop'): Promise<boolean> {
        const body = await this.getText('/cnc/data', [['action', action]]);
        return parseResult(body) === 'ok';
    }

    /** Uploads a firmware image. The device reboots afterwards. */
    async upgradeFirmware(image: Blob): Promise<boolean> {
        const form = new FormData();
        form.set('file', image, 'update.bin');
        const body = await this.getText('/upgrade', [], UPLOAD_TIMEOUT_MS, { method: 'POST', body: form });
        return body.trim().toUpperCase() === 'OK';
    }

    private async getJson<T = { result: string }>(path: string, query: Query = [], timeoutMs?: number, init?: RequestInit): Promise<T> {
        const body = await this.getText(path, query, timeoutMs, init);
        const res = parseJsonLenient(body);
        if (res === undefined) throw new XtoolError(`Invalid response from ${path}: ${body.slice(0, 100)}`);
        if (typeof res === 'object' && res !== null && (res as { result?: string }).result === 'fail') {
            throw new XtoolError(`Request ${path} failed`);
        }
        return res as T;
    }

    private async getText(path: string, query: Query = [], timeoutMs?: number, init?: RequestInit): Promise<string> {
        const res = await this.request(path, query, init, timeoutMs);
        return res.text();
    }

    private async request(path: string, query: Query, init: RequestInit = {}, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<Response> {
        // Encode spaces as %20 instead of "+" and keep the parameter order (see setSystem)
        const search = query.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`).join('&');
        const url = `http://${this.address}:${HTTP_PORT}${path}${search ? '?' + search : ''}`;
        const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) throw new XtoolError(`Request ${path} failed with status ${res.status}`);
        return res;
    }
}

function parseResult(body: string): string | undefined {
    return (parseJsonLenient(body) as { result?: string } | undefined)?.result;
}

/**
 * Parses the first JSON value of a body. Some endpoints send their response
 * twice (e.g. the /system set* actions), which is not valid JSON as a whole.
 */
function parseJsonLenient(body: string): unknown {
    try {
        return JSON.parse(body);
    } catch {
        const start = body.indexOf('{');
        if (start === -1) return undefined;
        let depth = 0;
        let inString = false;
        for (let i = start; i < body.length; i++) {
            const c = body[i];
            if (inString) {
                if (c === '\\') i++;
                else if (c === '"') inString = false;
            } else if (c === '"') {
                inString = true;
            } else if (c === '{') {
                depth++;
            } else if (c === '}' && --depth === 0) {
                try {
                    return JSON.parse(body.slice(start, i + 1));
                } catch {
                    return undefined;
                }
            }
        }
        return undefined;
    }
}

export function errorMessage(err: unknown): string {
    if (err instanceof Error) {
        if (err.name === 'TimeoutError') return 'The device did not respond in time.';
        const cause = (err as { cause?: { code?: string } }).cause;
        if (cause?.code === 'ECONNREFUSED' || cause?.code === 'EHOSTUNREACH' || cause?.code === 'ENETUNREACH') {
            return 'The device is not reachable.';
        }
        return err.message;
    }
    return String(err);
}
