import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeGcode, frameBounds } from './gcode.ts';
import { convertCubiioJob, isCubiioJob, isLightBurnFrame, wrapLightBurnFrame } from './lightburn.ts';

/** Shortened output of LightBurn 1.7.08. */
function cubiioJob(options: { start?: string[]; end?: string[] } = {}): string {
    const script = (name: string, lines?: string[]) => (lines ? [`;USER ${name} SCRIPT`, ...lines, `;USER ${name} SCRIPT`, ''] : []);
    return [
        '; LightBurn 1.7.08',
        '; Cubiio 2 device profile, absolute coords',
        '; Bounds: X80 Y40 to X120 Y60',
        '',
        ...script('START', options.start),
        'G00 G17 G40 G21 G54',
        'G90',
        'M3',
        '; Cut @ 50 mm/sec, 25% power',
        'G0 X62Y40.2',
        '; Layer C00',
        'G1 Y60.2S63.8F3000',
        'G1 X102',
        '; Scan @ 100 mm/sec, 30% power',
        'G0 X89.4Y51.7',
        'G91',
        'G1 X-2.5F6000S0',
        'G1 X-10S76.5',
        'G90',
        'G1 S0',
        'M5',
        'G90',
        '',
        ...script('END', options.end),
        'M2',
        '',
    ].join('\n');
}

const START = ['[program start]', 'M17 S1', 'M207 S1', 'M106 S0', 'M205 X430 Y400', 'M101', 'G92 X0 Y0'];
const FRAME = 'G00 G17 G40 G21 G54\nG90\nG0 X80Y40\nG1 X120S0F3000\nG1 Y60\nG1 X80\nG1 Y40\nG90\n';

const commands = (gcode: string) => gcode.split('\n').filter(line => line !== '' && !line.startsWith(';'));

describe('isCubiioJob', () => {
    it('recognizes only files of the Cubiio profile', () => {
        assert.equal(isCubiioJob(cubiioJob()), true);
        assert.equal(isCubiioJob(cubiioJob().replace('Cubiio 2', 'GRBL')), false);
        assert.equal(isCubiioJob(FRAME), false);
    });
});

describe('convertCubiioJob', () => {
    it('scales the power to 0-1000 and uses the dynamic laser mode', () => {
        const result = commands(convertCubiioJob(cubiioJob({ start: START, end: ['M18'] }), 'absolute'));
        assert.deepEqual(result, [
            ...START.slice(1),
            'G00 G17 G40 G21 G54',
            'G90',
            'M4',
            'G0 X62Y40.2',
            'G1 Y60.2S250F3000',
            'G1 X102',
            'G0 X89.4Y51.7',
            'G91',
            'G1 X-2.5F6000S0',
            'G1 X-10S300',
            'G90',
            'G1 S0',
            'M5',
            'G90',
            'G90',
            'G0 X0 Y0',
            'M18',
        ]);
    });

    it('adds the start and end commands if the profile has none', () => {
        const result = commands(convertCubiioJob(cubiioJob(), 'absolute'));
        assert.deepEqual(result.slice(0, 6), START.slice(1));
        assert.deepEqual(result.slice(-3), ['G90', 'G0 X0 Y0', 'M18']);
    });

    it('gives the same result with and without the recommended scripts', () => {
        const withScripts = convertCubiioJob(cubiioJob({ start: START.slice(1), end: ['M18'] }), 'center');
        assert.deepEqual(commands(withScripts), commands(convertCubiioJob(cubiioJob(), 'center')));
    });

    it('keeps the user scripts, including other finish positions', () => {
        const start = ['M17 S1', 'M106 S0', 'M102 S0.6', 'G92 X0 Y0'];
        const result = commands(convertCubiioJob(cubiioJob({ start, end: ['G0 X10 Y20', 'M18'] }), 'absolute'));
        assert.deepEqual(result.slice(0, 4), start);
        assert.deepEqual(result.slice(-3), ['G90', 'G0 X10 Y20', 'M18']);
    });

    it('keeps the values if LightBurn already uses 0-1000', () => {
        const job = cubiioJob().replace('S63.8', 'S250').replace('S76.5', 'S300');
        const result = commands(convertCubiioJob(job, 'absolute'));
        assert.ok(result.includes('G1 Y60.2S250F3000'));
        assert.ok(result.includes('G1 X-10S300'));
    });

    it('never exceeds the power of the layer', () => {
        const job = cubiioJob().replace('S76.5', 'S85');
        assert.ok(commands(convertCubiioJob(job, 'absolute')).includes('G1 X-10S300'));
    });

    it('handles Windows line endings', () => {
        const job = cubiioJob({ start: START, end: ['M18'] });
        assert.equal(convertCubiioJob(job.replaceAll('\n', '\r\n'), 'absolute'), convertCubiioJob(job, 'absolute'));
    });
});

