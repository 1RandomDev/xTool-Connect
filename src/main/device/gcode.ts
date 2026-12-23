/**
 * G-code analysis that mimics the parser of the xTool D1 Pro firmware
 * (see "GCODE" in XTOOL_PROTOCOL.md):
 * - only lines starting with an uppercase G, X or M are executed,
 * - a line starting with X repeats the last G0/G1,
 * - G0 and G1 keep separate feed rates,
 * - every executed line takes one entry in the 512-entry motion queue.
 */
import type { Bounds } from '../../shared/types.ts';

/** Feed rates in mm/min that are assumed until the file sets its own. */
const DEFAULT_RAPID_FEED = 3000;
const DEFAULT_CUT_FEED = 1000;
/** Upper limit for the number of checkpoints stored per profile. */
const MAX_CHECKPOINTS = 4000;

const SUPPORTED_G_CODES = new Set(['0', '1', '1.1', '20', '21', '27', '90', '91', '92']);

/**
 * Cumulative values sampled at increasing line numbers. Between two checkpoints
 * the values are interpolated linearly.
 */
export interface Checkpoints {
    /** Number of lines read (the firmware's `line` counter). */
    line: number[];
    /** Number of queue entries produced by these lines. */
    queued: number[];
    /** Estimated seconds needed to execute these lines. */
    time: number[];
}

export interface GcodeProfile {
    sizeBytes: number;
    /** Number of `\n` in the file, which is what the firmware counts. */
    lineCount: number;
    totalQueued: number;
    estimatedSeconds: number;
    checkpoints: Checkpoints;
    /** Bounds of the moves with the laser on. All bounds are relative to the head position at the start. */
    burnBounds: Bounds | null;
    /** Bounds of all G1 moves, also with power 0. */
    cutBounds: Bounds | null;
    /** Bounds of all positions reached by moves. */
    moveBounds: Bounds | null;
    /** Non-empty lines that are not comments and that the firmware ignores. */
    ignoredLines: number;
    unsupportedCommands: string[];
}

export interface NormalizeResult {
    text: string;
    fixedLines: number;
}

/**
 * Rewrites lines that the firmware would ignore, following GRBL semantics:
 * - leading whitespace is removed,
 * - a line starting with Y repeats the last motion command (`Y5` -> `G1 Y5`),
 * - a line that only sets F or S is sent as `G1 F...`/`G1 S...`, followed by
 *   `G0` if the modal motion was G0, so that the following X lines keep moving rapidly.
 */
export function normalizeGcode(text: string): NormalizeResult {
    const lines = text.split('\n');
    let motion: 'G0' | 'G1' | null = null;
    let fixedLines = 0;

    for (let i = 0; i < lines.length; i++) {
        const original = lines[i] ?? '';
        let line = original.replace(/^[ \t]+/, '');
        const first = line[0];

        if (first === 'G') {
            const code = parseCommandNumber(line);
            if (code === '0') motion = 'G0';
            else if (code === '1') motion = 'G1';
        } else if (first === 'Y') {
            line = `${motion ?? 'G1'} ${line}`;
        } else if ((first === 'F' || first === 'S') && /^[FS]/.test(line)) {
            if (/[XY]/.test(line)) {
                line = `${motion ?? 'G1'} ${line}`;
            } else {
                line = motion === 'G0' ? `G1 ${line}\nG0` : `G1 ${line}`;
                if (motion === null) motion = 'G1';
            }
        }

        if (line !== original) {
            lines[i] = line;
            fixedLines++;
        }
    }

    return { text: lines.join('\n'), fixedLines };
}

