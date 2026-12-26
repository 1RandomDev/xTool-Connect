import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeGcode, interpolate, normalizeGcode } from './gcode.ts';

describe('normalizeGcode', () => {
    it('prefixes Y lines with the modal motion', () => {
        const { text, fixedLines } = normalizeGcode('G0 X1\nY2\nG1 X3 S100\nY4\n');
        assert.equal(text, 'G0 X1\nG0 Y2\nG1 X3 S100\nG1 Y4\n');
        assert.equal(fixedLines, 2);
    });

    it('sends F and S lines as G1 and restores G0', () => {
        assert.equal(normalizeGcode('G0 X1\nF1000\nX2\n').text, 'G0 X1\nG1 F1000\nG0\nX2\n');
        assert.equal(normalizeGcode('G1 X1\nS300\n').text, 'G1 X1\nG1 S300\n');
    });

    it('removes leading whitespace and keeps comments', () => {
        assert.equal(normalizeGcode('  G1 X1\n; comment\n').text, 'G1 X1\n; comment\n');
    });

    it('leaves valid files unchanged', () => {
        const input = 'M17 S1\nG90\nG92 X0 Y0\nG1 X20 F600 S0\nX0\nM18\n';
        assert.deepEqual(normalizeGcode(input), { text: input, fixedLines: 0 });
    });
});

describe('analyzeGcode', () => {
    it('counts lines like the firmware and estimates the time', () => {
        // 20 mm at 600 mm/min = 2 s per side
        const profile = analyzeGcode('M17 S1\nG90\nG92 X0 Y0\nG1 F600 S0\nG1 X20\nG1 Y20\nG1 X0\nG1 Y0\nM18\n');
        assert.equal(profile.lineCount, 9);
        assert.equal(profile.totalQueued, 9);
        assert.equal(profile.sizeBytes, 62);
        assert.ok(Math.abs(profile.estimatedSeconds - 8) < 1e-9);
        assert.deepEqual(profile.moveBounds, { minX: 0, minY: 0, maxX: 20, maxY: 20 });
        assert.equal(profile.burnBounds, null);
    });

    it('uses separate feed rates for G0 and G1', () => {
        const profile = analyzeGcode('G0 X60 F3600\nG1 X0 F600 S100\nG0 X60\n');
        // 60 mm at 60 mm/s + 60 mm at 10 mm/s + 60 mm at 60 mm/s
        assert.ok(Math.abs(profile.estimatedSeconds - 8) < 1e-9);
        assert.deepEqual(profile.burnBounds, { minX: 0, minY: 0, maxX: 60, maxY: 0 });
    });

    it('handles relative moves, G92 and X continuation lines', () => {
        const profile = analyzeGcode('G91\nG1 X10 F600 S10\nX10\nG90\nG92 X0 Y0\nG1 Y5\n');
        assert.deepEqual(profile.burnBounds, { minX: 0, minY: 0, maxX: 20, maxY: 5 });
    });

    it('reports bounds relative to the start position if G92 sets other coordinates', () => {
        // As in the files of xTool Creative Space
        const profile = analyzeGcode('G92 X192Y185\nG90\nG0 X192Y185\nG1 X232 S10F1200\nG1 Y215\n');
        assert.deepEqual(profile.burnBounds, { minX: 0, minY: 0, maxX: 40, maxY: 30 });
    });

    it('reports ignored lines and unsupported commands', () => {
        const profile = analyzeGcode('G1 X1\nY5\n; comment\n\nG2 X1 Y1 I1\nG4 P1\n');
        assert.equal(profile.ignoredLines, 1);
        assert.deepEqual(profile.unsupportedCommands, ['G2', 'G4']);
        assert.equal(profile.totalQueued, 3);
    });

    it('keeps the number of checkpoints limited', () => {
        const lines = Array.from({ length: 20000 }, (_, i) => `G1 X${i % 2} F600 S10`).join('\n') + '\n';
        const profile = analyzeGcode(lines);
        assert.ok(profile.checkpoints.line.length <= 4002);
        assert.equal(profile.checkpoints.line.at(-1), 20000);
        assert.ok(Math.abs(interpolate(profile.checkpoints, 'line', 10000, 'time') - profile.estimatedSeconds / 2) < 0.2);
    });
});

describe('interpolate', () => {
    it('interpolates linearly and clamps at the ends', () => {
        const cp = { line: [0, 10, 20], queued: [0, 10, 10], time: [0, 5, 15] };
        assert.equal(interpolate(cp, 'line', 5, 'time'), 2.5);
        assert.equal(interpolate(cp, 'line', 15, 'time'), 10);
        assert.equal(interpolate(cp, 'line', 50, 'time'), 15);
        assert.equal(interpolate(cp, 'queued', 10, 'line'), 10);
    });
});

describe('frameBounds', () => {
    it('prefers laser moves, then G1 moves, then all moves', async () => {
        const { frameBounds } = await import('./gcode.ts');
        assert.deepEqual(frameBounds(analyzeGcode('G0 X5 Y5\nG1 X25 S0\nG1 Y25\n')), { minX: 5, minY: 5, maxX: 25, maxY: 25 });
        assert.deepEqual(frameBounds(analyzeGcode('G0 X5 Y5\nG1 X25 S0\nG1 Y25 S100\n')), { minX: 25, minY: 5, maxX: 25, maxY: 25 });
        assert.deepEqual(frameBounds(analyzeGcode('G0 X5 Y5\n')), { minX: 0, minY: 0, maxX: 5, maxY: 5 });
    });
});
