import type { AppSettings, DeviceSnapshot, Notice } from '../../../shared/types.ts';
import { api } from './api.ts';

const INITIAL_SNAPSHOT: DeviceSnapshot = {
    connection: 'disconnected',
    address: null,
    deviceName: '',
    state: 'unknown',
    stateConfirmed: false,
    alarm: null,
    dotMode: false,
    laserSpotOn: false,
    job: null,
    progress: null,
    busy: null,
    actions: {
        upload: false,
        start: false,
        frame: false,
        exitFrame: false,
        pause: false,
        resume: false,
        stop: false,
        resetError: false,
        move: false,
        laserSpot: false,
    },
};

/** Mirror of the device state kept by the main process. */
class DeviceStore {
    snapshot = $state<DeviceSnapshot>(INITIAL_SNAPSHOT);

    constructor() {
        api.onSnapshot(snapshot => (this.snapshot = snapshot));
        void api.getSnapshot().then(snapshot => (this.snapshot = snapshot));
    }
}

class SettingsStore {
    value = $state<AppSettings | null>(null);

    constructor() {
        void api.getSettings().then(settings => (this.value = settings));
    }

    async update(patch: Partial<AppSettings>): Promise<void> {
        this.value = await api.saveSettings(patch);
    }
}

export interface Toast extends Notice {
    id: number;
}

const TOAST_DURATION_MS: Record<Notice['level'], number> = {
    info: 5000,
    success: 5000,
    warning: 8000,
    error: 10000,
};

class ToastStore {
    items = $state<Toast[]>([]);
    private nextId = 1;

    constructor() {
        api.onNotice(notice => this.show(notice));
        let hadAlarm = false;
        api.onSnapshot(({ alarm }) => {
            // Also when it was acknowledged on the device
            if (hadAlarm && !alarm) this.items = this.items.filter(toast => !toast.acknowledgeable);
            hadAlarm = alarm !== null;
        });
    }

    show(notice: Notice): void {
        const toast: Toast = { ...notice, id: this.nextId++ };
        this.items = [...this.items.slice(-4), toast];
        if (!notice.critical) setTimeout(() => this.dismiss(toast.id), TOAST_DURATION_MS[notice.level]);
    }

    dismiss(id: number): void {
        this.items = this.items.filter(toast => toast.id !== id);
    }
}

export interface ConfirmRequest {
    title: string;
    message: string;
    confirmLabel: string;
    danger?: boolean;
    /** Label of an optional checkbox, e.g. "Don't ask again". */
    checkboxLabel?: string;
}

export interface ConfirmResult {
    confirmed: boolean;
    checked: boolean;
}

class ConfirmStore {
    request = $state<ConfirmRequest | null>(null);
    private resolve: ((result: ConfirmResult) => void) | null = null;

    ask(request: ConfirmRequest): Promise<ConfirmResult> {
        this.resolve?.({ confirmed: false, checked: false });
        this.request = request;
        return new Promise(resolve => (this.resolve = resolve));
    }

    answer(result: ConfirmResult): void {
        this.resolve?.(result);
        this.resolve = null;
        this.request = null;
    }
}

export const device = new DeviceStore();
export const settings = new SettingsStore();
export const toasts = new ToastStore();
export const confirmDialog = new ConfirmStore();
