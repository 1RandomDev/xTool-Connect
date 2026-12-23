import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Bounds } from '../../shared/types.ts';
import { analyzeGcode } from './gcode.ts';
import { detectOffset, shiftJob, type Offset } from './laser-offset.ts';

const NONE = { x: 0, y: 0 };
const CONFIGURED = { x: -18, y: 0.2 };

/** 40 x 20 mm rectangle as LightBurn 1.7.08 generates it, optionally with its process offset. */
const absolute = ({ x, y }: Offset) =>
    `; GRBL device profile, absolute coords\n; Bounds: X80 Y40 to X120 Y60\nG92 X0 Y0\nG90\nM4\nG0 X${80 + x}Y${40 + y}\nG1 Y${60 + y}S250F3000\nG1 X${120 + x}\nG1 Y${40 + y}\nG1 X${80 + x}\nG1 S0\nM5\nM18\n`;
const relative = ({ x, y }: Offset) =>
    `; GRBL device profile, current position\n; Bounds: X${x} Y${y} to X${40 + x} Y${20 + y}\nG92 X0 Y0\nG91\nM4\nG0 X${x}Y${y}\nG1 Y20S250F3000\nG1 X40\nG1 Y-20\nG1 X-40\nG1 S0\nM5\nG0 X${-x}Y${-y}\nM18\n`;
const xcs = ({ x, y }: Offset) =>
    `G92 X192Y185\n# gc={"offset":{"x":${x},"y":${y}}}\nG90\nG0X${192 + x}Y${185 + y}\nG1X${232 + x}Y${185 + y}S10F1200\nG1X${232 + x}Y${215 + y}\nG0 X192Y185\nM18\n`;
const withoutComments = (gcode: string) => gcode.replace(/^[;#].*\n/gm, '');

function assertBounds(actual: Bounds | null, expected: Bounds): void {
    assert.ok(actual);
    for (const key of ['minX', 'minY', 'maxX', 'maxY'] as const) {
        assert.ok(Math.abs(actual[key] - expected[key]) < 1e-6, `${key}: ${actual[key]} instead of ${expected[key]}`);
    }
}

/** Position after the last move, relative to the start. */
function endPosition(gcode: string): Offset {
    const bounds = analyzeGcode(`${gcode}G91\nG1 X1000 Y1000\n`).moveBounds!;
    return { x: Math.round((bounds.maxX - 1000) * 1000) / 1000, y: Math.round((bounds.maxY - 1000) * 1000) / 1000 };
}

describe('detectOffset', () => {
    for (const [name, job] of Object.entries({ absolute, relative, xcs })) {
        it(`finds the offset that a file already contains (${name})`, () => {
            assert.deepEqual(detectOffset(job(CONFIGURED), CONFIGURED), CONFIGURED);
            assert.deepEqual(detectOffset(job(NONE), CONFIGURED), NONE);
        });
    }

    it('works without comments in relative coordinates', () => {
        assert.deepEqual(detectOffset(withoutComments(relative(CONFIGURED)), CONFIGURED), CONFIGURED);
        assert.deepEqual(detectOffset(withoutComments(relative(NONE)), CONFIGURED), NONE);
    });

    it('tolerates small differences to the configured offset', () => {
        assert.deepEqual(detectOffset(relative({ x: -17.5, y: 1 }), CONFIGURED), { x: -17.5, y: 1 });
    });

    it('is not confused by a job that only uses a part of the design, e.g. an image with a border', () => {
        const job = absolute(NONE).replace('to X120 Y60', 'to X140 Y60');
        assert.deepEqual(detectOffset(job, CONFIGURED), NONE);
    });
});

describe('shiftJob', () => {
    const jobs: [string, string, Bounds][] = [
        ['absolute', absolute(NONE), { minX: 80, minY: 40, maxX: 120, maxY: 60 }],
        ['relative', relative(NONE), { minX: 0, minY: 0, maxX: 40, maxY: 20 }],
        ['xcs', xcs(NONE), { minX: 0, minY: 0, maxX: 40, maxY: 30 }],
        ['starting with the laser on', 'G92 X0 Y0\nG90\nG1 X40 F600 S10\nX0\nG1 Y20\nG1 Y0\n', { minX: 0, minY: 0, maxX: 40, maxY: 20 }],
        ['first move on one axis', 'G92 X5 Y5\nG90\nG0 X10 F600\nG1 X20 S10\nG1 Y15\n', { minX: 5, minY: 0, maxX: 15, maxY: 10 }],
        ['scan lines', 'G92 X0 Y0\nG90\nG0 X10Y10\nG91\nG1 X20S10F600\nG1 X0.2Y1S0\nG1 X-20S10\nG90\nG0 X0 Y0\n', { minX: 10, minY: 10, maxX: 30.2, maxY: 11 }],
    ];

    for (const [name, job, bounds] of jobs) {
        it(`moves the engraving, but not the end position (${name})`, () => {
            assertBounds(analyzeGcode(job).burnBounds, bounds);
            const shifted = shiftJob(job, CONFIGURED);
            assertBounds(analyzeGcode(shifted).burnBounds, {
                minX: bounds.minX - 18,
                minY: bounds.minY + 0.2,
                maxX: bounds.maxX - 18,
                maxY: bounds.maxY + 0.2,
            });
            const end = endPosition(job);
            if (end.x === 0 && end.y === 0) assert.deepEqual(endPosition(shifted), NONE);
        });
    }

    it('does not travel to the shifted start position, where a limit switch could be', () => {
        const job = `${absolute(NONE).replace('M18\n', '')}G0 X0 Y0\nM18\n`;
        assert.equal(analyzeGcode(shiftJob(job, CONFIGURED)).moveBounds?.minX, 0);
    });

    it('can remove an offset again', () => {
        for (const job of [absolute, relative, xcs]) {
            const cleaned = shiftJob(job(CONFIGURED), { x: 18, y: -0.2 });
            assertBounds(analyzeGcode(cleaned).burnBounds, analyzeGcode(job(NONE)).burnBounds!);
        }
    });

    it('leaves the file unchanged without an offset', () => {
        assert.equal(shiftJob(absolute(NONE), NONE), absolute(NONE));
    });
});
