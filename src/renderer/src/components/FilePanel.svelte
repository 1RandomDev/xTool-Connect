<script lang="ts">
    import { faUpload } from '@fortawesome/free-solid-svg-icons';
    import { api } from '../lib/api.ts';
    import { formatBytes, formatDuration, formatMillimeters } from '../lib/format.ts';
    import { device } from '../lib/stores.svelte.ts';
    import Icon from './Icon.svelte';

    const snap = $derived(device.snapshot);
    const canUpload = $derived(snap.actions.upload);
    const job = $derived(snap.job);
    const wrongMode = $derived((job?.forDotMode ?? snap.dotMode) !== snap.dotMode);
    const uploading = $derived(snap.busy === 'uploading');

    let dragging = $state(false);

    function onDrop(event: DragEvent) {
        event.preventDefault();
        dragging = false;
        const file = event.dataTransfer?.files[0];
        if (file && canUpload) void api.uploadJobFile(api.getPathForFile(file));
    }

    function onDragOver(event: DragEvent) {
        event.preventDefault();
        if (canUpload) dragging = true;
    }
</script>

<!-- The whole area opens the file dialog, as in version 1 -->
<button
    class={['file', { dragging }]}
    disabled={!canUpload}
    onclick={() => api.chooseAndUploadJob()}
    ondragover={onDragOver}
    ondragleave={() => (dragging = false)}
    ondrop={onDrop}
>
    <span class="upload">
        {#if uploading}
            <span class="spinner big"></span>
            <span class="text">Uploading…</span>
        {:else}
            <span class="icon"><Icon icon={faUpload} /></span>
            <span class="text">Upload file</span>
            <span class="hint">Click to select or drag file here.<br />Supported file types: <b>.gcode</b>, .gc, .g, .nc, .cub, .txt</span>
        {/if}
    </span>

    {#if job && !uploading}
        <span class="job">
            <span class="name" title={job.name}>{job.name}</span>
            <span class="details">
                {#if job.lineCount > 0}
                    <span>{formatBytes(job.sizeBytes)}</span>
                    <span>{job.lineCount.toLocaleString('en')} lines</span>
                    <span title="Estimate without acceleration">~{formatDuration(job.estimatedSeconds)}</span>
                {/if}
                {#if job.bounds}
                    <span>{formatMillimeters(job.bounds.maxX - job.bounds.minX)} × {formatMillimeters(job.bounds.maxY - job.bounds.minY)}</span>
                {/if}
            </span>
            {#if wrongMode}
                <span class="warning-box">
                    The positioning mode was changed, so the position of the uploaded job would be wrong. Please upload the job again.
                </span>
            {/if}
            {#if job.ignoredLines > 0 || job.unsupportedCommands.length > 0}
                <span class="warning-box">
                    {#if job.ignoredLines > 0}{job.ignoredLines} lines will be ignored by the device.{/if}
                    {#if job.unsupportedCommands.length > 0}Unsupported commands: {job.unsupportedCommands.join(', ')}.{/if}
                </span>
            {/if}
        </span>
    {/if}
</button>

<style>
    .file {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 12px;
        width: 100%;
        /* Keeps the drop target large while no job is loaded */
        min-height: 180px;
        padding: 12px 18px;
        color: var(--text);
        background-color: var(--bg-dark);
        border: 1px dashed #a0a0a0;
        border-radius: 4px;
        text-align: center;
        cursor: pointer;
        transition: border-color 0.2s;
    }
    /* Children must not swallow the drag events, otherwise the highlight flickers */
    .file * {
        pointer-events: none;
    }
    .file:enabled:hover,
    .file.dragging {
        border-color: var(--green);
    }
    .file:disabled {
        cursor: no-drop;
    }
    .file:disabled .upload {
        filter: brightness(0.4);
    }
    .upload {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 8px;
    }
    .icon {
        font-size: 34px;
    }
    .text {
        font-size: 18px;
    }
    .hint {
        font-size: 10px;
        line-height: 1.5;
        color: #929292;
    }
    .spinner.big {
        font-size: 32px;
    }
    .job {
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
        width: 100%;
        padding-top: 12px;
        border-top: 1px solid #3a3b3e;
    }
    .name {
        max-width: 100%;
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    .details {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 4px 14px;
        font-size: 13px;
        color: var(--text-muted);
    }
    .warning-box {
        font-size: 13px;
    }
</style>
