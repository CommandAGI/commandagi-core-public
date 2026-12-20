import test from 'node:test';
import assert from 'node:assert/strict';
import {
    PROFILE_TARGET_KINDS,
    SECRET_REF_PATTERN,
    assertNoPlaintextSecrets,
    validateProfile,
    buildProfileLaunchPrompt,
} from '../profiles.js';

const BASE_PROFILE = {
    id: 'brand-social',
    identity: '@commandagi',
    target: 'computatrum:mac-01',
    browserProfile: 'brand-chrome',
    deviceProfile: 'social-ios',
    phoneLineId: 'line-us-01',
    totpSecretRef: '${secret:BRAND_TOTP_SEED}',
    exitRegion: 'us-east',
    surfaces: ['x.com', 'instagram.com'],
    grantScope: {
        world: 'cloud://home/org-commandagi/worlds/social.world.tsx',
        folder: 'cloud://home/org-commandagi/marketing',
        allowance: 'marketing-monthly',
    },
    notes: 'Post approved product announcements only.',
};

test('exports expected target kinds and secret ref pattern', () => {
    assert.deepEqual(PROFILE_TARGET_KINDS, ['computatrum', 'env', 'host']);
    assert.equal(Object.isFrozen(PROFILE_TARGET_KINDS), true);
    assert.equal(SECRET_REF_PATTERN.test('${secret:API_KEY_1}'), true);
    assert.equal(SECRET_REF_PATTERN.test('${env:SESSION_TOKEN}'), true);
    assert.equal(SECRET_REF_PATTERN.test('sk-live-abc123'), false);
    assert.equal(SECRET_REF_PATTERN.test('${secret:lowercase}'), false);
    assert.equal(SECRET_REF_PATTERN.test('${other:FOO}'), false);
});

test('assertNoPlaintextSecrets allows refs and empty strings, rejects plaintext values without leaking them', () => {
    assert.doesNotThrow(() => assertNoPlaintextSecrets({
        password: '${secret:PORTAL_PASSWORD}',
        apiToken: '${env:API_TOKEN}',
        emptyCookie: '',
        nested: [{ api_key: '${secret:SERVICE_KEY}' }],
        private_key: null,
        notes: 'Mentioned the word password in prose without a secret key.',
    }));

    const cases = [
        { label: 'password', value: { password: 'super-secret-value-1' } },
        { label: 'token', value: { auth: { accessToken: 'tok-raw-value-2' } } },
        { label: 'cookie', value: { sessionCookie: 'sid=raw-cookie-3' } },
        { label: 'nested cookie map', value: { cookies: { sid: 'raw-cookie-4' } } },
        { label: 'apikey', value: { apikey: 'ak-raw-value-5' } },
        { label: 'api_key array', value: { api_key: ['ak-raw-value-6'] } },
        { label: 'private_key', value: { signing: [{ private_key: '-----BEGIN KEY-----' }] } },
        { label: 'totp secret', value: { totpSecret: 'JBSWY3DPEHPK3PXP' } },
    ];

    for (const c of cases) {
        assert.throws(
            () => assertNoPlaintextSecrets(c.value),
            err => {
                assert.match(err.message, /plaintext secret/i);
                assert.doesNotMatch(err.message, /super-secret-value-1|tok-raw-value-2|raw-cookie-3|raw-cookie-4|ak-raw-value-5|ak-raw-value-6|BEGIN KEY|JBSWY3DPEHPK3PXP/);
                return true;
            },
            c.label,
        );
    }
});

test('assertNoPlaintextSecrets handles circular references safely', () => {
    const obj = { token: '${secret:OK_TOKEN}' };
    obj.self = obj;
    assert.doesNotThrow(() => assertNoPlaintextSecrets(obj));
});

test('validateProfile accepts valid full and minimal profiles across all target kinds', () => {
    const full = validateProfile({
        ...BASE_PROFILE,
        surfaces: ['x.com', 'instagram.com', 'x.com'],
    });
    assert.equal(full.id, 'brand-social');
    assert.deepEqual(full.surfaces, ['x.com', 'instagram.com']);
    assert.deepEqual(full.grantScope, BASE_PROFILE.grantScope);

    const envTarget = validateProfile({
        id: 'supplier_portal.1',
        identity: 'procurement@company.com',
        target: 'env:sandbox-01/browser-agent',
    });
    assert.equal(envTarget.target, 'env:sandbox-01/browser-agent');

    const envOnly = validateProfile({
        id: 'env-only',
        identity: 'buyer-1',
        target: 'env:env-02',
    });
    assert.equal(envOnly.target, 'env:env-02');

    const hostTarget = validateProfile({
        id: 'host-profile',
        identity: 'ops@company.com',
        target: 'host:studio-01',
    });
    assert.equal(hostTarget.target, 'host:studio-01');

    const localTarget = validateProfile({
        id: 'local-profile',
        identity: 'local-operator',
        target: 'local',
    });
    assert.equal(localTarget.target, 'local');
});

test('validateProfile rejects invalid ids, targets, totp seeds, grant scopes, and plaintext secrets', () => {
    assert.throws(() => validateProfile(null), /plain object/i);
    assert.throws(() => validateProfile([]), /plain object/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, id: 'Bad-Upper' }), /id must match/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, id: '-leading-dash' }), /id must match/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, identity: '   ' }), /identity/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, target: 'ssh:box-1' }), /unknown kind/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, target: 'computatrum:mac/extra' }), /unexpected "\/"/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, target: 'env:a/b/c' }), /too many "\/"/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, target: 'host:bad target' }), /whitespace/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, totpSecretRef: 'JBSWY3DPEHPK3PXP' }), /plaintext secret/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, totpSecretRef: '${env:TOTP_SEED}' }), /totpSecretRef/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, surfaces: 'x.com' }), /surfaces/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, grantScope: { world: 'w', extra: 'no' } }), /unknown field/i);
    assert.throws(() => validateProfile({ ...BASE_PROFILE, apiToken: 'raw-token-abc' }), /plaintext secret/i);
});

test('buildProfileLaunchPrompt builds a deterministic envelope without leaking secrets', () => {
    const first = buildProfileLaunchPrompt(BASE_PROFILE, 'Draft and verify today\'s release post.');
    const second = buildProfileLaunchPrompt(BASE_PROFILE, 'Draft and verify today\'s release post.');
    assert.equal(first, second);
    assert.match(first, /Profile: brand-social/);
    assert.match(first, /Identity: @commandagi/);
    assert.match(first, /Target: computatrum:mac-01/);
    assert.match(first, /Browser Profile: brand-chrome/);
    assert.match(first, /Device Profile: social-ios/);
    assert.match(first, /Phone Line: line-us-01/);
    assert.match(first, /TOTP Secret Ref: \$\{secret:BRAND_TOTP_SEED\}/);
    assert.match(first, /Exit Region: us-east/);
    assert.match(first, /Surfaces: x\.com, instagram\.com/);
    assert.match(first, /Grant Scope: world=cloud:\/\/home\/org-commandagi\/worlds\/social\.world\.tsx; folder=cloud:\/\/home\/org-commandagi\/marketing; allowance=marketing-monthly/);
    assert.match(first, /Notes: Post approved product announcements only\./);
    assert.match(first, /Draft and verify today's release post\./);

    assert.throws(
        () => buildProfileLaunchPrompt({ ...BASE_PROFILE, password: 'plain-password-123' }, 'Open portal'),
        /plaintext secret/i,
    );
    assert.throws(
        () => buildProfileLaunchPrompt(BASE_PROFILE, '   '),
        /task must be a non-empty string/i,
    );
});
