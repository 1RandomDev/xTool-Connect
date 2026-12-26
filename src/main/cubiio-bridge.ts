/**
 * Emulates a "Cubiio 2" laser on a local HTTP port. LightBurn sends jobs to it
 * as one file, which is much faster than the line-by-line GRBL protocol, and
 * its buttons for pause, resume, stop, homing and jogging work as well.
 *
 * The protocol was recorded with LightBurn 1.7.08. Every request is answered
 * with {"success": boolean, "value": ...}.
 */
import http from 'node:http';

const CUBIIO_HOST = '127.0.0.1';
const CUBIIO_PORT = 2355;
const MAX_UPLOAD_BYTES = 256 * 1024 * 1024;
/** Has to match the template file, because LightBurn measures the position from the opposite corner. */
const WORK_AREA = { x: 430, y: 400 };

export interface CubiioStatus {
    busy: boolean;
    paused: boolean;
    /** 0 to 1. */
    progress: number;
}

/** Handlers return whether the request was accepted. LightBurn does not wait for the result. */
export interface CubiioBridgeHandlers {
    getStatus(): CubiioStatus;
    /** Sent by "Start", "Send" and "Frame". */
    upload(gcode: string): boolean;
    /** Runs the last upload. Sent by "Start" and "Frame". */
    run(): boolean;
    pause(): boolean;
    resume(): boolean;
    stop(): boolean;
    home(): boolean;
    /** Relative move in mm (positive = right and down) with a speed in mm/s. */
    moveBy(x: number, y: number, speed: number): boolean;
    /** Absolute move, or "Go to origin". */
    moveTo(): boolean;
}

export class CubiioBridge {
    private server: http.Server | null = null;
    private readonly handlers: CubiioBridgeHandlers;

    constructor(handlers: CubiioBridgeHandlers) {
        this.handlers = handlers;
    }

    get running(): boolean {
        return this.server !== null;
    }

    start(): void {
        if (this.server) return;
        this.server = http.createServer((req, res) => void this.handleRequest(req, res));
        this.server.on('error', err => {
            console.error('[Cubiio] Server error:', err.message);
            this.stop();
        });
        this.server.listen(CUBIIO_PORT, CUBIIO_HOST, () => console.log(`[Cubiio] Listening on ${CUBIIO_HOST}:${CUBIIO_PORT}`));
    }

    stop(): void {
        if (!this.server) return;
        console.log('[Cubiio] Shutting down server');
        this.server.close();
        this.server.closeAllConnections();
        this.server = null;
    }

    private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        if (!isLocalClient(req)) {
            console.warn('[Cubiio] Rejected a request from a web page');
            res.writeHead(403).end();
            return;
        }
        let result: { success: boolean; value: unknown };
        try {
            result = await this.execute(req);
        } catch (err) {
            console.error(`[Cubiio] ${req.method} ${req.url} failed:`, err);
            result = { success: false, value: 0 };
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(result));
    }

    private async execute(req: http.IncomingMessage): Promise<{ success: boolean; value: unknown }> {
        const url = new URL(req.url ?? '/', `http://${CUBIIO_HOST}`);
        const number = (name: string) => Number(url.searchParams.get(name)) || 0;
        const accepted = (success: boolean) => ({ success, value: 0 });
        const { handlers } = this;

        switch (url.pathname) {
            case '/status': {
                const { busy, paused } = handlers.getStatus();
                // LightBurn silently ignores all buttons, even "Stop", while isReady is false
                return { success: true, value: { isReady: true, isBusy: busy, isPause: paused } };
            }
            case '/progress': {
                const { busy, progress } = handlers.getStatus();
                return { success: true, value: { isWorking: busy, progress } };
            }
            case '/pos':
                // The device does not know its position; the head position always is the origin of a job
                return { success: true, value: WORK_AREA };
            case '/upload': {
                const gcode = await readUpload(req);
                console.log(`[Cubiio] Received ${gcode.length} characters`);
                return accepted(handlers.upload(gcode));
            }
            case '/g-v':
                return accepted(handlers.run());
            case '/pause':
                return accepted(handlers.pause());
            case '/resume':
                return accepted(handlers.resume());
            case '/stop':
                return accepted(handlers.stop());
            case '/motor-init':
                return accepted(handlers.home());
            case '/motor-move':
                // LightBurn sends +X for "left" and +Y for "up"
                return accepted(handlers.moveBy(-number('x'), -number('y'), number('s')));
            case '/motor-moveto':
                return accepted(handlers.moveTo());
            case '/list-uploads':
                return { success: true, value: [] };
            default:
                console.warn(`[Cubiio] Unknown request: ${req.method} ${req.url}`);
                return { success: false, value: 0 };
        }
    }
}

/**
 * Any web page can send simple requests to 127.0.0.1, which must not be able to
 * start the laser. Browsers mark them with these headers, LightBurn never sends them.
 */
function isLocalClient(req: http.IncomingMessage): boolean {
    const { host, origin, referer } = req.headers;
    const isLocalHost = host === `${CUBIIO_HOST}:${CUBIIO_PORT}` || host === `localhost:${CUBIIO_PORT}`;
    return isLocalHost && origin === undefined && referer === undefined && req.headers['sec-fetch-site'] === undefined;
}

/** Reads the G-code from the "data" field of a multipart form. */
async function readUpload(req: http.IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > MAX_UPLOAD_BYTES) throw new Error('The upload is too large.');
        chunks.push(chunk);
    }
    const form = await new Response(Buffer.concat(chunks), {
        headers: { 'Content-Type': req.headers['content-type'] ?? '' },
    }).formData();
    const data = form.get('data');
    if (data === null) throw new Error('The upload contains no data.');
    return typeof data === 'string' ? data : data.text();
}
