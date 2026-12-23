import assert from 'node:assert/strict';
import net from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { GrblBridge } from './grbl-bridge.ts';

const calls: unknown[][] = [];
let finishJob: () => void = () => {};
const record = (name: string) => (...args: unknown[]) => void calls.push([name, ...args]);
const bridge = new GrblBridge({
    getState: () => 'Idle',
    onStarted: record('started'),
    onJob: gcode => {
        calls.push(['job', gcode]);
        return new Promise(resolve => (finishJob = resolve));
    },
    onFrame: record('frame'),
    onTimeout: record('timeout'),
    pause: record('pause'),
    resume: record('resume'),
    stop: record('stop'),
    home: record('home'),
    moveBy: record('moveBy'),
    moveTo: record('moveTo'),
    // Never the real port: a running app would pass the test jobs on to the device
}, 0);

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
let socket: net.Socket;
let replies = '';

async function send(text: string, delay = 50): Promise<string> {
    replies = '';
    socket.write(text, 'latin1');
    await wait(delay);
    return replies;
}

/** The messages below were recorded with LightBurn 1.7.08. */
describe('GrblBridge', () => {
    before(async () => {
        bridge.start();
        await wait(50);
        assert.ok(bridge.port && bridge.port !== 2354);
        socket = net.connect(bridge.port, '127.0.0.1');
        socket.on('data', data => (replies += data.toString()));
        await wait(50);
    });
    after(() => {
        socket.destroy();
        bridge.stop();
    });
    beforeEach(() => void (calls.length = 0));

    it('reports a large buffer', async () => {
        assert.match(await send('G0\n$I\n'), /^ok\n\[VER:.*\]\n\[OPT:V,254,\d{9,}\]\nok\n$/);
    });

    it('acknowledges the end of a job when it is finished', async () => {
        const reply = await send('[program start]\nM17 S1\nG92 X0 Y0\nG00 G17 G40 G21 G54\nG91\nG1 X4S250F3000\nM18\nM2\n');
        assert.equal(reply, 'ok\n'.repeat(7));
        assert.deepEqual(calls, [['started'], ['job', 'M17 S1\nG92 X0 Y0\nG91\nG1 X4S250F3000\nM18\n']]);
        assert.equal(await send('!'), '');
        await send('~');
        assert.deepEqual(calls.slice(2), [['pause'], ['resume']]);
        replies = '';
        finishJob();
        await wait(20);
        assert.equal(replies, 'ok\n');
    });

    it('does not acknowledge a stopped job', async () => {
        await send('[program start]\nM17 S1\nM2\n');
        assert.match(await send('\x18'), /^\nGrbl 1\.1f/);
        assert.deepEqual(calls.at(-1), ['stop']);
        replies = '';
        finishJob();
        await wait(20);
        assert.equal(replies, '');
    });

    it('passes on a frame after a pause', async () => {
        await send('?\nG00 G17 G40 G21 G54\nG91\nG0 X0Y-20\nG1 X40S0F3000\nG1 Y20\nG1 X-40\nG1 Y-20\nG0 Y20\nG90\n', 600);
        assert.deepEqual(calls, [['frame', 'G91\nG0 X0Y-20\nG1 X40S0F3000\nG1 Y20\nG1 X-40\nG1 Y-20\nG0 Y20\nG90\n']]);
    });

    it('executes moves', async () => {
        await send('?\nG21 G54\nG91\nG1  X0 Y-10 F3000 S0\nG90\nM2\n');
        await send('$J=G91G21X10Y0F1200\n');
        await send('G21 G54\nG90\nG1  X0 Y0 F3000 S0\nG90\nM2\n');
        await send('$H\n');
        assert.deepEqual(calls, [['moveBy', 0, -10, 50], ['moveBy', 10, 0, 20], ['moveTo'], ['home']]);
    });

    it('ignores single commands', async () => {
        await send('M5\nG0\n', 600);
        assert.deepEqual(calls, []);
    });
});
