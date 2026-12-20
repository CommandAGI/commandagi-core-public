import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CALL_PLATFORMS,
    detectCallPlatform,
    validateCallSession,
    buildCallJoinPrompt,
    callTranscriptRecord,
} from '../call-presence.js';

test('CALL_PLATFORMS is frozen with all 8 canonical platforms', () => {
    assert.equal(Object.isFrozen(CALL_PLATFORMS), true);
    assert.deepEqual(CALL_PLATFORMS, [
        'pstn',
        'webrtc',
        'meet',
        'zoom',
        'teams',
        'whatsapp',
        'discord',
        'facetime',
    ]);
});

test('detectCallPlatform classifies URLs, schemes, and E.164 phone numbers accurately', () => {
    assert.equal(detectCallPlatform('https://meet.google.com/abc-defg-hij'), 'meet');
    assert.equal(detectCallPlatform('https://www.meet.google.com/abc-defg-hij'), 'meet');
    assert.equal(detectCallPlatform('https://zoom.us/j/1234567890'), 'zoom');
    assert.equal(detectCallPlatform('https://us02web.zoom.us/j/1234567890?pwd=abc'), 'zoom');
    assert.equal(detectCallPlatform('https://company.zoom.gov/j/999'), 'zoom');
    assert.equal(detectCallPlatform('zoommtg://zoom.us/join?confno=123'), 'zoom');
    assert.equal(detectCallPlatform('https://teams.microsoft.com/l/meetup-join/19%3ameeting'), 'teams');
    assert.equal(detectCallPlatform('https://teams.live.com/meet/987654'), 'teams');
    assert.equal(detectCallPlatform('msteams:/l/meetup-join/abc'), 'teams');
    assert.equal(detectCallPlatform('https://call.whatsapp.com/video/xyz'), 'whatsapp');
    assert.equal(detectCallPlatform('https://www.whatsapp.com/call'), 'whatsapp');
    assert.equal(detectCallPlatform('https://wa.me/14155550199'), 'whatsapp');
    assert.equal(detectCallPlatform('whatsapp://call?id=1'), 'whatsapp');
    assert.equal(detectCallPlatform('https://discord.gg/commandagi'), 'discord');
    assert.equal(detectCallPlatform('https://discord.com/channels/123/456'), 'discord');
    assert.equal(detectCallPlatform('https://discordapp.com/channels/123/456'), 'discord');
    assert.equal(detectCallPlatform('discord://-/channels/1/2'), 'discord');
    assert.equal(detectCallPlatform('facetime:+14155550199'), 'facetime');
    assert.equal(detectCallPlatform('facetime-audio:alex@example.com'), 'facetime');
    assert.equal(detectCallPlatform('https://facetime.apple.com/join#v=1'), 'facetime');
    assert.equal(detectCallPlatform('+14155550199'), 'pstn');
    assert.equal(detectCallPlatform('+1 (415) 555-0199'), 'pstn');
    assert.equal(detectCallPlatform('+44 20 7946 0958'), 'pstn');
    assert.equal(detectCallPlatform('tel:+14155550199'), 'pstn');
    assert.equal(detectCallPlatform('https://webrtc.example.com/room/42'), 'webrtc');

    // Spoofed query params or lookalike hostnames fall back to generic webrtc, not vendor platform
    assert.equal(detectCallPlatform('https://evil.example/?next=https://zoom.us/j/1'), 'webrtc');
    assert.equal(detectCallPlatform('https://notzoom.us/j/1'), 'webrtc');
    assert.equal(detectCallPlatform('https://evilteams.microsoft.com.example/meet'), 'webrtc');

    // Unrecognized / invalid values return null
    for (const bad of ['', '   ', 'random-room', '+123', 'tel:abc', 'http://example.com/room', 'ftp://zoom.us/j/1', null, undefined, 42]) {
        assert.equal(detectCallPlatform(bad), null, `expected null for ${JSON.stringify(bad)}`);
    }
});

test('validateCallSession normalizes valid specs and rejects invalid specs', () => {
    const minimal = validateCallSession({
        target: ' computatrum:phone-1 ',
        destination: ' +14155550199 ',
    });
    assert.deepEqual(minimal, {
        target: 'computatrum:phone-1',
        destination: '+14155550199',
        platform: 'pstn',
        record: false,
    });

    const full = validateCallSession({
        target: 'computatrum:mac-1',
        destination: 'https://meet.google.com/abc-defg-hij',
        brief: ' Confirm delivery window for prototype v3. ',
        audioDevice: 'CommandAGI Virtual Audio',
        videoDevice: 'CommandAGI Virtual Camera',
        record: true,
        maxSeconds: 900,
        runId: 'run-42',
        threadId: 'thread-7',
    });
    assert.deepEqual(full, {
        target: 'computatrum:mac-1',
        destination: 'https://meet.google.com/abc-defg-hij',
        platform: 'meet',
        record: true,
        brief: 'Confirm delivery window for prototype v3.',
        audioDevice: 'CommandAGI Virtual Audio',
        videoDevice: 'CommandAGI Virtual Camera',
        maxSeconds: 900,
        runId: 'run-42',
        threadId: 'thread-7',
    });

    // Explicit platform override works for custom identifiers
    const overridden = validateCallSession({
        target: 'env:e-1/caller',
        destination: 'room-custom-9',
        platform: 'WEBRTC',
        brief: '   ',
    });
    assert.deepEqual(overridden, {
        target: 'env:e-1/caller',
        destination: 'room-custom-9',
        platform: 'webrtc',
        record: false,
    });

    assert.throws(() => validateCallSession(null), /object/);
    assert.throws(() => validateCallSession([]), /object/);
    assert.throws(() => validateCallSession({ target: '', destination: '+14155550199' }), /target/);
    assert.throws(() => validateCallSession({ target: 'bad target', destination: '+14155550199' }), /whitespace/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '  ' }), /destination/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: 'opaque-room' }), /cannot detect call platform/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '+14155550199', platform: 'skype' }), /unsupported call platform/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '+14155550199', record: 'yes' }), /boolean/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '+14155550199', maxSeconds: 0 }), /positive integer/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '+14155550199', maxSeconds: -5 }), /positive integer/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '+14155550199', maxSeconds: 12.5 }), /positive integer/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '+14155550199', audioDevice: '  ' }), /audioDevice/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '+14155550199', videoDevice: 123 }), /videoDevice/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '+14155550199', runId: '' }), /runId/);
    assert.throws(() => validateCallSession({ target: 'computatrum:c1', destination: '+14155550199', threadId: ' ' }), /threadId/);
});

