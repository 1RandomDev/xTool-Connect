<script lang="ts">
    import ConfirmDialog from './components/ConfirmDialog.svelte';
    import Toasts from './components/Toasts.svelte';
    import { api } from './lib/api.ts';
    import { startJob } from './lib/start.ts';
    import { device } from './lib/stores.svelte.ts';
    import Connect from './views/Connect.svelte';
    import Control from './views/Control.svelte';
    import Settings from './views/Settings.svelte';
    import WifiSetup from './views/WifiSetup.svelte';

    let view = $state<'main' | 'settings' | 'wifi'>('main');
    const connected = $derived(device.snapshot.connection === 'connected');

    $effect(() => api.onStartRequest(async () => api.answerStartRequest(await startJob())));

    // Leaving the device views when the connection ends
    $effect(() => {
        if (!connected && view === 'settings') view = 'main';
    });
</script>

{#if connected}
    {#if view === 'settings'}
        <Settings onBack={() => (view = 'main')} />
    {:else}
        <Control onOpenSettings={() => (view = 'settings')} />
    {/if}
{:else if view === 'wifi'}
    <WifiSetup onBack={() => (view = 'main')} />
{:else}
    <Connect onOpenWifiSetup={() => (view = 'wifi')} />
{/if}

<Toasts />
<ConfirmDialog />
