<script lang="ts">
    import { api } from '../lib/api.ts';
    import { STATE_LABELS, formatDuration } from '../lib/format.ts';
    import { startJob } from '../lib/start.ts';
    import { device } from '../lib/stores.svelte.ts';

    const snap = $derived(device.snapshot);
    const actions = $derived(snap.actions);
    const machineState = $derived(snap.state);
    const progress = $derived(snap.progress);
    const running = $derived(machineState === 'workingOffline' || machineState === 'paused');
    const frameMode = $derived(machineState === 'frameReady' || machineState === 'framing');
    const hasError = $derived(machineState === 'error' || machineState === 'tmpError');
    const active = $derived(running || frameMode || machineState === 'busy' || machineState === 'workingOnline');
</script>

<section class="status-panel">
    <div class="top">
        <div class="btn-group">
            {#if hasError}
                <button class="btn" disabled={!actions.resetError} onclick={() => api.resetError()}>Reset</button>
            {:else if machineState === 'busy'}
                <button class="btn yellow" disabled={!actions.pause} onclick={() => api.pause()}>
                    Pause{#if snap.busy === 'pausing'}<span class="spinner"></span>{/if}
                </button>
                <button class="btn yellow" disabled={!actions.resume} onclick={() => api.resume()}>
                    Resume{#if snap.busy === 'resuming'}<span class="spinner"></span>{/if}
                </button>
                <button class="btn red" disabled={!actions.stop} onclick={() => api.stop()}>
                    Stop{#if snap.busy === 'stopping'}<span class="spinner"></span>{/if}
                </button>
            {:else if running}
                {#if machineState === 'paused'}
                    <button class="btn yellow" disabled={!actions.resume} onclick={() => api.resume()}>
                        Resume{#if snap.busy === 'resuming'}<span class="spinner"></span>{/if}
                    </button>
                {:else}
                    <button class="btn yellow" disabled={!actions.pause} onclick={() => api.pause()}>
                        Pause{#if snap.busy === 'pausing'}<span class="spinner"></span>{/if}
                    </button>
                {/if}
                <button class="btn red" disabled={!actions.stop} onclick={() => api.stop()}>
                    Stop{#if snap.busy === 'stopping'}<span class="spinner"></span>{/if}
                </button>
            {:else if frameMode}
                <button class="btn gray" disabled={!actions.frame} onclick={() => api.frame()} title="Trace the outline">
                    Frame{#if snap.busy === 'framing'}<span class="spinner"></span>{/if}
                </button>
                <button class="btn" disabled={!actions.start} onclick={startJob}>
                    Start{#if snap.busy === 'starting'}<span class="spinner"></span>{/if}
                </button>
                <button class="btn red" disabled={!actions.exitFrame} onclick={() => api.exitFrame()} title="Leave the frame mode">
                    Exit{#if snap.busy === 'stopping'}<span class="spinner"></span>{/if}
                </button>
            {:else}
                <button class="btn gray" disabled={!actions.frame} onclick={() => api.frame()} title="Trace the outline of the job">
                    Frame{#if snap.busy === 'framing'}<span class="spinner"></span>{/if}
                </button>
                <button class="btn" disabled={!actions.start} onclick={startJob}>
                    Start{#if snap.busy === 'starting'}<span class="spinner"></span>{/if}
                </button>
            {/if}
        </div>

        <div class={['state', { active, error: hasError }]}
            title={snap.stateConfirmed ? '' : 'Determined by polling, the device did not report this state'}>
            {STATE_LABELS[machineState]}
            {#if running && progress}<span class="percent">{Math.floor(progress.percent)}%</span>{/if}
        </div>
    </div>

    <div class={['progress-bar', { paused: machineState === 'paused' }]}>
        <div class="filler" style:width="{running ? (progress?.percent ?? 0) : 0}%"></div>
    </div>

    <div class="info muted">
        {#if running && progress}
            <span>Elapsed {formatDuration(progress.elapsedSeconds)}</span>
            {#if progress.remainingSeconds !== null}
                <span>Remaining ~{formatDuration(progress.remainingSeconds)}</span>
            {:else}
                <span title="No analysis of the job file available">Progress reported by the device</span>
            {/if}
        {:else if machineState === 'framing'}
            <span>Tracing the outline of the job. Framing cannot be interrupted.</span>
        {:else if machineState === 'frameReady'}
            <span>Press Frame or the button on the device to trace the outline.</span>
        {:else if machineState === 'busy'}
            <span title="The device was already busy when the app connected">State unknown: running, paused or in frame mode.</span>
        {/if}
    </div>
</section>

<style>
    .status-panel {
        display: flex;
        flex-direction: column;
        gap: 8px;
    }
    .top {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
    }
    .btn-group .btn {
        height: 40px;
        min-width: 86px;
        padding: 0 14px;
    }
    .state {
        font-weight: 700;
        font-size: 25px;
        white-space: nowrap;
    }
    .state.active {
        color: #6fdc85;
    }
    .state.error {
        color: var(--red-hover);
    }
    .percent {
        margin-left: 8px;
    }
    .progress-bar {
        height: 10px;
        border-radius: 4px;
        background: var(--field-bg);
        overflow: hidden;
    }
    .filler {
        height: 100%;
        background: var(--green);
        transition: width 0.8s ease-out;
    }
    .paused .filler {
        background: var(--yellow);
    }
    .info {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 4px 14px;
        font-size: 13px;
        min-height: 1.3em;
    }
</style>
