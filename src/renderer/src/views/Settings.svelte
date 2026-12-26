<script lang="ts">
    import { onMount } from 'svelte';
    import { JOB_ORIGINS, type AppSettings, type DeviceDetails, type DeviceSettings, type JobOrigin } from '../../../shared/types.ts';
    import { api } from '../lib/api.ts';
    import { confirmDialog, device, settings, toasts } from '../lib/stores.svelte.ts';

    const ORIGIN_LABELS: Record<JobOrigin, string> = {
        absolute: 'Absolute coordinates',
        topLeft: 'Current position, top left',
        top: 'Current position, top center',
        topRight: 'Current position, top right',
        left: 'Current position, center left',
        center: 'Current position, center',
        right: 'Current position, center right',
        bottomLeft: 'Current position, bottom left',
        bottom: 'Current position, bottom center',
        bottomRight: 'Current position, bottom right',
    };

    let { onBack }: { onBack: () => void } = $props();

    let details = $state<DeviceDetails | null>(null);
    let loadError = $state('');
    let deviceName = $state('');
    let ssid = $state('');
    let password = $state('');
    let showPassword = $state(false);

    const snap = $derived(device.snapshot);
    const app = $derived(settings.value);
    const s = $derived(details?.settings);
    const info = $derived(details?.info);

    onMount(() => {
        void load();
    });

    async function load() {
        loadError = '';
        const result = await api.getDeviceDetails();
        if (result.ok) {
            details = result.value;
            deviceName = result.value.info.deviceName;
        } else {
            loadError = result.error;
        }
    }

    async function saveDevice<K extends keyof DeviceSettings>(key: K, value: DeviceSettings[K]) {
        if (!details) return;
        const previous = details.settings[key];
        details.settings[key] = value;
        const result = await api.saveDeviceSetting(key, value);
        if (!result.ok) details.settings[key] = previous;
    }

    async function saveApp(patch: Partial<AppSettings>) {
        await settings.update(patch);
    }

    async function saveName() {
        if (!details || deviceName.trim() === details.info.deviceName) return;
        const result = await api.setDeviceName(deviceName);
        if (result.ok) {
            details.info.deviceName = deviceName.trim();
            toasts.show({ level: 'success', title: 'Device renamed', message: '' });
        }
    }

    async function changeWifi(event: SubmitEvent) {
        event.preventDefault();
        const answer = await confirmDialog.ask({
            title: `Switch to "${ssid}"?`,
            message:
                'The device disconnects immediately and the app searches for it in the new network. If the name or password is wrong, the device goes offline and you have to hold its power button for 5 seconds to set up the WiFi again.',
            confirmLabel: 'Switch network',
            danger: true,
        });
        if (!answer.confirmed) return;
        const result = await api.changeWifi(ssid, password);
        // After the device went offline the main process reports the outcome itself
        if (!result.ok && result.error && device.snapshot.connection === 'connected') {
            toasts.show({ level: 'error', title: 'WiFi not changed', message: result.error });
        }
    }

    async function updateFirmware() {
        const answer = await confirmDialog.ask({
            title: 'Update the firmware?',
            message:
                'Only use firmware files for your exact device. Do not turn off the device during the update; it restarts when the update is complete.',
            confirmLabel: 'Select file',
        });
        if (answer.confirmed) await api.chooseAndUpdateFirmware();
    }

    function setThreshold(key: 'tiltThreshold' | 'movingThreshold', input: HTMLInputElement) {
        const value = Math.min(Math.max(Math.round(Number(input.value) || 0), 0), 255);
        input.value = String(value);
        void saveDevice(key, value);
    }

    async function setOffset(key: 'laserOffsetX' | 'laserOffsetY', input: HTMLInputElement) {
        await saveApp({ [key]: Math.round((Number(input.value) || 0) * 100) / 100 });
        // The store clamps the value; show the stored one
        if (settings.value) input.value = String(settings.value[key]);
    }
</script>

