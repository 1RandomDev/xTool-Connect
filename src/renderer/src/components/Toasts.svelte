<script lang="ts">
    import { fly } from 'svelte/transition';
    import { api } from '../lib/api.ts';
    import { device, toasts } from '../lib/stores.svelte.ts';
</script>

<div class="toasts" aria-live="polite">
    {#each toasts.items as toast (toast.id)}
        <div class="toast {toast.level}" transition:fly={{ x: 40, duration: 200 }}>
            <button class="text" title="Dismiss" onclick={() => toasts.dismiss(toast.id)}>
                <strong>{toast.title}</strong>
                {#if toast.message}<span>{toast.message}</span>{/if}
            </button>
            {#if toast.acknowledgeable}
                <button class="btn red" disabled={!device.snapshot.actions.resetError} onclick={() => api.resetError()}>
                    Acknowledge alarm
                </button>
            {/if}
        </div>
    {/each}
</div>

<style>
    .toasts {
        position: fixed;
        right: 12px;
        bottom: 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        width: min(340px, calc(100vw - 24px));
        z-index: 100;
        pointer-events: none;
    }
    .toast {
        display: flex;
        flex-direction: column;
        gap: 10px;
        border-left: 5px solid;
        border-radius: 4px;
        padding: 10px 12px;
        background: #1e1f22;
        box-shadow: 0 4px 14px #0008;
        pointer-events: auto;
    }
    .text {
        display: flex;
        flex-direction: column;
        gap: 3px;
        padding: 0;
        text-align: left;
        color: white;
        background: none;
        border: 0;
        cursor: pointer;
    }
    .toast span {
        font-size: 13px;
        color: #d4d4d4;
    }
    .info {
        border-color: #4a90d9;
    }
    .success {
        border-color: var(--green);
    }
    .warning {
        border-color: var(--yellow);
    }
    .error {
        border-color: var(--red);
    }
</style>
