import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildWifiCommand } from './wifi.ts';

describe('buildWifiCommand', () => {
    it('quotes name and password, which may contain spaces', () => {
        assert.deepEqual(buildWifiCommand('My Home', 'pass word 1'), { ok: true, value: 'M2001 "My Home" "pass word 1"' });
    });

    it('escapes quotes', () => {
        assert.deepEqual(buildWifiCommand('a"b', '12"345678'), { ok: true, value: 'M2001 "a\\"b" "12\\"345678"' });
    });

    it('measures the length in bytes', () => {
        assert.equal(buildWifiCommand('ü'.repeat(16), '12345678').ok, true);
        assert.equal(buildWifiCommand('ü'.repeat(17), '12345678').ok, false);
        assert.equal(buildWifiCommand('home', 'x'.repeat(63)).ok, true);
        assert.equal(buildWifiCommand('home', 'x'.repeat(64)).ok, false);
    });

    it('rejects values that would leave the device offline', () => {
        for (const [ssid, password] of [
            ['', '12345678'],
            ['   ', '12345678'],
            ['home', ''],
            ['home', '1234567'],
            ['home', '12345678\n'],
            ['home', '12345678\\'],
            ['ho<dot>me', '12345678'],
        ] as const) {
            assert.equal(buildWifiCommand(ssid, password).ok, false, JSON.stringify([ssid, password]));
        }
    });
});