<div class="settings">
    <header>
        <button class="btn outline" onclick={onBack}>Back</button>
    </header>

    {#if app}
        <h3>App settings</h3>
        <label class="check">
            <input type="checkbox" checked={app.autoConnect} onchange={e => saveApp({ autoConnect: e.currentTarget.checked })} />
            Connect automatically and reconnect after a lost connection
        </label>
        <label class="check">
            <input type="checkbox" checked={app.confirmStart} onchange={e => saveApp({ confirmStart: e.currentTarget.checked })} />
            Ask before starting a job
        </label>
        <label class="check">
            <input type="checkbox" checked={app.desktopNotifications} onchange={e => saveApp({ desktopNotifications: e.currentTarget.checked })} />
            Desktop notifications
        </label>
        <label class="check">
            <input type="checkbox" checked={app.grblBridgeEnabled} onchange={e => saveApp({ grblBridgeEnabled: e.currentTarget.checked })} />
            LightBurn bridge (GRBL profile)
        </label>
        <label class="check sub" title="If disabled, jobs are only uploaded and wait for the start button on the device or in the app">
            <input type="checkbox" checked={app.grblStartJobs} disabled={!app.grblBridgeEnabled} onchange={e => saveApp({ grblStartJobs: e.currentTarget.checked })} />
            Start job after upload
        </label>
        <label class="check">
            <input type="checkbox" checked={app.cubiioBridgeEnabled} onchange={e => saveApp({ cubiioBridgeEnabled: e.currentTarget.checked })} />
            LightBurn bridge (Cubiio 2 profile)
        </label>
        <label class="origin">
            Start job from
            <select class="field" value={app.cubiioJobOrigin} onchange={e => saveApp({ cubiioJobOrigin: e.currentTarget.value as JobOrigin })}>
                {#each JOB_ORIGINS as origin (origin)}
                    <option value={origin}>{ORIGIN_LABELS[origin]}</option>
                {/each}
            </select>
        </label>
        <label class="check">
            <input type="checkbox" checked={app.fixModalLines} onchange={e => saveApp({ fixModalLines: e.currentTarget.checked })} />
            Fix G-code lines the firmware would ignore (starting with Y, F or S)
        </label>
        <label class="label" for="webhookUrl">Home Assistant webhook URL</label>
        <input id="webhookUrl" class="field wide" type="url" autocomplete="off" spellcheck="false" placeholder="http://homeassistant.local:8123/api/webhook/…"
            value={app.homeAssistantWebhookUrl} onchange={e => saveApp({ homeAssistantWebhookUrl: e.currentTarget.value.trim() })}
            onkeydown={e => e.key === 'Enter' && e.currentTarget.blur()} />
        <a class="muted small">
            Send analysis results of uploaded jobs to the <a href="https://github.com/1RandomDev/homeassistant-xtool">HomeAssistant xTool integration</a> in order to show their progress and time remaining.
        </p>
    {/if}

    {#if loadError}
        <div class="error-box">
            Loading device settings failed: {loadError}
            <button class="link-btn" onclick={load}>Try again</button>
        </div>
    {:else if !s || !info}
        <p class="muted"><span class="spinner"></span> Loading device settings…</p>
    {:else}
        <h3>Device settings</h3>

        <span class="label">Positioning mode</span>
        <div class="radios">
            <label><input type="radio" name="positioning" checked={s.positioningMode === 0} onchange={() => saveDevice('positioningMode', 0)} /> Cross laser</label>
            <label><input type="radio" name="positioning" checked={s.positioningMode === 1} onchange={() => saveDevice('positioningMode', 1)} /> Laser dot</label>
        </div>

        <span class="label">Cross laser offset (mm)</span>
        <div class="pair">
            <label>X <input class="field" type="number" step="0.1" min="-50" max="50" value={app?.laserOffsetX} onchange={e => setOffset('laserOffsetX', e.currentTarget)} /></label>
            <label>Y <input class="field" type="number" step="0.1" min="-50" max="50" value={app?.laserOffsetY} onchange={e => setOffset('laserOffsetY', e.currentTarget)} /></label>
        </div>
        <p class="muted small">
            Jobs are shifted by this offset in cross laser mode. Don't use the offset setting in LightBurn.
        </p>

        <span class="label">Flame alarm sensitivity</span>
        <div class="radios">
            <label><input type="radio" name="flameSensitivity" checked={s.flameAlarmSensitivity === 1} onchange={() => saveDevice('flameAlarmSensitivity', 1)} /> High sensitivity</label>
            <label><input type="radio" name="flameSensitivity" checked={s.flameAlarmSensitivity === 2} onchange={() => saveDevice('flameAlarmSensitivity', 2)} /> Low sensitivity</label>
            <label><input type="radio" name="flameSensitivity" checked={s.flameAlarmSensitivity === 3} onchange={() => saveDevice('flameAlarmSensitivity', 3)} /> Off</label>
            {#if s.flameAlarmSensitivity === 4}<span class="muted">Custom thresholds</span>{/if}
        </div>

        <span class="label">Flame alarm mode</span>
        <div class="radios">
            <label><input type="radio" name="flameMode" checked={s.flameAlarmMode === 3} disabled={s.flameAlarmSensitivity === 3} onchange={() => saveDevice('flameAlarmMode', 3)} /> Stop with Alarm</label>
            <label><input type="radio" name="flameMode" checked={s.flameAlarmMode === 2} disabled={s.flameAlarmSensitivity === 3} onchange={() => saveDevice('flameAlarmMode', 2)} /> Alarm only</label>
            <label><input type="radio" name="flameMode" checked={s.flameAlarmMode === 1} disabled={s.flameAlarmSensitivity === 3} onchange={() => saveDevice('flameAlarmMode', 1)} /> Disabled</label>
        </div>
        {#if s.flameAlarmSensitivity !== 3 && s.flameAlarmMode !== 3}
            <p class="warning-box small">The job continues when a flame is detected. Only use this while you are watching the device, e.g. for materials that glow brightly.</p>
        {/if}

        <span class="label">Safety stops</span>
        <label class="check"><input type="checkbox" checked={s.tiltStopFlag} onchange={e => saveDevice('tiltStopFlag', e.currentTarget.checked)} /> Stop when tilted</label>
        <label class="check"><input type="checkbox" checked={s.movingStopFlag} onchange={e => saveDevice('movingStopFlag', e.currentTarget.checked)} /> Stop when moved</label>
        <label class="check"><input type="checkbox" checked={s.limitStopFlag} onchange={e => saveDevice('limitStopFlag', e.currentTarget.checked)} /> Stop at limit switches</label>

        <span class="label">Sensor thresholds</span>
        <div class="pair">
            <label>Tilt <input class="field" type="number" min="0" max="255" value={s.tiltThreshold} onchange={e => setThreshold('tiltThreshold', e.currentTarget)} /></label>
            <label>Movement <input class="field" type="number" min="0" max="255" value={s.movingThreshold} onchange={e => setThreshold('movingThreshold', e.currentTarget)} /></label>
        </div>
        <p class="muted small">lower = more sensitive, default: tilt 15, movement 40</p>

        <h3>WiFi</h3>
        <form class="wifi" onsubmit={changeWifi}>
            <label class="label" for="ssid">New network (SSID)</label>
            <input id="ssid" class="field wide" maxlength="32" autocomplete="off" bind:value={ssid} />
            <label class="label" for="wifiPassword">Password</label>
            <input id="wifiPassword" class="field wide" type={showPassword ? 'text' : 'password'} maxlength="63" autocomplete="off" bind:value={password} />
            <label class="check"><input type="checkbox" bind:checked={showPassword} /> Show password</label>
            <p class="muted small">Only 2.4 GHz networks with a password are supported. This computer must be able to reach the new network.</p>
            <button class="btn" type="submit" disabled={!ssid.trim() || password.length < 8 || snap.state !== 'idle' || snap.busy !== null}>
                Switch network
            </button>
        </form>

        <h3>Device info</h3>
        <label class="label" for="deviceName">Device name</label>
        <input id="deviceName" class="field wide" maxlength="64" bind:value={deviceName} onchange={saveName}
            onkeydown={e => e.key === 'Enter' && e.currentTarget.blur()} />

        <dl>
            <dt>Model</dt><dd>{info.deviceModel}</dd>
            <dt>Laser module</dt><dd>{info.laserPower > 0 ? `${info.laserPower} W ${info.laserType}` : 'Not detected'}</dd>
            <dt>Firmware</dt>
            <dd class="firmware">
                {info.firmwareVersion}
                <button class="btn outline" disabled={snap.state !== 'idle' || snap.busy !== null} onclick={updateFirmware}>
                    {snap.busy === 'updatingFirmware' ? 'Updating…' : 'Update manually'}
                </button>
            </dd>
            <dt>SD card</dt><dd>{info.sdCard ? 'Inserted' : 'Missing'}</dd>
            <dt>Serial number</dt><dd class="selectable">{info.serialNumber}</dd>
            <dt>MAC address</dt><dd class="selectable">{info.macAddress}</dd>
            <dt>IP address</dt><dd class="selectable">{info.ipAddress}</dd>
        </dl>
    {/if}
</div>

<style>
    .origin {
        display: flex;
        align-items: center;
        gap: 10px;
    }
    /* Aligned with the text of the checkboxes */
    .origin,
    .sub {
        margin-left: 23px;
    }
    .settings {
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: min(420px, calc(100vw - 40px));
        margin: 0 auto;
        padding: 16px 0 40px;
    }
    header {
        display: flex;
        justify-content: flex-end;
    }
    h3 {
        margin-top: 18px;
        font-size: 20px;
    }
    .label {
        margin-top: 12px;
        color: var(--text-label);
        font-weight: 600;
    }
    .check,
    .radios label {
        display: flex;
        align-items: center;
        gap: 8px;
        color: white;
    }
    .radios {
        display: flex;
        flex-wrap: wrap;
        gap: 6px 16px;
    }
    .pair {
        display: flex;
        gap: 16px;
    }
    .pair label {
        display: flex;
        align-items: center;
        gap: 8px;
        flex: 1;
    }
    .pair input {
        width: 100%;
    }
    .wide {
        width: 100%;
    }
    .wifi {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .wifi .btn {
        align-self: flex-start;
    }
    .small {
        font-size: 13px;
        margin: 0;
    }
    dl {
        display: grid;
        grid-template-columns: auto 1fr;
        align-items: baseline;
        gap: 10px 16px;
        margin: 12px 0 0;
    }
    dt {
        color: var(--text-label);
    }
    dd {
        margin: 0;
        font-weight: 600;
    }
    .firmware {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
    }
    .selectable {
        user-select: text;
    }
</style>
