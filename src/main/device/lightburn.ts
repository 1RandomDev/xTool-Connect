/**
 * Adapts the G-code that LightBurn generates to the xTool D1 Pro.
 *
 * With a "Cubiio 2" device profile LightBurn differs from its GRBL profile
 * (checked with LightBurn 1.7.08):
 * - the laser power is scaled to 0-255 instead of 0-1000,
 * - the laser is always switched on with M3 instead of M4,
 * - only absolute coordinates are available.
 */
import type { Bounds, JobOrigin } from '../../shared/types.ts';
import { analyzeGcode, frameBounds } from './gcode.ts';

/** Power scales LightBurn is known to use. */
const CUBIIO_POWER_SCALE = 255;
const DEVICE_POWER_SCALE = 1000;

/** Same as in the files of xTool Creative Space. The head position becomes the origin. */
const JOB_HEADER = ['M17 S1', 'M207 S1', 'M106 S0', 'M205 X430 Y400', 'M101', 'G92 X0 Y0'];

const CUBIIO_HEADER = /^; Cubiio\b.*device profile/m;
/** Bounds of the design in the workspace, without the process offset of the device profile. */
const DESIGN_BOUNDS = /^; Bounds: X(-?[\d.]+) Y(-?[\d.]+) to X(-?[\d.]+) Y(-?[\d.]+)/m;
const MOVE = /^(?:G0*[01](?![\d.])[^;]*[XY]|X)/;
const USER_SCRIPT_MARKER = /^;USER (START|END) SCRIPT/;
/** Written before every layer, e.g. "; Cut @ 50 mm/sec, 25% power". */
const LAYER_COMMENT = /^;.*@.*?(\d+(?:\.\d+)?)% power/;
const POWER_LINE = /^(?:G0*1(?![\d.])|M0*[34](?!\d)|[XYFS])/;
const POWER = /S(\d*\.?\d+)/;

/** True if the file was generated with a Cubiio device profile. */
export function isCubiioJob(gcode: string): boolean {
    // The header is in the first lines; a large job does not have to be searched completely
    return CUBIIO_HEADER.test(gcode.slice(0, 1000));
}

/** LightBurn sends frames without its file header and with the laser switched off. */
export function isLightBurnFrame(gcode: string): boolean {
    return !/device profile/.test(gcode.slice(0, 1000)) && !/S0*\.?0*[1-9]/.test(gcode);
}

/**
 * Converts a job of a Cubiio device profile to what the GRBL profile would
 * generate, and adds the start and end commands of the device if they are missing.
 */
export function convertCubiioJob(gcode: string, origin: JobOrigin): string {
    const lines = gcode.split(/\r?\n/);
    const bounds = DESIGN_BOUNDS.exec(gcode.slice(0, 1000));
    const [minX = 0, minY = 0, maxX = 0, maxY = 0] = bounds?.slice(1).map(Number) ?? [];
    const start = originPoint({ minX, minY, maxX, maxY }, origin);
    const scale = detectPowerScale(lines);
    const output: string[] = [];

    let inUserScript = false;
    let maxPower = DEVICE_POWER_SCALE;
    let hasStart = false;
    let bodyIndex = -1;
    let endScriptIndex = -1;
    let endScriptMoves = false;

    for (const line of lines) {
        const marker = USER_SCRIPT_MARKER.exec(line);
        if (marker) {
            inUserScript = !inUserScript;
            if (inUserScript && marker[1] === 'END') endScriptIndex = output.length;
            output.push(line);
            continue;
        }
        // Only needed by the GRBL bridge; M2 is replaced by M18, which does the same
        if (line === '[program start]' || /^M0*2(?!\d)/.test(line)) continue;

        if (inUserScript) {
            if (/^M0*17(?!\d)/.test(line)) hasStart = true;
            if (endScriptIndex !== -1 && MOVE.test(line)) endScriptMoves = true;
            // "Return to the start" in the end script; the start has other coordinates after the G92 below
            const isReturn = bodyIndex !== -1 && /^G0+\s*X0+(\.0+)?\s*Y0+(\.0+)?\s*$/.test(line);
            output.push(isReturn ? `G0 X${round(start.x)} Y${round(start.y)}` : line);
            continue;
        }
        if (bodyIndex === -1 && line !== '' && !line.startsWith(';')) bodyIndex = output.length;

        const layer = LAYER_COMMENT.exec(line);
        if (layer) maxPower = Math.min(DEVICE_POWER_SCALE, Math.round(Number(layer[1]) * 10));

        let converted = line;
        if (POWER_LINE.test(line)) {
            // Limited to the power of the layer, so that a wrong scale can never burn stronger than configured
            converted = line.replace(POWER, (_match, value: string) => {
                return `S${Math.min(maxPower, Math.round((Number(value) * DEVICE_POWER_SCALE) / scale))}`;
            });
        }
        output.push(converted.replace(/^M0*3(?!\d)/, 'M4'));
    }

    // Back to the start position, so that the job can be repeated. LightBurn only does this in relative modes.
    if (!endScriptMoves) {
        const index = endScriptIndex === -1 ? output.length : endScriptIndex;
        output.splice(index, 0, 'G90', `G0 X${round(start.x)} Y${round(start.y)}`);
    }
    if (origin !== 'absolute' && bounds && bodyIndex !== -1) output.splice(bodyIndex, 0, setPosition(start));
    if (!output.some(line => /^M0*18(?!\d)/.test(line))) output.push('M18');
    if (!hasStart) output.unshift(...JOB_HEADER);

    return output.join('\n').trimEnd() + '\n';
}

