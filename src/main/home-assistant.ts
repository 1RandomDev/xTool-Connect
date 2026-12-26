/**
 * Sends the analysis of uploaded jobs to the xTool integration of Home
 * Assistant, which cannot calculate the progress and the remaining time
 * without it. The G-code itself is not sent.
 */
import type { JobSummary, Result } from '../shared/types.ts';
import type { GcodeProfile } from './device/gcode.ts';

const TIMEOUT_MS = 10_000;

export type FetchFunction = (url: string, init: RequestInit) => Promise<Response>;

/** Sends the profile of a job that was uploaded to the device. */
export async function sendJob(fetch: FetchFunction, url: string, summary: JobSummary, profile: GcodeProfile): Promise<Result> {
    const { line, queued, time } = profile.checkpoints;
    return post(fetch, url, {
        type: 'job',
        name: summary.name,
        sizeBytes: profile.sizeBytes,
        lineCount: profile.lineCount,
        totalQueued: profile.totalQueued,
        estimatedSeconds: profile.estimatedSeconds,
        forDotMode: summary.forDotMode ?? null,
        uploadedAt: summary.uploadedAt,
        checkpoints: { line, queued, time: time.map(seconds => Math.round(seconds * 100) / 100) },
    });
}

/** Checks that the URL belongs to the xTool integration. */
export async function testWebhook(fetch: FetchFunction, url: string): Promise<Result> {
    return post(fetch, url, { type: 'test' });
}

async function post(fetch: FetchFunction, url: string, message: Record<string, unknown>): Promise<Result> {
    if (!/^https?:$/.test(URL.parse(url)?.protocol ?? '')) {
        return { ok: false, error: 'The webhook URL must start with http:// or https://.' };
    }
    let body: unknown;
    try {
        const response = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(message),
            signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        body = await response.json().catch(() => null);
    } catch (err) {
        console.error('Sending to Home Assistant failed:', err);
        return { ok: false, error: 'Home Assistant is not reachable.' };
    }
    // Home Assistant also answers with the status 200 if the webhook does not exist
    if ((body as { result?: unknown } | null)?.result !== 'ok') {
        return { ok: false, error: 'Home Assistant did not accept the test message. Check the webhook URL.' };
    }
    return { ok: true, value: undefined };
}
