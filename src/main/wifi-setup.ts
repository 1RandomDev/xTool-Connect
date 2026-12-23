/**
 * WiFi setup while the computer is connected to the access point of the device
 * (see "WiFi Setup" in XTOOL_PROTOCOL.md).
 */
import type { Result, WifiNetwork } from '../shared/types.ts';
import { errorMessage } from './device/xtool-client.ts';

const SETUP_ADDRESS = 'http://192.168.40.1:8080';
const MAX_CREDENTIAL_LENGTH = 63;

export async function scanWifiNetworks(): Promise<Result<WifiNetwork[]>> {
    try {
        const res = await fetch(`${SETUP_ADDRESS}/net?action=aplist`, { signal: AbortSignal.timeout(15000) });
        const body = (await res.text()).trim();
        if (body === 'fail' || body.includes('"fail"')) return { ok: false, error: 'The device could not scan for networks.' };

        const networks: WifiNetwork[] = [];
        for (const line of body.split('\n')) {
            const separator = line.lastIndexOf(':');
            if (separator <= 0) continue;
            const ssid = line.slice(0, separator).replace(/\\"/g, '"');
            const quality = Number(line.slice(separator + 1));
            if (!networks.some(n => n.ssid === ssid)) networks.push({ ssid, quality: Number.isFinite(quality) ? quality : 0 });
        }
        return { ok: true, value: networks };
    } catch (err) {
        return { ok: false, error: setupError(err) };
    }
}

export async function setupWifi(ssid: string, password: string): Promise<Result> {
    // The firmware splits the body at the first space and copies both parts into 64-byte buffers
    if (!ssid || /\s/.test(ssid)) return { ok: false, error: 'The network name must not be empty or contain spaces.' };
    if (ssid.length > MAX_CREDENTIAL_LENGTH || password.length > MAX_CREDENTIAL_LENGTH) {
        return { ok: false, error: `Network name and password may have at most ${MAX_CREDENTIAL_LENGTH} characters.` };
    }

    try {
        const res = await fetch(`${SETUP_ADDRESS}/net?action=connsta`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain' },
            body: `${ssid} ${password}`,
            signal: AbortSignal.timeout(10000),
        });
        const body = await res.text();
        if (body.includes('"ok"')) return { ok: true, value: undefined };
        return { ok: false, error: 'The device rejected the WiFi settings. Make sure it is in setup mode.' };
    } catch (err) {
        return { ok: false, error: setupError(err) };
    }
}

function setupError(err: unknown): string {
    const code = (err as { cause?: { code?: string } }).cause?.code;
    if (code === 'ENETUNREACH' || code === 'EHOSTUNREACH' || code === 'ECONNREFUSED' || (err as Error).name === 'TimeoutError') {
        return 'The device is not reachable. Connect this computer to the WiFi network of the device (xTool_D1P_...) first.';
    }
    return errorMessage(err);
}
