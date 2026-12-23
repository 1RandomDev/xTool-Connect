import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { analyzeGcode } from './gcode.ts';
import { ProgressEstimator } from './progress.ts';

/** 2000 moves of 10 mm at 600 mm/min (1 s each). */
function bigJob(): string {
    return Array.from({ length: 2000 }, (_, i) => `G1 X${((i + 1) % 2) * 10} F600 S100`).join('\n') + '\n';
}

describe('ProgressEstimator', () => {
    it('places the machine one full queue behind the reader', () => {
        const profile = analyzeGcode(bigJob());
        const estimator = new ProgressEstimator(profile);
        // Reader at line 1012: 500 lines executed = 500 s of 2000 s
        const progress = estimator.update({ progress: 0, working: 0, line: 1012 }, 500);
        assert.ok(Math.abs(progress.percent - 25) < 0.1, `percent ${progress.percent}`);
        assert.ok(progress.estimated);
        assert.ok(progress.remainingSeconds !== null && Math.abs(progress.remainingSeconds - 1500) < 1);
    });

    it('extrapolates after the end of the file using the measured speed', () => {
        const profile = analyzeGcode(bigJob());
        const eof = Math.floor(profile.sizeBytes / 16);
        const estimator = new ProgressEstimator(profile);
        // The machine runs at half the estimated speed: 744 s for 744 estimated lines would be 1488 s real time
        estimator.update({ progress: 0, working: 0, line: 1256 }, 1488);
        const atEof = estimator.update({ progress: 100, working: 0, line: eof }, 1490);
        assert.ok(atEof.percent > 70 && atEof.percent < 80, `percent at EOF ${atEof.percent}`);
        const later = estimator.update({ progress: 100, working: 0, line: eof }, 1690);
        assert.ok(later.percent > atEof.percent, 'progress keeps growing after the end of the file');
        assert.ok(later.percent <= 99.5);
    });

    it('never goes backwards and never reaches 100 % while running', () => {
        const profile = analyzeGcode(bigJob());
        const estimator = new ProgressEstimator(profile);
        const a = estimator.update({ progress: 0, working: 0, line: 1500 }, 1000);
        const b = estimator.update({ progress: 0, working: 0, line: 1400 }, 1001);
        assert.ok(b.percent >= a.percent);
        estimator.update({ progress: 100, working: 0, line: Math.floor(profile.sizeBytes / 16) }, 1002);
        const end = estimator.update({ progress: 100, working: 0, line: Math.floor(profile.sizeBytes / 16) }, 99999);
        assert.equal(end.percent, 99.5);
    });

    it('treats a small file as completely read', () => {
        // 62 bytes, 9 lines: the firmware reports line 3 after reading the whole file
        const profile = analyzeGcode('M17 S1\nG90\nG92 X0 Y0\nG1 F600 S0\nG1 X20\nG1 Y20\nG1 X0\nG1 Y0\nM18\n');
        const estimator = new ProgressEstimator(profile);
        const progress = estimator.update({ progress: 100, working: 4000, line: 3 }, 4);
        assert.ok(Math.abs(progress.percent - 50) < 0.1, `percent ${progress.percent}`);
    });

    it('falls back to the firmware value without an analysis', () => {
        const estimator = new ProgressEstimator(null);
        const progress = estimator.update({ progress: 100, working: 0, line: 5 }, 10);
        assert.equal(progress.percent, 99.5);
        assert.equal(progress.estimated, false);
        assert.equal(progress.remainingSeconds, null);
    });
});
