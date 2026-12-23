import type { Bounds } from '../../shared/types.ts';

export interface FrameOptions {
    /** Feed rate in mm/min. */
    feed: number;
    /** Use the weak laser dot instead of the cross laser. */
    dotMode: boolean;
    /** Laser power for the dot mode, 0-1000. */
    dotPower: number;
}

/**
 * Builds a frame file that traces the bounding box of a job. The job and the
 * frame both start at the current head position (G92 X0 Y0), and the frame
 * returns there at the end.
 *
 * Uploaded with filetype=0, so that the firmware reports WORKING_FRAME_READY
 * and WORKING_FRAMING on the WebSocket (with a RAM frame from M206 it stays
 * silent, see /system get_working_sta in XTOOL_PROTOCOL.md).
 */
export function buildFrameGcode(bounds: Bounds, options: FrameOptions): string {
    const f = Math.round(options.feed);
    const s = options.dotMode ? Math.round(Math.min(Math.max(options.dotPower, 0), 1000)) : 0;
    const x0 = fmt(bounds.minX);
    const y0 = fmt(bounds.minY);
    const x1 = fmt(bounds.maxX);
    const y1 = fmt(bounds.maxY);

    return [
        'M17 S1',
        options.dotMode ? 'M106 S0' : 'M106 S1',
        'G90',
        'G92 X0 Y0',
        `G0 X${x0} Y${y0} F${f}`,
        `G1 X${x1} Y${y0} F${f} S${s}`,
        `G1 X${x1} Y${y1}`,
        `G1 X${x0} Y${y1}`,
        `G1 X${x0} Y${y0}`,
        'G1 S0',
        'G0 X0 Y0',
        'M18',
        '',
    ].join('\n');
}

function fmt(value: number): string {
    return (Math.round(value * 100) / 100).toString();
}
