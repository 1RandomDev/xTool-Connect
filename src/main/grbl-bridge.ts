/**
 * Emulates a GRBL controller on a local TCP port, so that LightBurn can send
 * jobs as "GRBL over TCP". The received G-code is collected and passed on as
 * one file once the transmission is complete.
 *
 * The behavior of LightBurn was recorded with version 1.7.08:
 * - With the transfer mode "Buffered" it fills the buffer that is reported in
 *   the reply to `$I`. With a buffer larger than any job, 150,000 lines take
 *   about a second. In "Synchronous" mode it only sends about 300 lines per second.
 * - Pause is only available until the last line is acknowledged.
 * - Jobs and moves end with M2, frames do not.
 */
import net from 'node:net';
import { parseParams } from './device/gcode.ts';

const GRBL_HOST = '127.0.0.1';
const GRBL_PORT = 2354;
const REPORTED_BUFFER_BYTES = 1_000_000_000;
/** A frame counts as finished after this long without data. */
const FRAME_IDLE_MS = 400;
/** A job without its last line is discarded after this long without data. */
const JOB_IDLE_MS = 5000;
/** Fewer moves are not a frame, but e.g. a command from the console. */
const MIN_FRAME_MOVES = 3;
/** Single characters that GRBL executes immediately, even in the middle of a line. */
const REALTIME_COMMANDS = /[?!~\x18\x85\x90-\xaf]/g;

export type GrblState = 'Idle' | 'Run' | 'Hold:0';

export interface GrblBridgeHandlers {
    getState(): GrblState;
    onStarted(): void;
    /** LightBurn shows "Busy" and offers to pause until the promise is settled. */
    onJob(gcode: string): Promise<void>;
    onFrame(gcode: string): void;
    onTimeout(): void;
    pause(): void;
    resume(): void;
    stop(): void;
    home(): void;
    /** Relative move in mm with a speed in mm/s. */
    moveBy(x: number, y: number, speed: number): void;
    /** Move to an absolute position, or "Go to origin". */
    moveTo(): void;
}

export class GrblBridge {
    private server: net.Server | null = null;
    private readonly clients = new Set<net.Socket>();
    private readonly handlers: GrblBridgeHandlers;
    private readonly requestedPort: number;

    private isJob = false;
    private received: string[] = [];
    private idleTimer: NodeJS.Timeout | null = null;
    /** Incremented by a reset, so that a job that was stopped is not acknowledged later. */
    private generation = 0;

    /** @param port 0 selects a free port. */
    constructor(handlers: GrblBridgeHandlers, port = GRBL_PORT) {
        this.handlers = handlers;
        this.requestedPort = port;
    }

    /** Port the server listens on, or null. */
    get port(): number | null {
        const address = this.server?.address();
        return address && typeof address === 'object' ? address.port : null;
    }

    get running(): boolean {
        return this.server !== null;
    }

    start(): void {
        if (this.server) return;
        this.server = net.createServer(socket => this.handleClient(socket));
        this.server.on('error', err => {
            console.error('[GRBL] Server error:', err.message);
            this.stop();
        });
        this.server.listen(this.requestedPort, GRBL_HOST, () => console.log(`[GRBL] Listening on ${GRBL_HOST}:${this.port}`));
    }

    stop(): void {
        if (!this.server) return;
        console.log('[GRBL] Shutting down server');
        for (const client of this.clients) client.destroy();
        this.clients.clear();
        this.server.close();
        this.server = null;
        this.reset();
    }

    private handleClient(socket: net.Socket): void {
        this.clients.add(socket);
        socket.setNoDelay(true);
        let buffer = '';
        socket.on('data', data => {
            let reply = '';
            buffer += data.toString('latin1').replace(REALTIME_COMMANDS, command => {
                reply += this.handleRealtimeCommand(command);
                return '';
            });
            const lines = buffer.split('\n');
            buffer = lines.pop() ?? '';
            for (const line of lines) reply += this.handleLine(socket, line.trim());
            // One reply for all lines keeps the transmission fast
            if (reply) socket.write(reply);
        });
        socket.on('error', () => socket.destroy());
        socket.on('close', () => this.clients.delete(socket));
    }

    private handleRealtimeCommand(command: string): string {
        switch (command) {
            case '?':
                return `<${this.handlers.getState()}|MPos:0.000,0.000,0.000|FS:0,0|Pn:PXYZ|Ov:100,100,100>\n`;
            case '!':
                this.handlers.pause();
                return '';
            case '~':
                this.handlers.resume();
                return '';
            case '\x18':
                this.reset();
                this.handlers.stop();
                return "\nGrbl 1.1f ['$' for help]\n";
            default:
                return '';
        }
    }

    /** Returns the reply to a line. */
    private handleLine(socket: net.Socket, line: string): string {
        if (line === '') return 'ok\n';
        if (line === '$I') return `[VER:1.1f.20170801:]\n[OPT:V,254,${REPORTED_BUFFER_BYTES}]\nok\n`;
        if (line === '$H') {
            this.handlers.home();
            return 'ok\n';
        }
        if (line.startsWith('$J=')) {
            this.move(line.slice(3));
            return 'ok\n';
        }
        if (line.startsWith('$')) return 'ok\n';

        if (line === 'M2') {
            const gcode = this.takeReceived();
            if (!gcode.isJob) {
                this.move(gcode.text);
                return 'ok\n';
            }
            console.log('[GRBL] Job received');
            const { generation } = this;
            void this.handlers.onJob(gcode.text).finally(() => {
                if (generation === this.generation && !socket.destroyed) socket.write('ok\n');
            });
            return '';
        }

        if (!this.isJob && (line === '[program start]' || /^M17\b/.test(line))) {
            console.log('[GRBL] Job started');
            this.clearReceived();
            this.isJob = true;
            this.handlers.onStarted();
        }
        // "G00 G17 G40 G21 G54" only repeats defaults of the device
        if (line !== '[program start]' && !line.startsWith('G00')) this.received.push(line);
        this.restartIdleTimer();
        return 'ok\n';
    }

    private restartIdleTimer(): void {
        // Restarting a timer for every line would be slow
        if (this.idleTimer) {
            this.idleTimer.refresh();
            return;
        }
        this.idleTimer = setTimeout(() => {
            if (this.isJob) {
                console.log('[GRBL] Transmission timed out');
                this.reset();
                this.handlers.onTimeout();
                return;
            }
            const { text } = this.takeReceived();
            if ((text.match(/^G0*[01](?!\d).*[XY]/gm) ?? []).length >= MIN_FRAME_MOVES) this.handlers.onFrame(text);
        }, this.isJob ? JOB_IDLE_MS : FRAME_IDLE_MS);
    }

    /** Executes a move from the "Move" window, e.g. "G91", "G1 X10 Y0 F3000 S0" or "G91 X10 F3000". */
    private move(text: string): void {
        const line = text.split('\n').find(l => /[XY]-?[\d.]/.test(l));
        if (!line) return;
        const { X = 0, Y = 0, F = 3000 } = parseParams(line);
        if (/G91(?!\.)/.test(text)) this.handlers.moveBy(X, Y, F / 60);
        else this.handlers.moveTo();
    }

    private takeReceived(): { text: string; isJob: boolean } {
        const result = { text: this.received.length > 0 ? this.received.join('\n') + '\n' : '', isJob: this.isJob };
        this.clearReceived();
        return result;
    }

    private clearReceived(): void {
        if (this.idleTimer) clearTimeout(this.idleTimer);
        this.idleTimer = null;
        this.isJob = false;
        this.received = [];
    }

    private reset(): void {
        this.generation++;
        this.clearReceived();
    }
}
