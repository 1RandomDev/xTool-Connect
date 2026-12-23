/** Changes the WiFi network of a connected device with M2001 (see "WiFi Setup" in XTOOL_PROTOCOL.md). */
import type { Result } from '../../shared/types.ts';

const MAX_SSID_BYTES = 32;
const MIN_PASSWORD_BYTES = 8;
const MAX_PASSWORD_BYTES = 63;

/**
 * Builds the M2001 command. The firmware does not report errors and goes
 * offline right away, so everything it cannot handle is rejected here.
 */
export function buildWifiCommand(ssid: string, password: string): Result<string> {
    const ssidBytes = Buffer.byteLength(ssid);
    const passwordBytes = Buffer.byteLength(password);
    if (!ssid.trim() || ssidBytes > MAX_SSID_BYTES) {
        return { ok: false, error: `The network name must have 1 to ${MAX_SSID_BYTES} characters.` };
    }
    // The firmware would connect to an open network, but not remember it after a restart
    if (passwordBytes < MIN_PASSWORD_BYTES || passwordBytes > MAX_PASSWORD_BYTES) {
        return { ok: false, error: `The password must have ${MIN_PASSWORD_BYTES} to ${MAX_PASSWORD_BYTES} characters. Open networks are not supported.` };
    }
    for (const value of [ssid, password]) {
        // "<dot>" is the internal placeholder of the firmware for a quote; a trailing backslash would escape the closing quote
        if (/[\x00-\x1f\x7f]/.test(value) || value.includes('<dot>') || value.endsWith('\\')) {
            return { ok: false, error: 'The network name or password contains characters the firmware does not support.' };
        }
    }
    return { ok: true, value: `M2001 "${escapeQuotes(ssid)}" "${escapeQuotes(password)}"` };
}

function escapeQuotes(value: string): string {
    return value.replaceAll('"', '\\"');
}