describe('job origin', () => {
    /** What LightBurn generates with "Current Position" in the GRBL profile: the bounds start at the process offset. */
    const cases = [
        ['topLeft', 0, 0],
        ['center', -20, -10],
        ['bottomRight', -40, -20],
        ['top', -20, 0],
        ['left', 0, -10],
    ] as const;

    for (const [origin, x, y] of cases) {
        it(`places job and frame relative to the head (${origin})`, () => {
            const job = analyzeGcode(convertCubiioJob(cubiioJob({ start: START, end: ['M18'] }), origin));
            assert.ok(job.burnBounds);
            // The design starts at X80 Y40; the first cut of the job at X62 Y40.2 because of the process offset
            assert.ok(Math.abs(job.burnBounds.minX - (x - 18)) < 1e-9);
            assert.ok(Math.abs(job.burnBounds.minY - (y + 0.2)) < 1e-9);

            const frame = analyzeGcode(wrapLightBurnFrame(FRAME, { dotMode: false, dotPower: 30, origin }));
            assert.deepEqual(frameBounds(frame), { minX: x, minY: y, maxX: x + 40, maxY: y + 20 });
        });
    }
});

describe('return move', () => {
    it('is added for every origin', () => {
        for (const origin of ['absolute', 'topLeft', 'center'] as const) {
            const text = convertCubiioJob(cubiioJob({ start: START, end: ['M18'] }), origin);
            const back = { absolute: 'G0 X0 Y0', topLeft: 'G0 X80 Y40', center: 'G0 X100 Y50' }[origin];
            assert.deepEqual(commands(text).slice(-3), ['G90', back, 'M18']);
        }
    });

    it('in the end script leads to the start position with every origin', () => {
        for (const origin of ['absolute', 'topLeft', 'center'] as const) {
            const text = convertCubiioJob(cubiioJob({ start: START, end: ['G90', 'G0 X0 Y0', 'G1 X50 S0', 'M18'] }), origin);
            const [returnLine, moveLine] = commands(text).slice(-3);
            const start = { absolute: 'G0 X0 Y0', topLeft: 'G0 X80 Y40', center: 'G0 X100 Y50' }[origin];
            assert.equal(returnLine, start);
            assert.equal(moveLine, 'G1 X50 S0');
        }
    });
});

describe('isLightBurnFrame', () => {
    it('tells frames from jobs', () => {
        assert.equal(isLightBurnFrame(FRAME), true);
        assert.equal(isLightBurnFrame(cubiioJob()), false);
        assert.equal(isLightBurnFrame('G0 X1\nG1 X5S0.5\n'), false);
        assert.equal(isLightBurnFrame('G0 X1\nG1 X5S250\n'), false);
    });
});

describe('wrapLightBurnFrame', () => {
    it('keeps the outline and returns to the start position', () => {
        const frame = wrapLightBurnFrame(FRAME, { dotMode: false, dotPower: 30, origin: 'absolute' });
        assert.ok(frame.includes('M106 S1'));
        assert.deepEqual(frameBounds(analyzeGcode(frame)), { minX: 80, minY: 40, maxX: 120, maxY: 60 });
        assert.deepEqual(commands(frame).slice(-3), ['G90', 'G0 X0 Y0', 'M18']);
    });

    it('traces with the weak laser in dot mode', () => {
        const frame = wrapLightBurnFrame(FRAME, { dotMode: true, dotPower: 30, origin: 'absolute' });
        assert.ok(frame.includes('M106 S0'));
        assert.ok(frame.includes('G1 F1000S30'));
        assert.deepEqual(analyzeGcode(frame).burnBounds, { minX: 80, minY: 40, maxX: 120, maxY: 60 });
    });
});
