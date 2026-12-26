import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JOB_ORIGINS, type AppSettings } from '../shared/types.ts';

export const DEFAULT_SETTINGS: AppSettings = {
    deviceAddress: '',
    autoConnect: false,
    moveSpeed: 50,
    moveDistance: 10,
    laserSpotIntensity: 3,
    grblBridgeEnabled: true,
    grblStartJobs: true,
    // The GRBL bridge is just as fast and supports "Start From" in LightBurn
    cubiioBridgeEnabled: false,
    cubiioJobOrigin: 'topLeft',
    // Off by default, because existing LightBurn profiles already contain the offset
    laserOffsetX: 0,
    laserOffsetY: 0,
    desktopNotifications: true,
    confirmStart: true,
    fixModalLines: true,
    homeAssistantWebhookUrl: '',
};

const NUMBER_LIMITS: Partial<Record<keyof AppSettings, [number, number]>> = {
    moveSpeed: [1, 400],
    moveDistance: [0.1, 400],
    laserSpotIntensity: [1, 10],
    laserOffsetX: [-50, 50],
    laserOffsetY: [-50, 50],
};

/** Same folder as in version 1, so that existing settings are kept. */
export function getConfigDir(): string {
    let base: string;
    if (process.env.APPDATA) base = process.env.APPDATA;
    else if (process.platform === 'darwin') base = path.join(os.homedir(), 'Library', 'Preferences');
    else base = path.join(os.homedir(), '.local', 'share');
    const dir = path.join(base, 'xTool-Connect');
    mkdirSync(dir, { recursive: true });
    return dir;
}

/** Writes a file atomically, so that a crash never leaves a half-written file behind. */
export function writeFileAtomic(file: string, data: string): void {
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, data);
    renameSync(tmp, file);
}

export class SettingsStore {
    private readonly file: string;
    private settings: AppSettings;

    constructor(file: string) {
        this.file = file;
        this.settings = { ...DEFAULT_SETTINGS };
        if (existsSync(file)) {
            try {
                this.settings = sanitize({ ...DEFAULT_SETTINGS, ...JSON.parse(readFileSync(file, 'utf8')) });
            } catch (err) {
                console.error('Settings file is invalid, using defaults:', err);
            }
        }
    }

    get(): AppSettings {
        return { ...this.settings };
    }

    update(patch: Partial<AppSettings>): AppSettings {
        this.settings = sanitize({ ...this.settings, ...patch });
        writeFileAtomic(this.file, JSON.stringify(this.settings, null, 2));
        return this.get();
    }
}

/** Drops unknown keys and replaces values of the wrong type with the defaults. */
function sanitize(input: Record<string, unknown>): AppSettings {
    const result = { ...DEFAULT_SETTINGS } as Record<string, unknown>;
    for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
        let value = input[key];
        if (typeof fallback === 'number') {
            value = Number(value);
            if (!Number.isFinite(value)) value = fallback;
            const limits = NUMBER_LIMITS[key as keyof AppSettings];
            if (limits) value = Math.min(Math.max(value as number, limits[0]), limits[1]);
        } else if (typeof value !== typeof fallback) {
            value = fallback;
        }
        result[key] = value;
    }
    const settings = result as unknown as AppSettings;
    if (!JOB_ORIGINS.includes(settings.cubiioJobOrigin)) settings.cubiioJobOrigin = DEFAULT_SETTINGS.cubiioJobOrigin;
    return settings;
}
