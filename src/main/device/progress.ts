/**
 * Progress estimation for jobs executed from the SD card.
 *
 * The firmware's own `progress` value is unreliable: it assumes 16 bytes per
 * line, and once the file has been read completely it jumps to 100 % while up
 * to 512 commands are still queued (see GET /progress in XTOOL_PROTOCOL.md).
 *
 * This estimator combines the `line` counter with an analysis of the G-code:
 * - While the file is read, the reader waits whenever the motion queue is
 *   full. The machine is therefore about 512 queue entries behind the reader,
 *   which gives a good position estimate.
 * - After the end of the file, the position is extrapolated from the time,
 *   using the ratio of estimated to real time measured while reading.
 */
import { interpolate, type GcodeProfile } from './gcode.ts';
import type { JobProgress } from '../../shared/types.ts';

export const MOTION_QUEUE_SIZE = 512;
/** Never show 100 % before the firmware reports the end of the job. */
const MAX_PERCENT_WHILE_RUNNING = 99.5;
/** The measured speed ratio is only trusted after this many seconds. */
const MIN_CALIBRATION_SECONDS = 5;

export interface FirmwareProgress {
    progress: number;
    working: number;
    line: number;
}

export class ProgressEstimator {
    private readonly profile: GcodeProfile | null;
    private readonly eofLine: number;
    private maxLineSeen = 0;
    private eofReached = false;
    private eofActiveSeconds = 0;
    private eofEstimatedTime = 0;
    /** Estimated G-code seconds per real second. */
    private rate = 1;
    private lastEstimatedTime = 0;
    private lastPercent = 0;

    constructor(profile: GcodeProfile | null) {
        this.profile = profile;
        this.eofLine = profile ? Math.floor(profile.sizeBytes / 16) : -1;
    }

    /**
     * @param fw Response of GET /progress.
     * @param activeSeconds Time the job has been running, without pauses.
     */
    update(fw: FirmwareProgress, activeSeconds: number): JobProgress {
        const profile = this.profile;
        if (!profile || profile.estimatedSeconds <= 0 || !this.matches(fw.line)) {
            return this.firmwareOnly(fw, activeSeconds);
        }

        const total = profile.estimatedSeconds;

        if (!this.eofReached && this.isEndOfFile(fw.line)) {
            this.eofReached = true;
            this.eofEstimatedTime = this.timeBehindReader(profile.lineCount);
            // Without an earlier sample the file was read completely right after the start
            this.eofActiveSeconds = this.maxLineSeen > 0 ? activeSeconds : Math.min(activeSeconds, this.eofEstimatedTime / this.rate);
        }

        let estimatedTime: number;
        if (!this.eofReached) {
            this.maxLineSeen = Math.max(this.maxLineSeen, fw.line);
            estimatedTime = this.timeBehindReader(fw.line);
            if (activeSeconds >= MIN_CALIBRATION_SECONDS && estimatedTime > 0) {
                this.rate = estimatedTime / activeSeconds;
            }
        } else {
            estimatedTime = this.eofEstimatedTime + (activeSeconds - this.eofActiveSeconds) * this.rate;
        }

        estimatedTime = Math.min(Math.max(estimatedTime, this.lastEstimatedTime), total);
        this.lastEstimatedTime = estimatedTime;

        const percent = Math.min((estimatedTime / total) * 100, MAX_PERCENT_WHILE_RUNNING);
        this.lastPercent = Math.max(this.lastPercent, percent);

        return {
            percent: this.lastPercent,
            elapsedSeconds: activeSeconds,
            remainingSeconds: this.rate > 0 ? Math.max(0, (total - estimatedTime) / this.rate) : null,
            estimated: true,
        };
    }

    /** Estimated G-code time at the position about one full queue behind the reader. */
    private timeBehindReader(readerLine: number): number {
        const cp = this.profile!.checkpoints;
        const queuedAtReader = interpolate(cp, 'line', readerLine, 'queued');
        const executingLine = interpolate(cp, 'queued', Math.max(0, queuedAtReader - MOTION_QUEUE_SIZE), 'line');
        return interpolate(cp, 'line', executingLine, 'time');
    }

    /**
     * When the reader reaches the end of the file, the firmware replaces the
     * line counter with fileSize / 16. That value can also be passed while
     * reading, so it only counts as the end if it cannot be a real position.
     */
    private isEndOfFile(line: number): boolean {
        const profile = this.profile!;
        if (line !== this.eofLine) return false;
        if (this.eofLine > profile.lineCount) return true;
        if (this.maxLineSeen > this.eofLine) return true;
        // The reader fills the queue right after the start, so it is never behind this line
        const initialFill = interpolate(profile.checkpoints, 'queued', Math.min(MOTION_QUEUE_SIZE, profile.totalQueued), 'line');
        return this.eofLine < initialFill;
    }

    /** The line counter must fit the analyzed file, otherwise another file is running. */
    private matches(line: number): boolean {
        return line <= this.profile!.lineCount || line === this.eofLine;
    }

    private firmwareOnly(fw: FirmwareProgress, activeSeconds: number): JobProgress {
        const percent = Math.min(Math.max(fw.progress, 0), MAX_PERCENT_WHILE_RUNNING);
        this.lastPercent = Math.max(this.lastPercent, percent);
        return {
            percent: this.lastPercent,
            elapsedSeconds: activeSeconds,
            remainingSeconds: null,
            estimated: false,
        };
    }
}