/** Coordinates of the origin on the bounding box. The Y axis points down. */
function originPoint(bounds: Bounds, origin: JobOrigin): { x: number; y: number } {
    if (origin === 'absolute') return { x: 0, y: 0 };
    const name = origin.toLowerCase();
    const pick = (atMin: boolean, atMax: boolean, min: number, max: number) => (atMin ? min : atMax ? max : (min + max) / 2);
    return {
        x: pick(name.endsWith('left'), name.endsWith('right'), bounds.minX, bounds.maxX),
        y: pick(name.startsWith('top'), name.startsWith('bottom'), bounds.minY, bounds.maxY),
    };
}

function setPosition(point: { x: number; y: number }): string {
    return `G92 X${round(point.x)} Y${round(point.y)}`;
}

function round(value: number): number {
    return Math.round(value * 1000) / 1000;
}

/** Compares the S values with the power in the layer comments, in case other LightBurn versions use 0-1000. */
function detectPowerScale(lines: string[]): number {
    let layerPercent = 0;
    let fullPower = 0;
    let inUserScript = false;
    for (const line of lines) {
        if (USER_SCRIPT_MARKER.test(line)) inUserScript = !inUserScript;
        if (inUserScript) continue;
        const layer = LAYER_COMMENT.exec(line);
        if (layer) layerPercent = Number(layer[1]);
        const power = POWER_LINE.test(line) ? POWER.exec(line) : null;
        // Without a layer comment the value itself is the lower limit of the scale
        if (power) fullPower = Math.max(fullPower, layerPercent > 0 ? (Number(power[1]) * 100) / layerPercent : Number(power[1]));
    }
    // The tolerance covers the rounding of small S values
    return fullPower > CUBIIO_POWER_SCALE * 1.2 ? DEVICE_POWER_SCALE : CUBIIO_POWER_SCALE;
}

/**
 * Adds the header the device needs for frames sent by LightBurn. In dot mode
 * the frame is traced with the weak laser instead of the cross laser.
 *
 * @param options.origin Has to be the same as for the job, so that both match.
 */
export function wrapLightBurnFrame(gcode: string, options: { dotMode: boolean; dotPower: number; origin: JobOrigin }): string {
    const bounds = frameBounds(analyzeGcode(gcode));
    const start = bounds ? originPoint(bounds, options.origin) : { x: 0, y: 0 };
    const body = gcode
        .split(/\r?\n/)
        // "G00 G17 G40 G21 G54" only repeats defaults of the device
        .filter(line => line !== '' && !line.startsWith('G00'))
        .map(line => (options.dotMode ? line.replace(/S0(?![\d.])/, '') : line));
    return [
        'M17 S1',
        'M207 S0',
        options.dotMode ? 'M106 S0' : 'M106 S1',
        'M205 X430 Y400',
        'M101',
        setPosition(start),
        'G0 F9600',
        `G1 F1000${options.dotMode ? `S${options.dotPower}` : ''}`,
        ...body,
        'G1 S0',
        'G90',
        // LightBurn ends at the corner of the frame; the job has to start where the frame started
        `G0 X${round(start.x)} Y${round(start.y)}`,
        'M18',
        '',
    ].join('\n');
}
