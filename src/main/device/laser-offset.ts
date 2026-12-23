/**
 * Compensates the distance between the cross laser and the engraving laser.
 *
 * In cross mode the user aims with the cross laser, so the frame is traced as
 * it is, but the job has to be shifted by the distance. In dot mode the
 * engraving laser itself is used for aiming and nothing has to be shifted.
 * xTool Creative Space handles it the same way.
 */
import type { Bounds } from '../../shared/types.ts';
import { analyzeGcode, parseCommandNumber, parseParams } from './gcode.ts';

export interface Offset {
    x: number;
    y: number;
}

const NONE: Offset = { x: 0, y: 0 };
/** An offset in a file counts as the configured one up to this difference (mm). */
const MATCH_TOLERANCE = 2;

/** Written by xTool Creative Space; the coordinates of the job already contain this offset. */
const XCS_OFFSET = /^# gc=\{"offset":\{"x":(-?[\d.]+),"y":(-?[\d.]+)\}\}/m;
/** Bounds of the design. Contains the process offset only with "current position". */
const LIGHTBURN_HEADER = /device profile, (.+?)\r?\n; Bounds: X(-?[\d.]+) Y(-?[\d.]+) to X(-?[\d.]+) Y(-?[\d.]+)/;

export function isZero(offset: Offset): boolean {
    return offset.x === 0 && offset.y === 0;
}

/**
 * Finds the offset that a file already contains, e.g. from the process offset
 * of the LightBurn device profile. Without a comment in the file it can only
 * be recognized if it is close to the configured offset. This is not possible
 * for jobs in absolute coordinates that LightBurn sends via GRBL, because it
 * leaves out the comments.
 */
export function detectOffset(gcode: string, configured: Offset): Offset {
    const head = gcode.slice(0, 5000);
    const xcs = XCS_OFFSET.exec(head);
    if (xcs) return { x: Number(xcs[1]), y: Number(xcs[2]) };
    if (isZero(configured)) return NONE;

    const burn = analyzeGcode(gcode).burnBounds;
    if (!burn) return NONE;
    const header = LIGHTBURN_HEADER.exec(head);
    const design = header ? toBounds(header.slice(2).map(Number)) : null;

    if (design && header?.[1] === 'absolute coords') {
        const offset = {
            x: round((burn.minX + burn.maxX - design.minX - design.maxX) / 2),
            y: round((burn.minY + burn.maxY - design.minY - design.maxY) / 2),
        };
        return isClose(offset, configured, MATCH_TOLERANCE) ? offset : NONE;
    }

    // In relative modes one of the nine job origins is at 0/0, plus the offset
    const useHeader = design !== null && header?.[1] === 'current position';
    const bounds = useHeader ? design : burn;
    if (isClose(nearestOrigin(bounds, NONE), NONE, useHeader ? 0.05 : 0.3)) return NONE;
    const offset = nearestOrigin(bounds, configured);
    return isClose(offset, configured, MATCH_TOLERANCE) ? offset : NONE;
}

/**
 * Shifts all moves of a job. If the job returns to the start position at the
 * end, it still does, so that it can be repeated.
 */
export function shiftJob(gcode: string, shift: Offset): string {
    if (isZero(shift)) return gcode;
    const lines = gcode.split('\n');

    interface Move {
        index: number;
        code: '0' | '1';
        absolute: boolean;
        /** Coordinates before and after the move. */
        from: Offset;
        to: Offset;
    }
    let first: Move | null = null;
    let last: Move | null = null;
    let position = { ...NONE };
    /** Coordinates of the start position; changed by G92. */
    let start = { ...NONE };
    let absolute = true;
    let motion: '0' | '1' = '0';

    for (const [index, line] of lines.entries()) {
        if (line[0] !== 'G' && line[0] !== 'X') continue;
        const code: string | null = line[0] === 'X' ? motion : parseCommandNumber(line);
        if (code === '90') absolute = true;
        else if (code === '91') absolute = false;
        else if (code === '92') {
            const params = parseParams(line);
            const next = { x: params.X ?? position.x, y: params.Y ?? position.y };
            start = { x: start.x + next.x - position.x, y: start.y + next.y - position.y };
            position = next;
        } else if (code === '0' || code === '1') {
            motion = code;
            const params = parseParams(line);
            if (params.X === undefined && params.Y === undefined) continue;
            const to = absolute
                ? { x: params.X ?? position.x, y: params.Y ?? position.y }
                : { x: position.x + (params.X ?? 0), y: position.y + (params.Y ?? 0) };
            last = { index, code, absolute, from: position, to };
            first ??= last;
            position = to;
        }
    }
    if (!first || !last) return gcode;

    /** Parameters of a move to the given coordinates. */
    const target = (move: Move, from: Offset, to: Offset) =>
        move.absolute ? `X${round(to.x)} Y${round(to.y)}` : `X${round(to.x - from.x)} Y${round(to.y - from.y)}`;
    /** Rapid moves can be redirected; otherwise the laser may be on, so a rapid move is added. */
    const redirect = (move: Move, params: string) => {
        const rest = (lines[move.index] ?? '').replace(/^G[\d.]+/, '').replace(/[XY]\s*-?\d*\.?\d+/g, '').trim();
        return `G0 ${params}${rest ? ` ${rest}` : ''}`;
    };

    // The coordinates of the job stay the same, but its start position gets other ones
    const shiftedStart = { x: start.x - shift.x, y: start.y - shift.y };
    if (last !== first && isClose(last.to, start, 0.01)) {
        if (last.code === '0') lines[last.index] = redirect(last, target(last, last.from, shiftedStart));
        else lines.splice(last.index + 1, 0, `G0 ${target(last, last.to, shiftedStart)}`);
    }
    const from = { x: first.from.x - shift.x, y: first.from.y - shift.y };
    const setPosition = `G92 X${round(from.x)} Y${round(from.y)}`;
    if (first.code === '0') {
        lines.splice(first.index, 1, setPosition, redirect(first, target(first, from, first.to)));
    } else {
        const line = lines[first.index] ?? '';
        // Lines that start with X repeat the last command, which is the added G0 now
        lines.splice(first.index, 1, setPosition, `G0 ${target(first, from, first.from)}`, line.startsWith('X') ? `G1 ${line}` : line);
    }
    return lines.join('\n');
}

function toBounds([minX = 0, minY = 0, maxX = 0, maxY = 0]: number[]): Bounds {
    return { minX, minY, maxX, maxY };
}

/** Corner, edge or center of the bounds that is closest to a point. */
function nearestOrigin(bounds: Bounds, point: Offset): Offset {
    const nearest = (min: number, max: number, value: number) =>
        [min, (min + max) / 2, max].reduce((best, v) => (Math.abs(v - value) < Math.abs(best - value) ? v : best));
    return {
        x: round(nearest(bounds.minX, bounds.maxX, point.x)),
        y: round(nearest(bounds.minY, bounds.maxY, point.y)),
    };
}

function isClose(a: Offset, b: Offset, tolerance: number): boolean {
    return Math.abs(a.x - b.x) <= tolerance && Math.abs(a.y - b.y) <= tolerance;
}

function round(value: number): number {
    return Math.round(value * 1000) / 1000 || 0;
}
