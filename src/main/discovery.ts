/** Finds devices in the local network (see "Discovery" in XTOOL_PROTOCOL.md). */
import dgram from 'node:dgram';
import net from 'node:net';
import type { DiscoveredDevice } from '../shared/types.ts';

const DISCOVERY_PORT = 20000;
/** The device answers on this TCP port first and only then via UDP. */
const DISCOVERY_TCP_PORT = 20001;
const SCAN_DURATION_MS = 2000;

export function scanDevices(): Promise<DiscoveredDevice[]> {
    return new Promise(resolve => {
        const requestId = Date.now();
        const devices: DiscoveredDevice[] = [];

        const handleResponse = (message: Buffer) => {
            try {
                const data = JSON.parse(message.toString()) as Record<string, unknown>;
                if (data.requestId !== requestId || typeof data.ip !== 'string' || typeof data.name !== 'string') return;
                if (devices.some(device => device.ip === data.ip)) return;
                devices.push({ ip: data.ip, name: data.name, version: typeof data.version === 'string' ? data.version : undefined });
                console.log(`Discovered device: ${data.name} (${data.ip})`);
            } catch {
                // Not a discovery response
            }
        };

        const udp = dgram.createSocket('udp4');
        udp.on('message', handleResponse);
        udp.on('error', err => console.error('Discovery (UDP) failed:', err.message));
        udp.on('listening', () => {
            udp.setBroadcast(true);
            udp.send(JSON.stringify({ requestId }), DISCOVERY_PORT, '255.255.255.255');
        });
        udp.bind();

        const tcp = net.createServer(socket => {
            socket.on('data', handleResponse);
            socket.on('error', () => socket.destroy());
        });
        // Without the TCP listener the device waits for a timeout before it answers via UDP
        tcp.on('error', err => console.warn('Discovery (TCP) not available:', err.message));
        tcp.listen(DISCOVERY_TCP_PORT);

        setTimeout(() => {
            tcp.close(() => {});
            udp.close();
            resolve(devices);
        }, SCAN_DURATION_MS);
    });
}
