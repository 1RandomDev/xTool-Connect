<script lang="ts">
    import { faCaretDown, faCaretLeft, faCaretRight, faCaretUp, faCrosshairs, type IconDefinition } from '@fortawesome/free-solid-svg-icons';
    import type { AppSettings, JogDirection } from '../../../shared/types.ts';
    import FilePanel from '../components/FilePanel.svelte';
    import Icon from '../components/Icon.svelte';
    import StatusPanel from '../components/StatusPanel.svelte';
    import { api } from '../lib/api.ts';
    import { device, settings } from '../lib/stores.svelte.ts';

    let { onOpenSettings }: { onOpenSettings: () => void } = $props();

    const snap = $derived(device.snapshot);

    const JOG_BUTTONS: { direction: JogDirection; icon: IconDefinition; label: string; area: string }[] = [
        { direction: 'up', icon: faCaretUp, label: 'Move up', area: 'up' },
        { direction: 'left', icon: faCaretLeft, label: 'Move left', area: 'left' },
        { direction: 'home', icon: faCrosshairs, label: 'Home', area: 'home' },
        { direction: 'right', icon: faCaretRight, label: 'Move right', area: 'right' },
        { direction: 'down', icon: faCaretDown, label: 'Move down', area: 'down' },
    ];

    async function saveNumber(key: keyof AppSettings, input: HTMLInputElement) {
        const value = Number(input.value);
        if (!Number.isFinite(value)) return;
        await settings.update({ [key]: value });
        // The store clamps the value; show the stored one
        if (settings.value) input.value = String(settings.value[key]);
    }

    async function changeSpotIntensity(input: HTMLInputElement) {
        await saveNumber('laserSpotIntensity', input);
        if (snap.laserSpotOn) await api.setLaserSpot(true);
    }
</script>

<div class="control">
    <header>
        <h3 title={snap.address ?? ''}>{snap.deviceName || snap.address}</h3>
        <div class="btn-group">
            <button class="btn gray" onclick={() => api.disconnect()}>Disconnect</button>
            <button class="btn" onclick={onOpenSettings}>Settings</button>
        </div>
    </header>

    <section class="row">
        <div>
            <h4>Move laser module</h4>
            <div class="jog">
                {#each JOG_BUTTONS as button (button.direction)}
                    <button
                        class={['btn', 'jog-btn', { home: button.direction === 'home' }]}
                        style:grid-area={button.area}
                        title={button.label}
                        aria-label={button.label}
                        disabled={!snap.actions.move}
                        onclick={() => api.move(button.direction)}
                    >
                        <Icon icon={button.icon} />
                    </button>
                {/each}
            </div>
        </div>
        {#if settings.value}
            <div class="inputs">
                <label>
                    Distance (mm)
                    <input class="field" type="number" min="0.1" max="400" step="any" value={settings.value.moveDistance}
                        onchange={event => saveNumber('moveDistance', event.currentTarget)} />
                </label>
                <label>
                    Speed (mm/s)
                    <input class="field" type="number" min="1" max="400" value={settings.value.moveSpeed}
                        onchange={event => saveNumber('moveSpeed', event.currentTarget)} />
                </label>
            </div>
        {/if}
    </section>

    <section class="row">
        <div>
            <h4>Laser spot</h4>
            <button
                class={['btn', { red: snap.laserSpotOn }]}
                disabled={!snap.actions.laserSpot}
                title={snap.dotMode ? '' : 'Only available in positioning mode "Laser dot"'}
                onclick={() => api.setLaserSpot(!snap.laserSpotOn)}
            >
                {snap.laserSpotOn ? 'Turn off' : 'Turn on'}
            </button>
        </div>
        {#if settings.value}
            <div class="inputs">
                <label>
                    Intensity (%)
                    <input class="field" type="number" min="1" max="10" value={settings.value.laserSpotIntensity}
                        disabled={!snap.dotMode}
                        onchange={event => changeSpotIntensity(event.currentTarget)} />
                </label>
            </div>
        {/if}
    </section>

    <div class="file-area">
        <FilePanel />
    </div>

    <StatusPanel />
</div>

<style>
    .control {
        display: flex;
        flex-direction: column;
        gap: 18px;
        min-height: 100vh;
        padding: 22px 36px;
    }
    /*
     * The free space is split evenly above and below the upload area, which
     * also keeps the job status at the bottom of the window, as in version 1.
     */
    .file-area {
        margin-block: auto;
    }
    header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
    }
    header h3 {
        font-size: 22px;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    h4 {
        margin: 0 0 10px;
        font-size: 16px;
    }
    .row {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
    }
    .jog {
        display: grid;
        grid-template-areas:
            '. up .'
            'left home right'
            '. down .';
        grid-template-columns: repeat(3, 35px);
        gap: 5px;
    }
    .jog-btn {
        width: 35px;
        height: 35px;
        display: grid;
        place-items: center;
        padding: 0;
        font-size: 22px;
    }
    .jog-btn.home {
        font-size: 14px;
    }
    .inputs {
        display: flex;
        flex-direction: column;
        gap: 10px;
    }
    .inputs label {
        display: flex;
        flex-direction: column;
        gap: 3px;
    }
    .inputs input {
        width: 150px;
    }
</style>
