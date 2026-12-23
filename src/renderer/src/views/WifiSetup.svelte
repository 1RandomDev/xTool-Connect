<script lang="ts">
    import type { WifiNetwork } from '../../../shared/types.ts';
    import { api } from '../lib/api.ts';
    import { toasts } from '../lib/stores.svelte.ts';

    let { onBack }: { onBack: () => void } = $props();

    let ssid = $state('');
    let password = $state('');
    let networks = $state<WifiNetwork[]>([]);
    let scanning = $state(false);
    let submitting = $state(false);

    const ssidError = $derived(/\s/.test(ssid) ? 'The firmware does not support network names with spaces.' : '');
    const canSubmit = $derived(ssid.trim() !== '' && !ssidError && !submitting);

    async function scan() {
        scanning = true;
        const result = await api.scanWifiNetworks();
        scanning = false;
        if (result.ok) {
            networks = result.value;
            if (networks.length === 0) toasts.show({ level: 'warning', title: 'No networks found', message: '' });
        } else {
            toasts.show({ level: 'error', title: 'Scan failed', message: result.error });
        }
    }

    async function submit(event: SubmitEvent) {
        event.preventDefault();
        if (!canSubmit) return;
        submitting = true;
        const result = await api.setupWifi(ssid, password);
        submitting = false;
        if (result.ok) {
            toasts.show({
                level: 'success',
                title: 'Setup complete',
                message: 'The device connects to your network. Connect this computer to the same network and go back to connect to the device.',
            });
            ssid = '';
            password = '';
        } else {
            toasts.show({ level: 'error', title: 'Setup failed', message: result.error });
        }
    }
</script>

<main>
    <h2>Set up WiFi</h2>
    <p class="info-box">
        To enter the setup mode, press and hold the power button for 5 seconds while the device is idle. When the light flashes white,
        connect this computer to the WiFi network starting with <b>xTool_D1P_</b>.
    </p>

    <form onsubmit={submit}>
        <label for="ssid">WiFi name (SSID)</label>
        <div class="ssid">
            <input id="ssid" class="field" list="networks" maxlength="63" bind:value={ssid} autocomplete="off" />
            <button type="button" class="btn gray" onclick={scan} disabled={scanning}>
                Scan{#if scanning}<span class="spinner"></span>{/if}
            </button>
        </div>
        <datalist id="networks">
            {#each networks as network (network.ssid)}
                <option value={network.ssid}>{network.quality}%</option>
            {/each}
        </datalist>
        {#if ssidError}<span class="error">{ssidError}</span>{/if}

        <label for="password">WiFi password</label>
        <input id="password" class="field" type="password" maxlength="63" bind:value={password} />

        <button class="btn submit" type="submit" disabled={!canSubmit}>
            Complete setup{#if submitting}<span class="spinner"></span>{/if}
        </button>
        <button class="btn outline" type="button" onclick={onBack}>Go back</button>
    </form>
</main>

<style>
    main {
        width: 320px;
        margin: 0 auto;
        padding-top: 8vh;
    }
    h2 {
        text-align: center;
    }
    p {
        text-align: justify;
        line-height: 1.4;
    }
    form {
        display: flex;
        flex-direction: column;
        gap: 6px;
    }
    label {
        margin-top: 8px;
        font-weight: 500;
    }
    .field {
        height: 36px;
    }
    .ssid {
        display: flex;
        gap: 6px;
    }
    .ssid input {
        flex: 1;
        min-width: 0;
    }
    .submit {
        margin-top: 16px;
        height: 36px;
    }
    form > .btn {
        height: 36px;
    }
    .error {
        color: var(--red-hover);
        font-size: 13px;
    }
</style>
