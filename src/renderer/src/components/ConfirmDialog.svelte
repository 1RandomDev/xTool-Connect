<script lang="ts">
    import { confirmDialog } from '../lib/stores.svelte.ts';

    let checked = $state(false);
    let dialog: HTMLDialogElement | undefined = $state();
    const request = $derived(confirmDialog.request);

    $effect(() => {
        if (!dialog) return;
        if (confirmDialog.request && !dialog.open) {
            checked = false;
            dialog.showModal();
        } else if (!confirmDialog.request && dialog.open) {
            dialog.close();
        }
    });

    function answer(confirmed: boolean) {
        confirmDialog.answer({ confirmed, checked: confirmed && checked });
    }
</script>

<dialog bind:this={dialog} oncancel={event => { event.preventDefault(); answer(false); }}>
    {#if request}
        <h3>{request.title}</h3>
        <p>{request.message}</p>
        {#if request.checkboxLabel}
            <label class="checkbox">
                <input type="checkbox" bind:checked />
                {request.checkboxLabel}
            </label>
        {/if}
        <div class="buttons">
            <button class="btn outline" onclick={() => answer(false)}>Cancel</button>
            <button class={['btn', { red: request.danger }]} onclick={() => answer(true)}>{request.confirmLabel}</button>
        </div>
    {/if}
</dialog>

<style>
    dialog {
        width: min(380px, calc(100vw - 40px));
        border: 1px solid var(--border);
        border-radius: 6px;
        padding: 20px;
        color: var(--text);
        background: var(--bg);
        box-shadow: 0 8px 30px #000a;
    }
    dialog::backdrop {
        background: #000a;
    }
    h3 {
        font-size: 18px;
    }
    p {
        color: var(--text-label);
        line-height: 1.4;
    }
    .checkbox {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 16px;
    }
    .buttons {
        display: flex;
        justify-content: flex-end;
        gap: 10px;
    }
</style>
