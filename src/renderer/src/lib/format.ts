import type { MachineState } from '../../../shared/types.ts';

export const STATE_LABELS: Record<MachineState, string> = {
    unknown: 'Unknown',
    idle: 'Ready',
    downloading: 'Downloading',
    workingOnline: 'Moving',
    paused: 'Paused',
    error: 'Error',
    tmpError: 'Error',
    testing: 'Factory test mode',
    workingOffline: 'Working',
    updating: 'Updating firmware',
    workingOnlineReady: 'Waiting for button',
    apConfig: 'WiFi setup mode',
    frameReady: 'Frame ready',
    framing: 'Framing',
    busy: 'Busy',
};

export function formatDuration(totalSeconds: number): string {
    const seconds = Math.max(0, Math.round(totalSeconds));
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
    return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatMillimeters(value: number): string {
    return `${Math.round(value * 10) / 10} mm`;
}
