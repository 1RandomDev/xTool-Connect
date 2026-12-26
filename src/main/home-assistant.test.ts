import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { JobSummary } from '../shared/types.ts';
import { analyzeGcode } from './device/gcode.ts';
import { sendJob, testWebhook, type FetchFunction } from './home-assistant.ts';

const URL = 'http://homeassistant.local:8123/api/webhook/abc';

function answer(body: string): { fetch: FetchFunction; messages: Record<string, unknown>[] } {
    const messages: Record<string, unknown>[] = [];
    return {
        messages,
        fetch: async (_url, init) => {
            messages.push(JSON.parse(String(init.body)));
            return new Response(body);
        },
    };
}

describe('Home Assistant webhook', () => {
    it('sends the profile of a job', async () => {
        const profile = analyzeGcode('M17 S1\nG1 X10 F600 S100\nG1 X0\nM18\n');
        const summary = { name: 'box.gcode', uploadedAt: 5, forDotMode: false } as JobSummary;
        const { fetch, messages } = answer('{"result":"ok"}');
        assert.deepEqual(await sendJob(fetch, URL, summary, profile), { ok: true, value: undefined });
        assert.deepEqual(messages, [
            {
                type: 'job',
                name: 'box.gcode',
                sizeBytes: 34,
                lineCount: 4,
                totalQueued: 4,
                estimatedSeconds: 2,
                forDotMode: false,
                uploadedAt: 5,
                checkpoints: { line: [0, 1, 2, 3, 4], queued: [0, 1, 2, 3, 4], time: [0, 0, 1, 2, 2] },
            },
        ]);
    });

    it('detects an unknown webhook, which Home Assistant answers with an empty 200', async () => {
        assert.equal((await testWebhook(answer('').fetch, URL)).ok, false);
    });

    it('reports an unreachable server and an invalid URL', async () => {
        const failing: FetchFunction = async () => {
            throw new TypeError('fetch failed');
        };
        assert.equal((await testWebhook(failing, URL)).ok, false);
        assert.equal((await testWebhook(answer('{"result":"ok"}').fetch, 'homeassistant/api')).ok, false);
    });
});
