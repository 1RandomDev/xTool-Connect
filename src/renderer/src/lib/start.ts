import { api } from './api.ts';
import { confirmDialog, settings } from './stores.svelte.ts';

/**
 * Starts the uploaded job, after asking the user unless that is disabled in
 * the settings. Resolves with false if the job was not started.
 */
export async function startJob(): Promise<boolean> {
    if (settings.value?.confirmStart) {
        const answer = await confirmDialog.ask({
            title: 'Start job?',
            message: 'The laser starts immediately. Only start the job while you are at the device and watching it.',
            confirmLabel: 'Start',
            checkboxLabel: "Don't ask again",
        });
        if (!answer.confirmed) return false;
        if (answer.checked) await settings.update({ confirmStart: false });
    }
    return (await api.start()).ok;
}
