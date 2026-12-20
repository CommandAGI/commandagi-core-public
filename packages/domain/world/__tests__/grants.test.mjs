import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SPEND_BOUND_KEYS,
  SPEND_MILLI_PER_USD,
  grantKind,
  validateGrantScope,
  validateSpendBounds,
} from '../grants.js';

test('spend grant constants and bounds validation', () => {
  assert.equal(SPEND_MILLI_PER_USD, 100_000);
  assert.deepEqual(SPEND_BOUND_KEYS, ['allowance', 'thread', 'perMonthMilli', 'perDayMilli', 'mayBuy']);

  assert.deepEqual(
    validateSpendBounds({ allowance: 'engineering', perMonthMilli: 0 }),
    { allowance: 'engineering', perMonthMilli: 0 },
  );

  assert.deepEqual(
    validateSpendBounds({
      allowance: 'environment-bootstrap',
      thread: ' Environment bootstrap ',
      perMonthMilli: 10 * SPEND_MILLI_PER_USD,
      perDayMilli: 1 * SPEND_MILLI_PER_USD,
      mayBuy: ['model', 'compute', 'model'],
    }),
    {
      allowance: 'environment-bootstrap',
      thread: 'Environment bootstrap',
      perMonthMilli: 1_000_000,
      perDayMilli: 100_000,
      mayBuy: ['model', 'compute'],
    },
  );

  assert.throws(() => validateSpendBounds(null), /object|allowance/);
  assert.throws(() => validateSpendBounds([]), /allowance/);
  assert.throws(() => validateSpendBounds({ allowance: '', perMonthMilli: 100 }), /allowance/);
  assert.throws(() => validateSpendBounds({ allowance: 'bad space', perMonthMilli: 100 }), /allowance/);
  assert.throws(() => validateSpendBounds({ allowance: 'ops', perMonthMilli: -1 }), /perMonthMilli/);
  assert.throws(() => validateSpendBounds({ allowance: 'ops', perMonthMilli: 10.5 }), /perMonthMilli/);
  assert.throws(() => validateSpendBounds({ allowance: 'ops', perMonthMilli: Number.POSITIVE_INFINITY }), /perMonthMilli/);
  assert.throws(() => validateSpendBounds({ allowance: 'ops', perMonthMilli: 100, perDayMilli: -1 }), /perDayMilli/);
  assert.throws(() => validateSpendBounds({ allowance: 'ops', perMonthMilli: 100, perDayMilli: 101 }), /at most/);
  assert.throws(() => validateSpendBounds({ allowance: 'ops', perMonthMilli: 100, thread: '   ' }), /thread/);
  assert.throws(() => validateSpendBounds({ allowance: 'ops', perMonthMilli: 100, mayBuy: [''] }), /mayBuy/);
  assert.throws(() => validateSpendBounds({ allowance: 'ops', perMonthMilli: 100, extra: true }), /no bound extra/);
});

test('grantKind and validateGrantScope recognize spend grants and preserve existing 7 kinds', () => {
  const spendScope = {
    allowance: 'scouts',
    thread: 'Scouts',
    perMonthMilli: 50 * SPEND_MILLI_PER_USD,
    perDayMilli: 5 * SPEND_MILLI_PER_USD,
    mayBuy: ['model'],
  };
  assert.equal(grantKind(spendScope), 'spend');
  assert.deepEqual(validateGrantScope(spendScope), spendScope);

  assert.throws(() => validateGrantScope({ ...spendScope, world: 'cloud://home/u1/worlds/a/world.tsx' }), /not world/);
  assert.throws(() => validateGrantScope({ ...spendScope, folder: 'cloud://home/u1/lab' }), /not folder/);
  assert.throws(() => validateGrantScope({ ...spendScope, accounts: ['cloud://home/u1/m.money.tsx'] }), /accounts|allowance/);

  // Existing 7 kinds remain intact.
  assert.equal(grantKind({ world: 'cloud://home/u1/worlds/shop/world.tsx' }), 'unit');
  assert.equal(grantKind({ folder: 'cloud://home/u1/lab', files: ['.'] }), 'files');
  assert.equal(grantKind({ folder: 'cloud://home/u1/lab', apps: ['slack'] }), 'outreach');
  assert.equal(grantKind({ folder: 'cloud://home/u1/lab', venues: ['sim'] }), 'market');
  assert.equal(grantKind({ folder: 'cloud://home/u1/lab', carriers: ['easypost'] }), 'shipping');
  assert.equal(grantKind({ folder: 'cloud://home/u1/lab', code: ['python'] }), 'code');
  assert.equal(grantKind({ accounts: ['cloud://home/u1/a.money.tsx'] }), 'money');

  assert.doesNotThrow(() => validateGrantScope({ world: 'cloud://home/u1/worlds/shop/world.tsx', verbs: ['run'] }));
  assert.doesNotThrow(() => validateGrantScope({ folder: 'cloud://home/u1/lab', files: ['.'] }));
  assert.doesNotThrow(() => validateGrantScope({ folder: 'cloud://home/u1/lab', apps: ['slack'] }));
  assert.doesNotThrow(() => validateGrantScope({ folder: 'cloud://home/u1/lab', venues: ['sim'] }));
  assert.doesNotThrow(() => validateGrantScope({ folder: 'cloud://home/u1/lab', code: ['python'] }));
  assert.doesNotThrow(() => validateGrantScope({
    accounts: ['cloud://home/u1/op.money.tsx'],
    rails: ['ach'],
    counterparties: ['vendor-1'],
    maxTransferCents: 100,
    perDayCents: 200,
    perMonthCents: 300,
    perDayCount: 2,
    currency: 'USD',
  }));
});
