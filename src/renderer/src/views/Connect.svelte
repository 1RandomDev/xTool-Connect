<script lang="ts">
    import { faPlus } from '@fortawesome/free-solid-svg-icons';
    import { onMount } from 'svelte';
    import type { DiscoveredDevice } from '../../../shared/types.ts';
    import Icon from '../components/Icon.svelte';
    import { api } from '../lib/api.ts';
    import { device, settings, toasts } from '../lib/stores.svelte.ts';

    let { onOpenWifiSetup }: { onOpenWifiSetup: () => void } = $props();

    let address = $state('');
    let scanning = $state(false);
    let devices = $state<DiscoveredDevice[]>([]);
    let addressLoaded = false;

    const connecting = $derived(device.snapshot.connection === 'connecting');
    const changingWifi = $derived(device.snapshot.busy === 'changingWifi');
    const lost = $derived(device.snapshot.connection === 'lost');

    $effect(() => {
        if (!addressLoaded && settings.value) {
            address = device.snapshot.address || settings.value.deviceAddress;
            addressLoaded = true;
        }
    });

    onMount(() => {
        void scan();
    });

    async function connect(target = address) {
        const trimmed = target.trim();
        if (!trimmed || connecting) return;
        address = trimmed;
        const result = await api.connect(trimmed);
        if (!result.ok) {
            toasts.show({
                level: 'error',
                title: 'Connection failed',
                message: `${result.error} Check the IP address and make sure the device is turned on and connected to the network.`,
            });
        }
    }

    async function scan() {
        scanning = true;
        try {
            devices = await api.discoverDevices();
        } finally {
            scanning = false;
        }
    }
</script>

<button class="icon-btn add-device" title="Set up a new device" aria-label="Set up a new device" onclick={onOpenWifiSetup}>
    <Icon icon={faPlus} />
</button>

<main>
    {#if lost}
        <p class="error-box">
            The connection to {device.snapshot.address} was lost.
            {settings.value?.autoConnect ? 'Reconnecting automatically…' : ''}
        </p>
    {/if}

    {#if changingWifi}
        <p class="info-box">
            The device is joining the new WiFi network. The app connects automatically as soon as it is found, which can take up to a minute.
            <button class="link-btn" onclick={() => api.disconnect()}>Cancel search</button>
        </p>
    {/if}

    <h2>Connect your device</h2>
    <form
        onsubmit={event => {
            event.preventDefault();
            void connect();
        }}
    >
        <input class="field" placeholder="e.g. 192.168.178.30" bind:value={address} disabled={connecting} />
        <button class="btn" type="submit" disabled={!address.trim() || connecting}>
            Connect
            {#if connecting}<span class="spinner"></span>{/if}
        </button>
    </form>
    {#if settings.value}
        <label class="checkbox">
            <input
                type="checkbox"
                checked={settings.value.autoConnect}
                onchange={event => settings.update({ autoConnect: event.currentTarget.checked })}
            />
            Connect automatically
        </label>
    {/if}
</main>

<section class="discovery">
    {#each devices as found (found.ip)}
        <button class="device" onclick={() => connect(found.ip)} disabled={connecting}>
            <span>{found.name}</span>
            <span class="muted">{found.ip}</span>
        </button>
    {/each}
    <div class="scan">
        {#if scanning}
            <span class="spinner"></span> Scanning for devices
        {:else}
            {#if devices.length === 0}<span class="muted">No devices found.</span>{/if}
            <button class="link-btn" onclick={scan}>Scan again</button>
        {/if}
    </div>
</section>

<style>
    .add-device {
        position: absolute;
        top: 10px;
        left: 10px;
        display: grid;
        place-items: center;
        width: 35px;
        height: 35px;
        /* Font Awesome Free has no outlined version of circle-plus */
        border: 3px solid;
        border-radius: 50%;
        font-size: 20px;
    }
    main {
        display: flex;
        flex-direction: column;
        gap: 12px;
        width: 300px;
        margin: 0 auto;
        padding-top: 22vh;
        text-align: center;
    }
    form {
        display: flex;
        flex-direction: column;
        gap: 12px;
    }
    form > * {
        height: 36px;
        text-align: center;
    }
    .checkbox {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
    }
    .error-box,
    .info-box {
        margin: 0 0 10px;
        font-size: 14px;
    }
    .discovery {
        position: absolute;
        right: 20px;
        bottom: 20px;
        left: 20px;
        max-height: 170px;
        overflow-y: auto;
        background-color: var(--bg-dark);
        border: 1px solid #a0a0a0;
        border-radius: 4px;
    }
    .device {
        display: flex;
        justify-content: space-between;
        width: 100%;
        padding: 10px 15px;
        border: 0;
        border-bottom: 1px solid var(--border);
        color: var(--text);
        background: none;
        cursor: pointer;
        text-align: left;
    }
    .device:hover:enabled {
        background-color: #343536;
    }
    .scan {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        padding: 8px;
        color: #d1d1d1;
    }
</style>