/** Analyzes a G-code file as the firmware would execute it. */
export function analyzeGcode(text: string): GcodeProfile {
    let lineCount = 0;
    for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) lineCount++;
    const sampleEvery = Math.max(1, Math.ceil(lineCount / MAX_CHECKPOINTS));

    const checkpoints: Checkpoints = { line: [0], queued: [0], time: [0] };
    const unsupported = new Set<string>();
    const burn = new BoundsBuilder();
    const cuts = new BoundsBuilder();
    const moves = new BoundsBuilder();

    let x = 0;
    let y = 0;
    // Head position at the start = 0/0; G92 changes the coordinates, but not the position
    let offsetX = 0;
    let offsetY = 0;
    let absolute = true;
    let motion: '0' | '1' = '0';
    let rapidFeed = DEFAULT_RAPID_FEED;
    let cutFeed = DEFAULT_CUT_FEED;
    let power = 0;
    let queued = 0;
    let seconds = 0;
    let ignoredLines = 0;

    let start = 0;
    for (let lineNo = 1; start < text.length; lineNo++) {
        let end = text.indexOf('\n', start);
        if (end === -1) end = text.length;
        const line = text.slice(start, end);
        start = end + 1;

        const first = line[0];
        if (first === 'G' || first === 'X' || first === 'M') {
            queued++;
            if (first !== 'M') {
                const code = first === 'X' ? motion : parseCommandNumber(line);
                const params = parseParams(line);

                if (code === '0' || code === '1' || code === '1.1' || code === '27') {
                    let targetX = x;
                    let targetY = y;
                    let feed: number;

                    if (code === '27') {
                        targetX = 0;
                        targetY = 0;
                        feed = 1800;
                    } else {
                        const relative = code === '1.1' || !absolute;
                        if (params.X !== undefined) targetX = relative ? x + params.X : params.X;
                        if (params.Y !== undefined) targetY = relative ? y + params.Y : params.Y;

                        if (code === '0') {
                            motion = '0';
                            if (params.F !== undefined && params.F > 0) rapidFeed = params.F;
                            feed = rapidFeed;
                        } else {
                            if (code === '1') motion = '1';
                            if (params.F !== undefined && params.F > 0) cutFeed = params.F;
                            if (params.S !== undefined) power = params.S;
                            feed = cutFeed;
                        }
                    }

                    const distance = Math.hypot(targetX - x, targetY - y);
                    if (distance > 0) {
                        seconds += distance / (feed / 60);
                        const fromX = x + offsetX;
                        const fromY = y + offsetY;
                        const toX = targetX + offsetX;
                        const toY = targetY + offsetY;
                        moves.add(fromX, fromY);
                        moves.add(toX, toY);
                        if (code === '1' || code === '1.1') {
                            cuts.add(fromX, fromY);
                            cuts.add(toX, toY);
                            if (power > 0) {
                                burn.add(fromX, fromY);
                                burn.add(toX, toY);
                            }
                        }
                    }
                    x = targetX;
                    y = targetY;
                } else if (code === '90') {
                    absolute = true;
                } else if (code === '91') {
                    absolute = false;
                } else if (code === '92') {
                    if (params.X !== undefined) {
                        offsetX += x - params.X;
                        x = params.X;
                    }
                    if (params.Y !== undefined) {
                        offsetY += y - params.Y;
                        y = params.Y;
                    }
                } else if (code !== null && !SUPPORTED_G_CODES.has(code)) {
                    unsupported.add(`G${code}`);
                }
            }
        } else if (line.trim() !== '' && !/^\s*[;(%]/.test(line)) {
            ignoredLines++;
        }

        const isLast = start >= text.length;
        if (lineNo <= lineCount && (lineNo % sampleEvery === 0 || isLast || lineNo === lineCount)) {
            pushCheckpoint(checkpoints, lineNo, queued, seconds);
        }
    }
    pushCheckpoint(checkpoints, lineCount, queued, seconds);

    return {
        sizeBytes: new TextEncoder().encode(text).length,
        lineCount,
        totalQueued: queued,
        estimatedSeconds: seconds,
        checkpoints,
        burnBounds: burn.result(),
        cutBounds: cuts.result(),
        moveBounds: moves.result(),
        ignoredLines,
        unsupportedCommands: [...unsupported].sort(),
    };
}

/** Area to frame: the moves with the laser on, otherwise all G1 moves, otherwise all moves. */
export function frameBounds(profile: GcodeProfile): Bounds | null {
    return profile.burnBounds ?? profile.cutBounds ?? profile.moveBounds;
}

/** Value of `key` at `at`, interpolated from the checkpoints. `by` must be non-decreasing. */
export function interpolate(checkpoints: Checkpoints, by: keyof Checkpoints, at: number, key: keyof Checkpoints): number {
    const xs = checkpoints[by];
    const ys = checkpoints[key];
    const n = xs.length;
    if (n === 0) return 0;
    if (at <= (xs[0] ?? 0)) return ys[0] ?? 0;
    if (at > (xs[n - 1] ?? 0)) return ys[n - 1] ?? 0;

    // First index with xs[i] >= at
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((xs[mid] ?? 0) < at) lo = mid + 1;
        else hi = mid;
    }
    const x1 = xs[lo] ?? 0;
    const x0 = xs[lo - 1] ?? x1;
    const y1 = ys[lo] ?? 0;
    const y0 = ys[lo - 1] ?? y1;
    if (x1 === x0) return y0;
    return y0 + ((at - x0) / (x1 - x0)) * (y1 - y0);
}

function pushCheckpoint(checkpoints: Checkpoints, line: number, queued: number, time: number): void {
    const last = checkpoints.line.length - 1;
    if (checkpoints.line[last] === line) {
        checkpoints.queued[last] = queued;
        checkpoints.time[last] = time;
        return;
    }
    checkpoints.line.push(line);
    checkpoints.queued.push(queued);
    checkpoints.time.push(time);
}

/** Number of a G command, e.g. "1" for "G1 X5" or "1.1" for "G1.1 X5". */
export function parseCommandNumber(line: string): string | null {
    const match = /^G\s*(\d+(?:\.\d+)?)/.exec(line);
    if (!match?.[1]) return null;
    const [whole = '', fraction] = match[1].split('.');
    const normalized = String(Number(whole));
    return fraction !== undefined && Number(fraction) !== 0 ? `${normalized}.${Number(fraction)}` : normalized;
}

export interface Params {
    X?: number;
    Y?: number;
    F?: number;
    S?: number;
}

export function parseParams(line: string): Params {
    const params: Params = {};
    const regex = /([XYFS])\s*(-?\d*\.?\d+)/g;
    // Skip the command itself so that the number of "G1" is not read as a parameter
    regex.lastIndex = line[0] === 'G' ? 1 : 0;
    for (let match = regex.exec(line); match; match = regex.exec(line)) {
        const key = match[1] as keyof Params;
        if (params[key] === undefined) params[key] = Number(match[2]);
    }
    return params;
}

class BoundsBuilder {
    private minX = Infinity;
    private minY = Infinity;
    private maxX = -Infinity;
    private maxY = -Infinity;

    add(x: number, y: number): void {
        if (x < this.minX) this.minX = x;
        if (y < this.minY) this.minY = y;
        if (x > this.maxX) this.maxX = x;
        if (y > this.maxY) this.maxY = y;
    }

    result(): Bounds | null {
        if (this.minX === Infinity) return null;
        return { minX: this.minX, minY: this.minY, maxX: this.maxX, maxY: this.maxY };
    }
}