test('buildCallJoinPrompt is deterministic and encodes devices, disclosure, brief, and transcript guidance', () => {
    const spec = {
        target: 'computatrum:mac-1',
        destination: 'https://us02web.zoom.us/j/123456',
        brief: 'Gather status on CNC enclosure lead time.',
        audioDevice: 'BlackHole 2ch',
        videoDevice: 'OBS Virtual Camera',
        record: true,
        maxSeconds: 600,
        runId: 'run-99',
        threadId: 'thread-3',
    };
    const p1 = buildCallJoinPrompt(spec);
    const p2 = buildCallJoinPrompt(spec);
    assert.equal(p1, p2);
    assert.match(p1, /Zoom \(zoom\) call at https:\/\/us02web\.zoom\.us\/j\/123456/);
    assert.match(p1, /disclose AI participation and that the call is being recorded and transcribed/i);
    assert.match(p1, /BlackHole 2ch/);
    assert.match(p1, /OBS Virtual Camera/);
    assert.match(p1, /Recording: enabled\./);
    assert.match(p1, /Maximum duration: 600 seconds\./);
    assert.match(p1, /CommandAGI run: run-99\./);
    assert.match(p1, /CommandAGI thread: thread-3\./);
    assert.match(p1, /Brief: Gather status on CNC enclosure lead time\./);
    assert.match(p1, /call\.transcript/);
    assert.match(p1, /call\.outcome/);

    const minimal = buildCallJoinPrompt({
        target: 'computatrum:phone-1',
        destination: 'facetime:+14155550199',
    });
    assert.match(minimal, /FaceTime \(facetime\) call at facetime:\+14155550199/);
    assert.match(minimal, /Recording: disabled\./);
    assert.doesNotMatch(minimal, /recorded and transcribed/i);
    assert.doesNotMatch(minimal, /Maximum duration:/);
});

test('callTranscriptRecord returns canonical call.transcript stream records and validates inputs', () => {
    assert.deepEqual(
        callTranscriptRecord({
            sessionId: ' call-1 ',
            speaker: ' Alice ',
            text: ' We can ship Tuesday. ',
            at: '2026-12-20T23:30:00.000Z',
            confidence: 0.94,
        }),
        {
            kind: 'call.transcript',
            sessionId: 'call-1',
            speaker: 'Alice',
            text: 'We can ship Tuesday.',
            at: '2026-12-20T23:30:00.000Z',
            confidence: 0.94,
        },
    );

    assert.deepEqual(
        callTranscriptRecord({
            sessionId: 'call-2',
            speaker: 'agent',
            text: 'Understood.',
            at: 1766273400000,
        }),
        {
            kind: 'call.transcript',
            sessionId: 'call-2',
            speaker: 'agent',
            text: 'Understood.',
            at: 1766273400000,
        },
    );

    assert.equal(callTranscriptRecord({ sessionId: 'c', speaker: 's', text: 'ok', at: 0, confidence: 0 }).confidence, 0);
    assert.equal(callTranscriptRecord({ sessionId: 'c', speaker: 's', text: 'ok', at: 0, confidence: 1 }).confidence, 1);

    assert.throws(() => callTranscriptRecord({}), /sessionId/);
    assert.throws(() => callTranscriptRecord({ sessionId: 'c', speaker: '', text: 'hi', at: 0 }), /speaker/);
    assert.throws(() => callTranscriptRecord({ sessionId: 'c', speaker: 's', text: '   ', at: 0 }), /text/);
    assert.throws(() => callTranscriptRecord({ sessionId: 'c', speaker: 's', text: 'hi', at: 'not-a-date' }), /at/);
    assert.throws(() => callTranscriptRecord({ sessionId: 'c', speaker: 's', text: 'hi', at: -1 }), /at/);
    assert.throws(() => callTranscriptRecord({ sessionId: 'c', speaker: 's', text: 'hi', at: 0, confidence: 1.5 }), /confidence/);
    assert.throws(() => callTranscriptRecord({ sessionId: 'c', speaker: 's', text: 'hi', at: 0, confidence: -0.1 }), /confidence/);
    assert.throws(() => callTranscriptRecord({ sessionId: 'c', speaker: 's', text: 'hi', at: 0, confidence: Number.NaN }), /confidence/);
});
